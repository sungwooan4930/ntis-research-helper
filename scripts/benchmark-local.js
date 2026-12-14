'use strict';

// 로컬 동시성 벤치마크. 사용:
//   node scripts/benchmark-local.js direct    (llama-server 직접, 동시 1·2·4)
//   node scripts/benchmark-local.js gateway   (Local Gateway, 동시 1·2·4·8·16)
//   node scripts/benchmark-local.js all
// 키는 파일에서만 읽고 출력하지 않는다. 결과: C:\LocalLLM\bench\concurrency-<timestamp>.json

const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { TASKS } = require('../lib/ai/tasks');
const { validateOutput } = require('../lib/ai/validator');
const { buildRequestBody } = require('../local-gateway/inference');

const ROOT = path.join(__dirname, '..');
const LLAMA = 'http://127.0.0.1:9931';
const GATEWAY = 'http://127.0.0.1:8081';
const MODEL_ALIAS = 'ntis-local-qwen4';
const LLAMA_KEY = fs.readFileSync('C:\\LocalLLM\\secrets\\llama-api-key.txt', 'utf8').trim();
const LLAMA_LOG = 'C:\\LocalLLM\\logs\\llama-server.err.log';
const BENCH_DIR = 'C:\\LocalLLM\\bench';
const TASK_NAMES = ['evaluation', 'review'];
const DIRECT_LEVELS = [1, 2, 4];
const GATEWAY_LEVELS = [1, 2, 4, 8, 16];

function readEnvValue(name) {
  const m = fs.readFileSync(path.join(ROOT, 'local-gateway', '.env'), 'utf8').match(new RegExp(`^${name}=(.*)$`, 'm'));
  return m ? m[1].trim() : '';
}

const FIXTURE_DIR = path.join(ROOT, 'test', 'fixtures', 'proposals');
const fixtures = fs.readdirSync(FIXTURE_DIR).filter((f) => f.endsWith('.txt')).sort()
  .map((f) => fs.readFileSync(path.join(FIXTURE_DIR, f), 'utf8').trim());
if (!fixtures.length) throw new Error('fixtures 없음: make-synthetic-proposals.js 먼저 실행');

const pct = (arr, p) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
};
const round = (v, d = 2) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 자원 모니터 ----------
function sh(cmd, args) {
  return new Promise((resolve) => execFile(cmd, args, { windowsHide: true, timeout: 5000 }, (e, out) => resolve(e ? '' : String(out))));
}
async function sampleVram() {
  const out = await sh('nvidia-smi', ['--query-gpu=memory.used', '--format=csv,noheader,nounits']);
  const v = parseInt(out.trim().split(/\r?\n/)[0], 10);
  return Number.isFinite(v) ? v : null;
}
async function sampleLlamaRamMb() {
  const out = await sh('powershell.exe', ['-NoProfile', '-Command',
    '(Get-Process llama-server -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Sum).Sum']);
  const v = parseInt(out.trim(), 10);
  return Number.isFinite(v) ? Math.round(v / 1048576) : null;
}
function startMonitor() {
  const st = { vramMax: 0, ramMax: 0, stop: false };
  const vramLoop = (async () => {
    while (!st.stop) { const v = await sampleVram(); if (v != null) st.vramMax = Math.max(st.vramMax, v); await sleep(400); }
  })();
  const ramLoop = (async () => {
    while (!st.stop) { const v = await sampleLlamaRamMb(); if (v != null) st.ramMax = Math.max(st.ramMax, v); await sleep(400); }
  })();
  return async () => { st.stop = true; await Promise.all([vramLoop, ramLoop]); return { peakVramMiB: st.vramMax || null, peakLlamaRamMiB: st.ramMax || null }; };
}
const logSize = () => { try { return fs.statSync(LLAMA_LOG).size; } catch { return 0; } };
function oomSince(offset) {
  try {
    const fd = fs.openSync(LLAMA_LOG, 'r');
    const size = fs.fstatSync(fd).size;
    const buf = Buffer.alloc(Math.max(0, size - offset));
    fs.readSync(fd, buf, 0, buf.length, offset);
    fs.closeSync(fd);
    return (buf.toString('utf8').match(/out of memory/gi) || []).length;
  } catch { return null; }
}

// ---------- 요청 ----------
async function directRequest(task, text, signal) {
  const body = { ...buildRequestBody(task, text, { modelAlias: MODEL_ALIAS }), stream: true, stream_options: { include_usage: true } };
  const t0 = performance.now();
  const r = { ok: false, valid: false, ttftMs: null, latencyMs: null, outTokens: null, tps: null };
  try {
    const res = await fetch(`${LLAMA}/v1/chat/completions`, {
      method: 'POST', signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${LLAMA_KEY}` },
      body: JSON.stringify(body),
    });
    if (!res.ok) { r.status = res.status; r.latencyMs = performance.now() - t0; return r; }
    const dec = new TextDecoder();
    let buf = '', content = '', finish, usage, tFirst = null, tLast = null, chunks = 0;
    for await (const chunk of res.body) {
      buf += dec.decode(chunk, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim(); buf = buf.slice(idx + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') continue;
        let j; try { j = JSON.parse(payload); } catch { continue; }
        if (j.usage) usage = j.usage;
        const c = j.choices && j.choices[0];
        if (!c) continue;
        if (c.delta && typeof c.delta.content === 'string' && c.delta.content) {
          if (tFirst == null) tFirst = performance.now();
          tLast = performance.now(); chunks++; content += c.delta.content;
        }
        if (c.finish_reason) finish = c.finish_reason;
      }
    }
    r.latencyMs = performance.now() - t0;
    r.ok = true;
    r.ttftMs = tFirst != null ? tFirst - t0 : null;
    r.outTokens = usage && Number.isFinite(usage.completion_tokens) ? usage.completion_tokens : chunks;
    if (tFirst != null && tLast > tFirst && r.outTokens > 1) r.tps = (r.outTokens - 1) / ((tLast - tFirst) / 1000);
    try { validateOutput(task, content, { finishReason: finish }); r.valid = true; } catch { r.valid = false; }
  } catch (e) {
    r.latencyMs = performance.now() - t0; r.error = e && e.name;
  }
  return r;
}

async function gatewayRequest(task, text, id, gwKey) {
  const t0 = performance.now();
  const r = { ok: false, valid: false, status: null, latencyMs: null, queueMs: null, outTokens: null, tps: null };
  try {
    const res = await fetch(`${GATEWAY}/v1/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gwKey}` },
      body: JSON.stringify({ requestId: id, task, input: { text }, schemaVersion: '1' }),
      signal: AbortSignal.timeout(120000),
    });
    r.status = res.status;
    const j = await res.json().catch(() => null);
    r.latencyMs = performance.now() - t0;
    if (res.status === 200 && j && j.result) {
      r.ok = true; r.valid = true;
      const m = j.meta || {};
      r.queueMs = m.queueMs ?? null; r.outTokens = m.outputTokens ?? null;
      r.serviceMs = m.durationMs ?? null;
      if (m.outputTokens && m.durationMs) r.tps = m.outputTokens / (m.durationMs / 1000);
    } else if (res.status === 429) { r.overloaded = true; }
  } catch (e) { r.latencyMs = performance.now() - t0; r.error = e && e.name; }
  return r;
}

// ---------- 레벨 실행 ----------
async function runLevel(mode, task, concurrency, gwKey) {
  const total = Math.max(4, 2 * concurrency);
  const logOffset = logSize();
  const stopMon = startMonitor();
  const results = [];
  let next = 0;
  const t0 = performance.now();
  const worker = async () => {
    while (true) {
      const i = next++;
      if (i >= total) return;
      const text = fixtures[i % fixtures.length];
      results.push(mode === 'direct'
        ? await directRequest(task, text)
        : await gatewayRequest(task, text, `bench-${task}-${concurrency}-${i}-${Date.now()}`, gwKey));
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  const wallS = (performance.now() - t0) / 1000;
  const mon = await stopMon();
  const done = results.filter((r) => r.ok);
  const lat = done.map((r) => r.latencyMs);
  const tpsArr = done.map((r) => r.tps).filter((v) => v != null);
  const outTok = done.reduce((a, r) => a + (r.outTokens || 0), 0);
  const row = {
    mode, task, concurrency, requests: total, completed: done.length, wallSec: round(wallS, 1),
    p50LatencyMs: round(pct(lat, 50), 0), p95LatencyMs: round(pct(lat, 95), 0), maxLatencyMs: round(Math.max(...lat, 0), 0),
    perRequestTpsAvg: round(tpsArr.reduce((a, b) => a + b, 0) / (tpsArr.length || 1), 1),
    aggregateTps: round(outTok / wallS, 1),
    jsonSuccessRate: round(results.filter((r) => r.valid).length / total, 3),
    peakVramMiB: mon.peakVramMiB, peakLlamaRamMiB: mon.peakLlamaRamMiB,
    oomCount: oomSince(logOffset),
  };
  if (mode === 'direct') {
    const ttft = done.map((r) => r.ttftMs).filter((v) => v != null);
    row.ttftP50Ms = round(pct(ttft, 50), 0); row.ttftP95Ms = round(pct(ttft, 95), 0);
    row.failures = results.filter((r) => !r.ok).length;
  } else {
    const q = done.map((r) => r.queueMs).filter((v) => v != null);
    row.queueP50Ms = round(pct(q, 50), 0); row.queueP95Ms = round(pct(q, 95), 0);
    row.rate429 = round(results.filter((r) => r.overloaded).length / total, 3);
    row.otherFailures = results.filter((r) => !r.ok && !r.overloaded).length;
  }
  console.log(JSON.stringify(row));
  return { summary: row, raw: results.map((r) => ({ ...r, latencyMs: round(r.latencyMs, 0), ttftMs: round(r.ttftMs, 0), tps: round(r.tps, 1) })) };
}

// ---------- 취소 후 회수 ----------
async function cancellationRecovery() {
  const ac = new AbortController();
  const inflight = directRequest('review', fixtures[0], ac.signal);
  await sleep(4000); // 생성이 진행 중인 시점에서 중단
  const tAbort = performance.now();
  ac.abort();
  await inflight;
  // 짧은 새 요청이 완료될 때까지의 시간
  const body = { model: MODEL_ALIAS, messages: [{ role: 'user', content: '1+1은? 숫자만 답하세요.' }], max_tokens: 8, temperature: 0, chat_template_kwargs: { enable_thinking: false } };
  let ok = false;
  while (performance.now() - tAbort < 60000) {
    try {
      const res = await fetch(`${LLAMA}/v1/chat/completions`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${LLAMA_KEY}` },
        body: JSON.stringify(body), signal: AbortSignal.timeout(30000),
      });
      if (res.ok) { await res.json(); ok = true; break; }
    } catch { /* retry */ }
    await sleep(200);
  }
  const ms = round(performance.now() - tAbort, 0);
  console.log(JSON.stringify({ cancellationRecovery: { recovered: ok, msUntilFreshRequestCompleted: ms } }));
  return { recovered: ok, msUntilFreshRequestCompleted: ms };
}

async function main() {
  const mode = process.argv[2] || 'all';
  if (!['direct', 'gateway', 'all'].includes(mode)) throw new Error('mode: direct | gateway | all');
  const out = { startedAt: new Date().toISOString(), fixtures: fixtures.length, maxConcurrentRequestsEnv: readEnvValue('MAX_CONCURRENT_REQUESTS'), levels: [] };
  const offset0 = logSize();

  if (mode === 'direct' || mode === 'all') {
    await directRequest('evaluation', fixtures[0]); // 워밍업(결과 제외)
    for (const task of TASK_NAMES) for (const c of DIRECT_LEVELS) out.levels.push(await runLevel('direct', task, c));
    out.cancellationRecovery = await cancellationRecovery();
  }
  if (mode === 'gateway' || mode === 'all') {
    const gwKey = readEnvValue('GATEWAY_API_KEY');
    await gatewayRequest('evaluation', fixtures[0], `warm-${Date.now()}`, gwKey);
    for (const task of TASK_NAMES) for (const c of GATEWAY_LEVELS) { out.levels.push(await runLevel('gateway', task, c, gwKey)); await sleep(1500); }
  }
  out.totalOomInLog = oomSince(offset0);
  out.finishedAt = new Date().toISOString();
  fs.mkdirSync(BENCH_DIR, { recursive: true });
  const ts = out.startedAt.replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
  const file = path.join(BENCH_DIR, `concurrency-${ts}${mode === 'all' ? '' : '-' + mode}.json`);
  fs.writeFileSync(file, JSON.stringify(out, null, 2));
  console.log(`saved ${file}`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });

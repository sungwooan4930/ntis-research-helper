'use strict';

// 로컬 동시성 벤치마크 (설정 기반). 사용:
//   node scripts/benchmark-local.js direct    (llama-server 직접, 동시 1·2·4)
//   node scripts/benchmark-local.js gateway   (Local Gateway, 동시 1·2·4·8·16)
//   node scripts/benchmark-local.js all
// 옵션: --config <path> (기본 <repo>/config/local.json)  --out <file> (기본 <dataDir>\bench\concurrency-<ts>.json)
//       --quick (동시 1만, 요청 수 최소화)  --direct-levels 1,2  --gateway-levels 1,2  --llama-build <N>
// 포트·키(secretsDir)·로그 경로는 모두 설정에서 읽는다. 키는 출력하지 않는다. 프롬프트 원문·응답 본문은 저장하지 않는다.
//
// 결과 JSON (benchmark-results.json 형태; 04-benchmark.ps1이 reports\<ts>\ 에 저장, Task 11 터널 게이트가 소비):
//   schemaVersion: 1
//   startedAt, finishedAt: ISO 문자열
//   configProfile, llamaBuild(정수|null), modelFile(파일명만)
//   passed: boolean        // criteria 세 항목이 모두 실측으로 true
//   criteria: { levelsCompleted: boolean,   // 모든 레벨이 1건 이상 성공
//               jsonSuccessOk: boolean,     // 모든 레벨 JSON 성공률 >= 0.9
//               noOom: boolean }            // 로그에 out of memory 0건(로그를 읽지 못하면 false)
//   truncated(boolean: --max-minutes 상한에 걸려 일부만 측정 -> passed=false), maxMinutes
//   mode, quick, ownStack(04-benchmark가 스택을 직접 띄웠는지: --own-stack), fixtures, gatewayInfo(/health의 수치·불리언만),
//   skippedLevels[ { mode:'gateway', task, concurrency, skipped:'above-slot-limit', limit } ] (Gateway 동시 처리 수를 넘는 레벨은 측정하지 않음), levels[ { raw: 요청별 수치, summary: { mode, task, concurrency, requests, completed,
//     p50LatencyMs, p95LatencyMs, perRequestTpsAvg, aggregateTps, ppTpsAvg, tgTpsAvg, jsonSuccessRate,
//     peakVramMiB, peakLlamaRamMiB, oomCount, [direct: ttftP50Ms, ttftP95Ms, failures] [gateway: queueP50Ms, rate429, otherFailures] } } ]
//   cancellationRecovery (direct/all), totalOomInLog, summary: { directTgTpsC1, directPpTpsC1, p50LatencyMsC1, p95LatencyMsC1, rate429Max }
// 종료 코드: 0 정상 종료(passed 여부와 무관), 1 오류.

const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { TASKS } = require('../lib/ai/tasks');
const { sampleReviewText } = require('../lib/review');
const { parseCliArgs, loadRunContext, tsStamp, writeJsonAtomic, capGatewayLevels } = require('../deploy/lib/run-context');
const { validateOutput } = require('../lib/ai/validator');
const { buildRequestBody } = require('../local-gateway/inference');

const ROOT = path.join(__dirname, '..');
const MODEL_ALIAS = 'ntis-local-qwen4';
let C; // 실행 컨텍스트(main에서 설정): 포트·키·로그 경로
let LLAMA; let GATEWAY; let LLAMA_KEY; let LLAMA_LOG;
let TASK_NAMES = ['evaluation', 'review'];
let DIRECT_LEVELS = [1, 2, 4];
let GATEWAY_LEVELS = [1, 2, 4, 8, 16];
let MIN_REQUESTS = 4;
let MAX_MIN = 0;
let DEADLINE = Infinity; // --max-minutes: 넘으면 새 요청을 내지 않고 부분 결과를 truncated:true로 저장
const overDeadline = () => Date.now() > DEADLINE;

const FIXTURE_DIR = path.join(ROOT, 'test', 'fixtures', 'proposals');
const fixtures = fs.readdirSync(FIXTURE_DIR).filter((f) => f.endsWith('.txt')).sort()
  .map((f) => fs.readFileSync(path.join(FIXTURE_DIR, f), 'utf8').trim());
const inputFor = (task, text) => (task === 'review' ? sampleReviewText(text) : text); // 검토는 화면이 보내는 구간 형식으로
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
// 서비스 llama-server의 PID(run\llama.pid)로만 측정한다. 이름으로 찾지 않는다.
async function sampleLlamaRamMb() {
  let pid = 0;
  try { pid = parseInt(fs.readFileSync(path.join(C.runDir, 'llama.pid'), 'utf8').trim(), 10); } catch { return null; }
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const out = await sh('powershell.exe', ['-NoProfile', '-Command',
    `(Get-Process -Id ${pid} -ErrorAction SilentlyContinue).WorkingSet64`]);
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
  const body = { ...buildRequestBody(task, inputFor(task, text), { modelAlias: MODEL_ALIAS }), stream: true, stream_options: { include_usage: true } };
  const t0 = performance.now();
  const r = { ok: false, valid: false, ttftMs: null, latencyMs: null, outTokens: null, tps: null };
  try {
    const res = await fetch(`${LLAMA}/v1/chat/completions`, {
      method: 'POST', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(300000)]) : AbortSignal.timeout(300000),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${LLAMA_KEY}` },
      body: JSON.stringify(body),
    });
    if (!res.ok) { r.status = res.status; r.latencyMs = performance.now() - t0; return r; }
    const dec = new TextDecoder();
    let buf = '', content = '', finish, usage, timings, tFirst = null, tLast = null, chunks = 0;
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
        if (j.timings && typeof j.timings === 'object') timings = j.timings;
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
    r.finishReason = finish || null;
    r.outTokens = usage && Number.isFinite(usage.completion_tokens) ? usage.completion_tokens : chunks;
    if (tFirst != null && tLast > tFirst && r.outTokens > 1) r.tps = (r.outTokens - 1) / ((tLast - tFirst) / 1000);
    if (timings) {
      if (Number.isFinite(timings.prompt_per_second)) r.ppTps = timings.prompt_per_second;
      if (Number.isFinite(timings.predicted_per_second)) r.tgTps = timings.predicted_per_second;
    }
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
      body: JSON.stringify({ requestId: id, task, input: { text: inputFor(task, text) }, schemaVersion: '1' }),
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
  const total = Math.max(MIN_REQUESTS, 2 * concurrency);
  const logOffset = logSize();
  const stopMon = startMonitor();
  const results = [];
  let next = 0;
  const t0 = performance.now();
  const worker = async () => {
    while (true) {
      const i = next++;
      if (i >= total || overDeadline()) return;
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
  const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);
  const outTok = done.reduce((a, r) => a + (r.outTokens || 0), 0);
  const row = {
    mode, task, concurrency, requests: total, completed: done.length, wallSec: round(wallS, 1),
    p50LatencyMs: round(pct(lat, 50), 0), p95LatencyMs: round(pct(lat, 95), 0), maxLatencyMs: round(Math.max(...lat, 0), 0),
    perRequestTpsAvg: round(tpsArr.reduce((a, b) => a + b, 0) / (tpsArr.length || 1), 1),
    aggregateTps: round(outTok / wallS, 1),
    ppTpsAvg: round(avg(done.map((r) => r.ppTps).filter((v) => v != null)), 1),
    tgTpsAvg: round(avg(done.map((r) => r.tgTps).filter((v) => v != null)), 1),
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
  return { summary: row, raw: results.map((r) => ({ ...r, latencyMs: round(r.latencyMs, 0), ttftMs: round(r.ttftMs, 0), tps: round(r.tps, 1), ppTps: round(r.ppTps, 1), tgTps: round(r.tgTps, 1) })) };
}

// ---------- 취소 후 회수 ----------
async function slotsState() {
  try {
    const res = await fetch(`${LLAMA}/slots`, { headers: { Authorization: `Bearer ${LLAMA_KEY}` }, signal: AbortSignal.timeout(3000) });
    if (!res.ok) return { status: res.status };
    const arr = await res.json();
    if (!Array.isArray(arr)) return { status: res.status, unexpected: true };
    return { status: 200, busy: arr.filter((x) => x.is_processing).length, total: arr.length };
  } catch { return { status: 0 }; }
}
async function cancellationRecovery() {
  const first = await slotsState();
  if (first.status !== 200) { const o = { measurable: false, reason: `/slots status ${first.status}` }; console.log(JSON.stringify({ cancellationRecovery: o })); return o; }
  const ac = new AbortController();
  const inflight = directRequest('review', fixtures[0], ac.signal);
  await sleep(4000);
  const busyBefore = (await slotsState()).busy;
  const tAbort = performance.now();
  ac.abort();
  await inflight;
  let idleMs = null;
  while (performance.now() - tAbort < 60000) {
    const st = await slotsState();
    if (st.status === 200 && st.busy === 0) { idleMs = round(performance.now() - tAbort, 0); break; }
    await sleep(50);
  }
  const o = { measurable: true, busySlotsBeforeAbort: busyBefore, msUntilAllSlotsIdle: idleMs, pollIntervalMs: 50 };
  console.log(JSON.stringify({ cancellationRecovery: o }));
  return o;
}

// 리뷰 504 원인 진단: 같은 고정 입력(앞 6건)을 direct(스트리밍)와 gateway로 각각 순차 실행해 출력 토큰·finish_reason·지연을 비교
async function diagnose() {
  const gwKey = C.gatewayKey;
  const rows = [];
  for (let i = 0; i < 6; i++) {
    const d = await directRequest('review', fixtures[i]);
    const g = await gatewayRequest('review', fixtures[i], `diag-${i}-${Date.now()}`, gwKey);
    const row = { fixture: i, direct: { latencyMs: round(d.latencyMs, 0), outTokens: d.outTokens, finishReason: d.finishReason, valid: d.valid },
      gateway: { status: g.status, latencyMs: round(g.latencyMs, 0), outTokens: g.outTokens, serviceMs: g.serviceMs } };
    console.log(JSON.stringify(row)); rows.push(row);
  }
  return rows;
}

// 공개 /health 수치만(인증 필요 필드 포함: nCtx 등). 문자열은 버린다.
async function gatewayInfo() {
  try {
    const res = await fetch(`${GATEWAY}/health`, { headers: { Authorization: `Bearer ${C.gatewayKey}` }, signal: AbortSignal.timeout(3000) });
    const j = await res.json();
    const o = {};
    for (const [k, v] of Object.entries(j || {})) if (typeof v === 'number' || typeof v === 'boolean') o[k] = v;
    return o;
  } catch { return null; }
}

const parseLevels = (v, dflt) => {
  if (typeof v !== 'string') return dflt;
  const a = v.split(',').map((x) => parseInt(x, 10));
  if (!a.length || a.some((n) => !Number.isInteger(n) || n < 1 || n > 64)) throw new Error(`invalid levels: ${v}`);
  return a;
};

// passed = 아래 세 기준이 모두 실측으로 true. 레벨이 하나도 없으면(cancel/diagnose 모드 등) 판정하지 않고 false.
function judge(levels, totalOom) {
  const criteria = {
    levelsCompleted: levels.length > 0 && levels.every((l) => l.summary.completed > 0),
    jsonSuccessOk: levels.length > 0 && levels.every((l) => l.summary.jsonSuccessRate != null && l.summary.jsonSuccessRate >= 0.9),
    noOom: totalOom === 0 && levels.every((l) => l.summary.oomCount === 0),
  };
  return { criteria, passed: Object.values(criteria).every((v) => v === true) };
}

function summarize(levels) {
  const d1 = levels.filter((l) => l.summary.mode === 'direct' && l.summary.concurrency === 1);
  const mean = (arr) => { const a = arr.filter((v) => v != null); return a.length ? round(a.reduce((x, y) => x + y, 0) / a.length, 1) : null; };
  const g = levels.filter((l) => l.summary.mode === 'gateway');
  return {
    directTgTpsC1: mean(d1.map((l) => l.summary.tgTpsAvg ?? l.summary.perRequestTpsAvg)),
    directPpTpsC1: mean(d1.map((l) => l.summary.ppTpsAvg)),
    p50LatencyMsC1: mean(levels.filter((l) => l.summary.concurrency === 1).map((l) => l.summary.p50LatencyMs)),
    p95LatencyMsC1: mean(levels.filter((l) => l.summary.concurrency === 1).map((l) => l.summary.p95LatencyMs)),
    rate429Max: g.length ? Math.max(...g.map((l) => l.summary.rate429 || 0)) : null,
  };
}

async function main() {
  const { args, flags } = parseCliArgs(process.argv.slice(2), ['direct-levels', 'gateway-levels', 'llama-build', 'max-minutes']);
  const mode = args[0] || 'all';
  if (!['direct', 'gateway', 'all', 'review-gw', 'cancel', 'diagnose'].includes(mode)) throw new Error('mode: direct | gateway | all | review-gw | cancel | diagnose');
  C = loadRunContext(flags);
  LLAMA = C.llamaUrl; GATEWAY = C.gatewayUrl; LLAMA_KEY = C.llamaKey; LLAMA_LOG = path.join(C.logDir, 'llama-server.err.log');
  const quick = flags.quick === true;
  DIRECT_LEVELS = quick ? [1] : parseLevels(flags['direct-levels'], DIRECT_LEVELS);
  GATEWAY_LEVELS = quick ? [1] : parseLevels(flags['gateway-levels'], GATEWAY_LEVELS);
  if (quick) MIN_REQUESTS = 2;
  if (mode === 'review-gw') { TASK_NAMES = ['review']; GATEWAY_LEVELS = quick ? [1] : [1, 2]; }
  MAX_MIN = Number(flags['max-minutes']) || (quick ? 15 : 45);
  DEADLINE = Date.now() + MAX_MIN * 60000;
  const out = { schemaVersion: 1, startedAt: new Date().toISOString(), ...C.meta, mode, quick, ownStack: flags['own-stack'] === true, fixtures: fixtures.length, gatewayInfo: await gatewayInfo(), levels: [] };
  const offset0 = logSize();
  // 하드 상한: 협조적 중단(overDeadline)이 먹히지 않을 때(요청 하나가 멈춘 경우)에도 부분 결과를 저장하고 끝낸다
  const outFile = typeof flags.out === 'string' ? path.resolve(flags.out)
    : path.join(C.benchDir, `concurrency-${tsStamp(new Date(out.startedAt))}${mode === 'all' ? '' : '-' + mode}.json`);
  const hard = setTimeout(() => {
    try {
      const j = judge(out.levels, null);
      writeJsonAtomic(outFile, { ...out, truncated: true, maxMinutes: MAX_MIN, passed: false, criteria: j.criteria, finishedAt: new Date().toISOString() });
      console.log(`hard time cap hit; partial results saved ${outFile}`);
    } finally { process.exit(1); }
  }, MAX_MIN * 60000 + 240000);

  if (mode === 'direct' || mode === 'all') {
    await directRequest('evaluation', fixtures[0]); // 워밍업(결과 제외)
    for (const task of TASK_NAMES) for (const c of DIRECT_LEVELS) if (!overDeadline()) out.levels.push(await runLevel('direct', task, c));
    // 04-benchmark가 이미 실행 중이던 스택을 재사용하면 --shared-stack: /slots는 다른 요청과 섞이므로 측정하지 않는다
    if (flags['shared-stack'] === true && mode !== 'cancel') out.cancellationRecovery = { measurable: false, skipped: 'stack was not started by this run (--shared-stack): /slots is not attributable' };
    else if (!overDeadline()) out.cancellationRecovery = await cancellationRecovery();
  }
  if (mode === 'cancel') out.cancellationRecovery = await cancellationRecovery();
  if (mode === 'diagnose') out.diagnose = await diagnose();
  if (mode === 'gateway' || mode === 'all' || mode === 'review-gw') {
    const gwKey = C.gatewayKey;
    // cap at the Gateway's effective concurrency (authenticated /health maxConcurrent = llama slots, set by Start-NtisGateway)
    const gwMax = out.gatewayInfo && Number.isInteger(out.gatewayInfo.maxConcurrent) ? out.gatewayInfo.maxConcurrent : null;
    const capped = capGatewayLevels(GATEWAY_LEVELS, gwMax);
    out.skippedLevels = TASK_NAMES.flatMap((task) => capped.skipped.map((s) => ({ mode: 'gateway', task, ...s })));
    for (const s of out.skippedLevels) console.log(`skip gateway ${s.task} c=${s.concurrency}: above-slot-limit (Gateway max concurrency ${s.limit})`);
    await gatewayRequest('evaluation', fixtures[0], `warm-${Date.now()}`, gwKey);
    for (const task of TASK_NAMES) for (const c of capped.run) { if (overDeadline()) break; out.levels.push(await runLevel('gateway', task, c, gwKey)); await sleep(1500); }
  }
  out.totalOomInLog = oomSince(offset0);
  const j = judge(out.levels, out.totalOomInLog);
  out.truncated = overDeadline();
  out.maxMinutes = MAX_MIN;
  out.passed = j.passed && !out.truncated;
  out.criteria = j.criteria;
  out.summary = summarize(out.levels);
  out.finishedAt = new Date().toISOString();
  const result = out; // levels[i] = { summary, raw }: raw는 요청별 숫자·상태 코드만(프롬프트·응답 본문 없음)
  clearTimeout(hard);
  writeJsonAtomic(outFile, result);
  console.log(`saved ${outFile}${out.truncated ? ' (TRUNCATED at the time cap)' : ''}`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });

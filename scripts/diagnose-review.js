'use strict';

// review 작업 실패 진단: llama-server에 직접(Gateway 우회) 비스트리밍으로 요청하고
// finish_reason · completion_tokens · 필드별 항목 수/문자열 길이 "숫자만" 기록한다. 모델 출력 텍스트는 저장·출력하지 않는다.
//   node scripts/diagnose-review.js [task=review] [count=30] [variant=current]
// variant: current(현재 코드의 buildRequestBody) | pp<번호>(presence_penalty 덮어쓰기, 예: pp1.5)
// 결과 JSON: C:\LocalLLM\bench\diagnose-<task>-<variant>-<timestamp>.json

const fs = require('node:fs');
const path = require('node:path');
const { buildRequestBody } = require('../local-gateway/inference');
const { validateOutput } = require('../lib/ai/validator');
const { TASKS } = require('../lib/ai/tasks');

const task = process.argv[2] || 'review';
const count = Number(process.argv[3]) || 30;
const variant = process.argv[4] || 'current';
const LLAMA = 'http://127.0.0.1:9931';
const KEY = fs.readFileSync('C:\\LocalLLM\\secrets\\llama-api-key.txt', 'utf8').trim();
const dir = path.join(__dirname, '..', 'test', 'fixtures', 'proposals');
const fixtures = fs.readdirSync(dir).filter((f) => f.endsWith('.txt')).sort().slice(0, count)
  .map((f) => fs.readFileSync(path.join(dir, f), 'utf8').trim());

const len = (s) => [...String(s)].length;
function shape(obj) {
  // 필드별 항목 수(배열)·문자열 길이만 추출
  const out = {};
  if (!obj || typeof obj !== 'object') return out;
  for (const [k, v] of Object.entries(obj)) {
    if (Array.isArray(v)) out[k] = { items: v.length, maxItemChars: Math.max(0, ...v.map((x) => len(x))) };
    else if (typeof v === 'string') out[k] = { chars: len(v) };
    else if (v && typeof v === 'object') out[k] = shape(v);
  }
  return out;
}

async function one(text, i) {
  const body = buildRequestBody(task, text, { modelAlias: 'ntis-local-qwen4' });
  const m = /^pp(-?[\d.]+)$/.exec(variant);
  if (m) body.presence_penalty = Number(m[1]);
  const t0 = performance.now();
  const row = { i, variant };
  try {
    const res = await fetch(`${LLAMA}/v1/chat/completions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
      body: JSON.stringify(body), signal: AbortSignal.timeout(TASKS[task].timeouts.local * 2),
    });
    row.status = res.status;
    const j = await res.json();
    row.ms = Math.round(performance.now() - t0);
    const c = j.choices && j.choices[0];
    row.finishReason = c && c.finish_reason;
    row.completionTokens = j.usage && j.usage.completion_tokens;
    const content = c && c.message && c.message.content;
    try {
      const parsed = JSON.parse(content);
      row.shape = shape(parsed);
    } catch { row.parse = 'fail'; row.contentChars = typeof content === 'string' ? len(content) : null; }
    try { const v = validateOutput(task, content, { finishReason: row.finishReason }); row.valid = true; row.warnings = v.warnings; } catch (e) { row.valid = false; row.errCode = e.code; }
  } catch (e) { row.ms = Math.round(performance.now() - t0); row.error = e && e.name; row.valid = false; }
  console.log(JSON.stringify(row));
  return row;
}

(async () => {
  const rows = [];
  const conc = Number(process.env.CONC) || 1; let next = 0;
  await Promise.all(Array.from({ length: conc }, async () => { while (next < fixtures.length) { const i = next++; rows.push(await one(fixtures[i], i)); } }));
  const bad = rows.filter((r) => !r.valid);
  const summary = { task, variant, n: rows.length, failures: bad.length, byFinish: {}, failMs: bad.map((r) => r.ms), failTokens: bad.map((r) => r.completionTokens) };
  for (const r of rows) { const k = `${r.finishReason}/${r.valid ? 'ok' : 'bad'}`; summary.byFinish[k] = (summary.byFinish[k] || 0) + 1; }
  console.log(JSON.stringify({ summary }));
  fs.mkdirSync('C:\\LocalLLM\\bench', { recursive: true });
  const ts = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
  fs.writeFileSync(`C:\\LocalLLM\\bench\\diagnose-${task}-${variant}-${ts}.json`, JSON.stringify({ summary, rows }, null, 2));
})();

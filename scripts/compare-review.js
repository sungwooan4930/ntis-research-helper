'use strict';

// 신청서 검토 전후 비교: 수정본에 원문이 얼마나 남는지 잰다. 합성 문서만 쓰고, 결과에는 숫자만 남긴다(본문·응답 저장 금지).
//   node scripts/compare-review.js new   [--sizes 5000,10000,20000] [--sets 3] [--provider local|groq] [--out <file>]
//   node scripts/compare-review.js old --old-dir <폴더>   옛 버전(git show <커밋>:lib/ai/... 로 꺼낸 tasks.js·schemas)
// new: 화면과 같은 진행기(public/review-run.js) → 이 프로세스의 server.js 라우트 → 로컬 Gateway 또는 Groq
// old: 옛 프롬프트를 llama-server에 직접 보낸다(당시에도 요청 한 번이었다). 05-start.ps1로 로컬 서버를 먼저 켠다.
// Groq는 .env의 키와 GROQ_PRIVACY_VERIFIED=true가 있어야 한다. 하루 한도가 있으므로 --sizes 20000 --sets 1로만 쓴다.

const fs = require('node:fs');
const path = require('node:path');
const { parseCliArgs, loadRunContext } = require('../deploy/lib/run-context');
const S = require('../public/segments');
const R = require('../public/review-run');

const ROOT = path.join(__dirname, '..');
const { args, flags } = parseCliArgs(process.argv.slice(2), ['sizes', 'sets', 'provider', 'old-dir']);
const mode = args[0] || 'new';
const provider = flags.provider || 'local';
const sizes = String(flags.sizes || '5000,10000,20000').split(',').map(Number);
const sets = Number(flags.sets) || 3;

const DIR = path.join(ROOT, 'test', 'fixtures', 'proposals');
const fixtures = fs.readdirSync(DIR).filter((f) => f.endsWith('.txt')).sort().map((f) => fs.readFileSync(path.join(DIR, f), 'utf8').trim());

// 합성 신청서를 이어 붙여 원하는 길이로 만든다. 세트마다 시작 문서가 다르고, 세부 과제마다 고유한 수치를 넣는다.
function makeDoc(size, set) {
  const parts = [];
  for (let i = 0; S.count(parts.join('\n\n')) < size; i++) {
    const n = set * 100 + i + 1;
    parts.push(`세부 과제 ${n}. 연구비 ${n * 13}백만원, 참여 인력 ${n + 4}명`, fixtures[(set * 10 + i) % fixtures.length]);
  }
  return Array.from(parts.join('\n\n')).slice(0, size).join('').trim();
}

const sentences = (t) => t.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter((s) => S.count(s) >= 8);
const numbers = (t) => t.normalize('NFKC').replace(/(\d),(?=\d{3}(?!\d))/g, '$1').match(/\d+(?:\.\d+)?/g) || [];
const ratio = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 100);

function keptNumbers(original, revised) {
  const left = numbers(revised);
  return numbers(original).filter((n) => { const i = left.indexOf(n); if (i >= 0) left.splice(i, 1); return i >= 0; }).length;
}

// replaced: 적용된 제안으로 바뀐 문단의 원문
function measure(original, revised, replaced = []) {
  const all = sentences(original);
  const verbatim = all.filter((s) => revised.includes(s)).length;
  const covered = all.filter((s) => revised.includes(s) || replaced.some((p) => p.includes(s))).length;
  return {
    chars: S.count(original), revisedChars: S.count(revised),
    sentences: all.length, verbatimPct: ratio(verbatim, all.length), coveredPct: ratio(covered, all.length),
    numbers: numbers(original).length, numbersKeptPct: ratio(keptNumbers(original, revised), numbers(original).length),
  };
}

async function startApp() {
  require('dotenv').config({ path: path.join(ROOT, '.env'), quiet: true });
  process.env.RATE_LIMIT_REVIEW = '100000'; // 이 프로세스에만: 한도 대기가 측정 시간에 섞이지 않게
  const { createApp } = require('../server');
  const { loadConfig } = require('../lib/ai/config');
  const { buildRegistry } = require('../lib/ai/registry');
  const { CircuitBreaker } = require('../lib/ai/circuit-breaker');
  const { Limiter } = require('../lib/ai/concurrency');
  const { createOrchestrator } = require('../lib/ai/orchestrator');
  const env = { ...process.env, LOCAL_ENABLED: String(provider === 'local'), GROQ_ENABLED: String(provider === 'groq'), OPENROUTER_ENABLED: 'false', LLM_PROVIDERS: '' };
  if (provider === 'local') {
    const C = loadRunContext(flags);
    Object.assign(env, { LOCAL_API_URL: C.gatewayUrl, LOCAL_API_KEY: C.gatewayKey, CF_ACCESS_CLIENT_ID: '', CF_ACCESS_CLIENT_SECRET: '' });
  } else if (env.GROQ_PRIVACY_VERIFIED !== 'true' || !env.GROQ_API_KEY) throw new Error('Groq 키 또는 GROQ_PRIVACY_VERIFIED=true가 없습니다.');
  const config = loadConfig(env);
  const events = [];
  const orchestrator = createOrchestrator({
    descriptors: buildRegistry(config), breaker: new CircuitBreaker(), config, log: (f) => events.push({ ...f }),
    limiter: new Limiter({ maxConcurrent: config.globalConcurrency, maxQueue: 16, maxWaitMs: 10000 }),
  });
  const server = await new Promise((r) => { const s = createApp({ orchestrator }).listen(0, '127.0.0.1', () => r(s)); });
  return { events, base: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } };
}

async function runNew(app, size, set) {
  const text = makeDoc(size, set);
  const run = R.create(text);
  const waits = [];
  const t0 = Date.now();
  await R.advance(run, {
    isCancelled: () => false,
    onChange() {},
    sleep: (sec) => { waits.push(sec); return new Promise((r) => setTimeout(r, sec * 1000)); },
    async post(p, body) {
      const res = await fetch(app.base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, allowCloud: provider === 'groq' }) });
      return { ok: res.ok, status: res.status, data: await res.json(), retryAfterSec: Number(res.headers.get('retry-after')) || undefined };
    },
  });
  const applied = run.edits.filter((e) => e.applied);
  const count = (type) => run.edits.filter((e) => e.check.warnings.some((w) => w.type === type)).length;
  return {
    size, set, ms: Date.now() - t0, sections: run.sections.length, sectionsDone: run.sections.filter((s) => s.status === 'done').length,
    summary: run.summaryStatus, stop: run.stop, waits, edits: run.edits.length, applied: applied.length,
    lost: count('lost'), invented: count('invented'), short: count('short'), blanks: S.countBlanks(R.revisedText(run), text),
    ...measure(text, R.revisedText(run), applied.map((e) => e.original)),
  };
}

async function runOld(C, oldTasks, size, set) {
  const text = makeDoc(size, set);
  const spec = oldTasks.review;
  const t0 = Date.now();
  const res = await fetch(`${C.llamaUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${C.llamaKey}` },
    body: JSON.stringify({
      model: 'ntis-local-qwen4', messages: spec.buildMessages(text), max_tokens: spec.maxOutputTokens, temperature: 0.3, top_k: 20, min_p: 0.01,
      presence_penalty: 0, chat_template_kwargs: { enable_thinking: false },
      response_format: { type: 'json_schema', json_schema: { name: 'review', schema: spec.schema } },
    }),
  });
  const row = { size, set, ms: 0, status: res.status };
  const data = await res.json();
  row.ms = Date.now() - t0;
  let out = null;
  try { out = JSON.parse(data.choices[0].message.content); } catch { row.invalid = true; }
  return out ? { ...row, ...measure(text, out.revisedContent) } : row;
}

async function main() {
  const jobs = sizes.flatMap((size) => Array.from({ length: sets }, (_, set) => [size, set]));
  let run;
  let app = null;
  if (mode === 'old') {
    const C = loadRunContext(flags);
    const { TASKS } = require(path.resolve(flags['old-dir'], 'tasks.js'));
    run = (size, set) => runOld(C, TASKS, size, set);
  } else {
    app = await startApp();
    run = (size, set) => runNew(app, size, set);
  }
  const rows = [];
  const lanes = provider === 'groq' ? 1 : 2; // Gateway 동시 처리 수
  await Promise.all(Array.from({ length: lanes }, async () => {
    while (jobs.length) {
      const row = await run(...jobs.shift());
      rows.push(row);
      console.log(JSON.stringify(row));
    }
  }));
  const out = { mode, provider, at: new Date().toISOString(), rows };
  if (app) {
    const stat = (task) => {
      const e = app.events.filter((x) => x.task === task);
      const answered = e.filter((x) => x.schemaValid !== undefined);
      const errors = {};
      for (const x of e) if (x.status !== 'ok') { const k = x.schemaValid === false ? 'INVALID_OUTPUT' : x.errorCode; errors[k] = (errors[k] || 0) + 1; }
      return {
        requests: e.length, ok: e.filter((x) => x.status === 'ok').length, answered: answered.length, schemaValid: answered.filter((x) => x.schemaValid).length, errors,
        maxMs: Math.max(0, ...e.map((x) => x.durationMs)), inputTokens: e.map((x) => x.inputTokens).filter(Number.isFinite), outputTokens: e.map((x) => x.outputTokens).filter(Number.isFinite),
      };
    };
    out.requests = { review: stat('review'), review_summary: stat('review_summary') };
    console.log(JSON.stringify(out.requests));
    app.close();
  }
  if (flags.out) fs.writeFileSync(path.resolve(flags.out), JSON.stringify(out, null, 2));
}

main().catch((e) => { console.error(e.message); process.exit(1); });

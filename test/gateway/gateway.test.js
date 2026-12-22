'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { createGatewayApp, loadGatewayConfig } = require('../../local-gateway/server');
const { TASKS } = require('../../lib/ai/tasks');
const { LOG_KEYS } = require('../../lib/ai/log');

const KEY = 'gw-test-key-0123456789';
const LLAMA_KEY = 'llama-test-key-abc';

const OK_EVAL = {
  clarity: { score: 7, comment: '명확함' },
  originality: { score: 6, comment: '독창성' },
  feasibility: { score: 8, comment: '실현 가능' },
  impact: { score: 7, comment: '파급 효과' },
  totalScore: 7,
  summary: '요약',
  suggestions: ['제안1', '제안2', '제안3'],
};
const OK_KW = { keywords: ['양자암호', '키분배'] };

function llamaResponse(content, { finishReason = 'stop', status = 200, usage = { prompt_tokens: 120, completion_tokens: 30 } } = {}) {
  const body = typeof content === 'string' || content === null
    ? content
    : JSON.stringify(content);
  return new Response(JSON.stringify({
    choices: [{ index: 0, message: { role: 'assistant', content: body }, finish_reason: finishReason }],
    usage,
    model: 'D:/models/qwen.gguf',
  }), { status, headers: { 'content-type': 'application/json' } });
}

const abortError = () => new DOMException('This operation was aborted', 'AbortError');

// 가짜 llama-server. hold() 모드에서는 각 호출이 release될 때까지 대기한다(signal abort 시 reject).
function fakeLlama() {
  const calls = [];
  const aux = []; // /props·/tokenize 호출(calls와 분리해 기존 호출 수 단언 유지)
  let propsReply = () => new Response('{"error":"nope"}', { status: 500 }); // 기본: /props 실패 → 정적 한도
  let tokenizeReply = (body) => new Response(JSON.stringify({ tokens: new Array([...body.content].length).fill(1) }), { status: 200 });
  let mode = 'auto';
  let reply = () => llamaResponse(OK_KW);
  const waiters = [];
  async function fetchImpl(url, init = {}) {
    if (/\/(props|tokenize)$/.test(String(url))) {
      const body = init.body ? JSON.parse(init.body) : undefined;
      aux.push({ url: String(url), init, body });
      return String(url).endsWith('/props') ? propsReply() : tokenizeReply(body);
    }
    const call = { url: String(url), init, body: init.body ? JSON.parse(init.body) : undefined, aborted: false };
    calls.push(call);
    const signal = init.signal;
    if (signal) signal.addEventListener('abort', () => { call.aborted = true; }, { once: true });
    if (mode === 'auto') return reply(call);
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) return reject(abortError());
      call.release = () => resolve(reply(call));
      if (signal) signal.addEventListener('abort', () => reject(abortError()), { once: true });
      for (const w of waiters.splice(0)) w();
    });
  }
  return {
    calls,
    aux,
    setProps(fn) { propsReply = fn; },
    setTokenize(fn) { tokenizeReply = fn; },
    fetchImpl,
    hold() { mode = 'hold'; },
    setReply(fn) { reply = fn; },
    taskCalls() { return calls.filter((c) => c.url.endsWith('/chat/completions')); },
  };
}

async function until(pred, ms = 3000) {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error('until: timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

async function start({ env = {}, llama = fakeLlama() } = {}) {
  const config = loadGatewayConfig({ GATEWAY_API_KEY: KEY, ...env });
  const app = createGatewayApp({ config, fetchImpl: llama.fetchImpl });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    app,
    base,
    llama,
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }),
  };
}

async function withGateway(opts, fn) {
  const gw = await start(opts);
  try { await fn(gw); } finally { await gw.close(); }
}

const auth = (key = KEY) => ({ Authorization: `Bearer ${key}` });

function postTask(base, body, { headers = auth(), signal, raw } = {}) {
  return fetch(`${base}/v1/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: raw !== undefined ? raw : JSON.stringify(body),
    signal,
  });
}

const task = (name, text, extra = {}) => ({ requestId: 'req-1', task: name, input: { text }, schemaVersion: '1', ...extra });

async function expectError(res, status, code) {
  assert.strictEqual(res.status, status);
  assert.match(res.headers.get('content-type') || '', /application\/json/);
  const j = await res.json();
  assert.strictEqual(j.error.code, code);
  assert.strictEqual(typeof j.error.message, 'string');
  return j;
}

// ---------- 인증·경로 ----------

test('gateway: no auth → 401', async () => {
  await withGateway({}, async ({ base, llama }) => {
    await expectError(await postTask(base, task('keywords', '양자 암호'), { headers: {} }), 401, 'AUTH');
    await expectError(await fetch(`${base}/ready`), 401, 'AUTH');
    assert.strictEqual(llama.calls.length, 0);
  });
});

test('gateway: wrong key → 401', async () => {
  await withGateway({}, async ({ base, llama }) => {
    await expectError(await postTask(base, task('keywords', '양자'), { headers: auth('wrong') }), 401, 'AUTH');
    await expectError(await postTask(base, task('keywords', '양자'), { headers: auth(`${KEY}x`) }), 401, 'AUTH');
    await expectError(await postTask(base, task('keywords', '양자'), { headers: { Authorization: KEY } }), 401, 'AUTH');
    await expectError(await postTask(base, task('keywords', '양자'), { headers: { Authorization: `Basic ${KEY}` } }), 401, 'AUTH');
    assert.strictEqual(llama.calls.length, 0);
  });
});

test('gateway: empty configured key rejects everything', async () => {
  await withGateway({ env: { GATEWAY_API_KEY: '' } }, async ({ base }) => {
    await expectError(await postTask(base, task('keywords', '양자'), { headers: { Authorization: 'Bearer ' } }), 401, 'AUTH');
  });
});

test('gateway: unknown path → 404', async () => {
  await withGateway({}, async ({ base }) => {
    await expectError(await fetch(`${base}/nope`), 404, 'NOT_FOUND');
    await expectError(await fetch(`${base}/nope`, { headers: auth() }), 404, 'NOT_FOUND');
    await expectError(await fetch(`${base}/v1/tasks`, { headers: auth() }), 404, 'NOT_FOUND');
    await expectError(await fetch(`${base}/health`, { method: 'POST' }), 404, 'NOT_FOUND');
    await expectError(await fetch(`${base}/v1/chat/completions`, { method: 'POST', headers: auth() }), 404, 'NOT_FOUND');
  });
});

test('gateway: GET /v1/models → 404', async () => {
  await withGateway({}, async ({ base, llama }) => {
    await expectError(await fetch(`${base}/v1/models`, { headers: auth() }), 404, 'NOT_FOUND');
    assert.strictEqual(llama.calls.length, 0);
  });
});

test('gateway: /health is unauthenticated and minimal; no x-powered-by', async () => {
  await withGateway({}, async ({ base, llama }) => {
    const res = await fetch(`${base}/health`);
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(await res.json(), { status: 'ok' });
    assert.strictEqual(res.headers.get('x-powered-by'), null);
    assert.strictEqual(llama.calls.length, 0);
  });
});

// ---------- 요청 검증 ----------

test('gateway: model field in body → 400 UNKNOWN_FIELD', async () => {
  await withGateway({}, async ({ base, llama }) => {
    await expectError(await postTask(base, task('keywords', '양자', { model: 'other' })), 400, 'UNKNOWN_FIELD');
    await expectError(await postTask(base, task('keywords', '양자', { max_tokens: 99999 })), 400, 'UNKNOWN_FIELD');
    await expectError(await postTask(base, { ...task('keywords', '양자'), input: { text: '양자', system_prompt: 'x' } }), 400, 'UNKNOWN_FIELD');
    assert.strictEqual(llama.calls.length, 0);
  });
});

test('gateway: task "chat" → 400', async () => {
  await withGateway({}, async ({ base, llama }) => {
    await expectError(await postTask(base, task('chat', '안녕')), 400, 'INPUT_INVALID');
    await expectError(await postTask(base, task('__proto__', '안녕')), 400, 'INPUT_INVALID');
    await expectError(await postTask(base, task('keywords', '양자', { schemaVersion: '2' })), 400, 'INPUT_INVALID');
    await expectError(await postTask(base, { task: 'keywords', input: { text: '양자' } }), 400, 'INPUT_INVALID');
    await expectError(await postTask(base, task('keywords', '   ')), 400, 'INPUT_INVALID');
    await expectError(await postTask(base, task('keywords', 42)), 400, 'INPUT_INVALID');
    await expectError(await postTask(base, { ...task('keywords', 'x'), input: 'x' }), 400, 'INPUT_INVALID');
    await expectError(await postTask(base, [task('keywords', 'x')]), 400, 'INPUT_INVALID');
    await expectError(await postTask(base, null, { raw: '{"task": ' }), 400, 'INPUT_INVALID');
    assert.strictEqual(llama.calls.length, 0);
  });
});

test('gateway: evaluation 15,001자 → 413 and llama never called', async () => {
  await withGateway({}, async ({ base, llama }) => {
    await expectError(await postTask(base, task('evaluation', '가'.repeat(15001))), 413, 'INPUT_TOO_LONG');
    assert.strictEqual(llama.calls.length, 0);
  });
});

test('gateway: input length counts code points; env overrides limit', async () => {
  const llama = fakeLlama();
  llama.setReply(() => llamaResponse(OK_EVAL));
  await withGateway({ llama }, async ({ base }) => {
    // 서로게이트 쌍 15,000개(UTF-16 길이 30,000)는 15,000자로 계산되어 허용
    const res = await postTask(base, task('evaluation', '😀'.repeat(15000)));
    assert.strictEqual(res.status, 200);
  });
  await withGateway({ env: { MAX_KEYWORD_INPUT_CHARS: '10' } }, async ({ base, llama: l }) => {
    const jl = await expectError(await postTask(base, task('keywords', '가'.repeat(11))), 413, 'INPUT_TOO_LONG');
    assert.strictEqual(jl.error.limitChars, 10);
    assert.strictEqual((await postTask(base, task('keywords', '가'.repeat(10)))).status, 200);
    assert.strictEqual(l.taskCalls().length, 1);
  });
});

test('gateway: body > 256KiB → 413', async () => {
  await withGateway({}, async ({ base, llama }) => {
    const j = await expectError(await postTask(base, task('review', 'a'.repeat(300 * 1024))), 413, 'INPUT_TOO_LONG');
    assert.ok(!JSON.stringify(j).includes('aaaa'));
    assert.strictEqual(llama.calls.length, 0);
  });
});

// ---------- 성공 경로 ----------

test('gateway: valid → 200 with meta.model ntis-local-qwen4 and llama request has exactly the fixed params', async () => {
  const llama = fakeLlama();
  llama.setReply(() => llamaResponse(OK_EVAL));
  await withGateway({ llama, env: { LLAMA_API_KEY: LLAMA_KEY } }, async ({ base }) => {
    const text = '양자 암호 키 분배 연구계획서';
    const res = await postTask(base, task('evaluation', text));
    assert.strictEqual(res.status, 200);
    const j = await res.json();
    assert.deepStrictEqual(j.result, OK_EVAL);
    assert.strictEqual(j.meta.model, 'ntis-local-qwen4');
    assert.strictEqual(j.meta.inputTokens, 120);
    assert.strictEqual(j.meta.outputTokens, 30);
    assert.strictEqual(typeof j.meta.queueMs, 'number');
    assert.strictEqual(typeof j.meta.durationMs, 'number');
    assert.deepStrictEqual(j.meta.warnings, []);
    assert.deepStrictEqual(Object.keys(j).sort(), ['meta', 'result']);

    assert.strictEqual(llama.calls.length, 1);
    const call = llama.calls[0];
    assert.strictEqual(call.url, 'http://127.0.0.1:9931/v1/chat/completions');
    assert.strictEqual(call.init.method, 'POST');
    const h = new Headers(call.init.headers);
    assert.strictEqual(h.get('authorization'), `Bearer ${LLAMA_KEY}`);
    assert.match(h.get('content-type'), /application\/json/);
    assert.deepStrictEqual(call.body, {
      model: 'ntis-local-qwen4',
      messages: TASKS.evaluation.buildMessages(text),
      max_tokens: 1536,
      temperature: 0.3,
      top_k: 20,
      min_p: 0.01,
      presence_penalty: 0,
      chat_template_kwargs: { enable_thinking: false },
      response_format: { type: 'json_schema', json_schema: { name: 'evaluation', schema: TASKS.evaluation.schema } },
    });
  });
});

test('gateway: no llama Authorization header when LLAMA_API_KEY unset', async () => {
  await withGateway({}, async ({ base, llama }) => {
    assert.strictEqual((await postTask(base, task('keywords', '양자'))).status, 200);
    assert.strictEqual(new Headers(llama.calls[0].init.headers).get('authorization'), null);
  });
});

// ---------- 동시성 ----------

test('gateway: 3rd concurrent request waits then succeeds', async () => {
  const llama = fakeLlama();
  llama.hold();
  await withGateway({ llama }, async ({ base, app }) => {
    const limiter = app.locals.limiter;
    const p = [1, 2, 3].map(() => postTask(base, task('keywords', '양자')));
    await until(() => llama.taskCalls().length === 2 && limiter.stats().queued === 1);
    assert.deepStrictEqual(limiter.stats(), { active: 2, queued: 1 });
    llama.taskCalls()[0].release();
    await until(() => llama.taskCalls().length === 3);
    llama.taskCalls()[1].release();
    llama.taskCalls()[2].release();
    const res = await Promise.all(p);
    for (const r of res) assert.strictEqual(r.status, 200);
    const bodies = await Promise.all(res.map((r) => r.json()));
    for (const b of bodies) assert.deepStrictEqual(b.result, OK_KW);
  });
});

test('gateway: 7th concurrent → 429', async () => {
  const llama = fakeLlama();
  llama.hold();
  await withGateway({ llama }, async ({ base, app }) => {
    const limiter = app.locals.limiter;
    const p = [];
    for (let i = 0; i < 6; i++) p.push(postTask(base, task('keywords', '양자')));
    await until(() => limiter.stats().active === 2 && limiter.stats().queued === 4);
    await expectError(await postTask(base, task('keywords', '양자')), 429, 'OVERLOADED');
    // 나머지 6건은 순서대로 처리된다
    let released = 0;
    while (released < 6) {
      await until(() => llama.taskCalls().length > released);
      llama.taskCalls()[released++].release();
    }
    for (const r of await Promise.all(p)) assert.strictEqual(r.status, 200);
    assert.strictEqual(llama.taskCalls().length, 6);
  });
});

test('gateway: queue wait over MAX_QUEUE_WAIT_MS → 429', async () => {
  const llama = fakeLlama();
  llama.hold();
  await withGateway({ llama, env: { MAX_CONCURRENT_REQUESTS: '1', MAX_QUEUE_WAIT_MS: '50' } }, async ({ base }) => {
    const first = postTask(base, task('keywords', '양자'));
    await until(() => llama.taskCalls().length === 1);
    await expectError(await postTask(base, task('keywords', '양자')), 429, 'OVERLOADED');
    llama.taskCalls()[0].release();
    assert.strictEqual((await first).status, 200);
    assert.strictEqual(llama.taskCalls().length, 1);
  });
});

test('gateway: client disconnect aborts llama fetch', async () => {
  const llama = fakeLlama();
  llama.hold();
  await withGateway({ llama }, async ({ base, app }) => {
    const ac = new AbortController();
    const p = postTask(base, task('keywords', '양자'), { signal: ac.signal }).catch((e) => e);
    await until(() => llama.taskCalls().length === 1);
    const call = llama.taskCalls()[0];
    assert.strictEqual(call.init.signal.aborted, false);
    ac.abort();
    await until(() => call.aborted);
    assert.strictEqual(call.init.signal.aborted, true);
    assert.strictEqual((await p).name, 'AbortError');
    await until(() => app.locals.limiter.stats().active === 0);
  });
});

test('gateway: client disconnect while queued leaves the queue', async () => {
  const llama = fakeLlama();
  llama.hold();
  await withGateway({ llama, env: { MAX_CONCURRENT_REQUESTS: '1' } }, async ({ base, app }) => {
    const limiter = app.locals.limiter;
    const first = postTask(base, task('keywords', '양자'));
    await until(() => llama.taskCalls().length === 1);
    const ac = new AbortController();
    const queued = postTask(base, task('keywords', '양자'), { signal: ac.signal }).catch((e) => e);
    await until(() => limiter.stats().queued === 1);
    ac.abort();
    await until(() => limiter.stats().queued === 0);
    llama.taskCalls()[0].release();
    assert.strictEqual((await first).status, 200);
    assert.strictEqual((await queued).name, 'AbortError');
    assert.strictEqual(llama.taskCalls().length, 1);
  });
});

// ---------- llama 오류 매핑 ----------

test('gateway: invalid llama JSON → 502 INVALID_OUTPUT', async () => {
  const llama = fakeLlama();
  const MARK = '모델출력원문_MARK_987';
  llama.setReply(() => llamaResponse(`여기 결과입니다: ${MARK} {"keywords":`));
  await withGateway({ llama }, async ({ base }) => {
    const j = await expectError(await postTask(base, task('keywords', '양자')), 502, 'INVALID_OUTPUT');
    assert.ok(!JSON.stringify(j).includes(MARK));
  });
});

test('gateway: truncated (finish_reason length) or schema-invalid output → 502', async () => {
  const llama = fakeLlama();
  llama.setReply(() => llamaResponse(OK_KW, { finishReason: 'length' }));
  await withGateway({ llama }, async ({ base }) => {
    await expectError(await postTask(base, task('keywords', '양자')), 502, 'INVALID_OUTPUT');
    llama.setReply(() => llamaResponse({ keywords: 'not-an-array' }));
    await expectError(await postTask(base, task('keywords', '양자')), 502, 'INVALID_OUTPUT');
    llama.setReply(() => llamaResponse(null));
    await expectError(await postTask(base, task('keywords', '양자')), 502, 'INVALID_OUTPUT');
    llama.setReply(() => new Response('<html>not json</html>', { status: 200 }));
    await expectError(await postTask(base, task('keywords', '양자')), 502, 'INVALID_OUTPUT');
  });
});

test('gateway: llama down / non-2xx → 503 UNAVAILABLE without upstream body', async () => {
  const llama = fakeLlama();
  const MARK = 'UPSTREAM_SECRET_BODY_555';
  llama.setReply(() => { throw new TypeError(`fetch failed ${MARK}`); });
  await withGateway({ llama }, async ({ base }) => {
    let j = await expectError(await postTask(base, task('keywords', '양자')), 503, 'UNAVAILABLE');
    assert.ok(!JSON.stringify(j).includes(MARK));
    llama.setReply(() => new Response(JSON.stringify({ error: { message: `Loading model ${MARK}` } }), { status: 503 }));
    j = await expectError(await postTask(base, task('keywords', '양자')), 503, 'UNAVAILABLE');
    assert.ok(!JSON.stringify(j).includes(MARK));
    llama.setReply(() => new Response(MARK, { status: 400 }));
    await expectError(await postTask(base, task('keywords', '양자')), 503, 'UNAVAILABLE');
    llama.setReply(() => new Response(MARK, { status: 500 }));
    await expectError(await postTask(base, task('keywords', '양자')), 503, 'UNAVAILABLE');
  });
});

test('gateway: llama timeout → 504 TIMEOUT', async () => {
  const llama = fakeLlama();
  llama.setReply(() => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); });
  await withGateway({ llama }, async ({ base }) => {
    await expectError(await postTask(base, task('keywords', '양자')), 504, 'TIMEOUT');
  });
});

// ---------- /ready ----------

test('gateway: /ready 503 when llama down', async () => {
  const llama = fakeLlama();
  llama.setReply(() => { throw new TypeError('fetch failed'); });
  await withGateway({ llama }, async ({ base }) => {
    const res = await fetch(`${base}/ready`, { headers: auth() });
    assert.strictEqual(res.status, 503);
    assert.deepStrictEqual(await res.json(), { ready: false });
    llama.setReply(() => new Response('{"error":"loading"}', { status: 503 }));
    const res2 = await fetch(`${base}/ready`, { headers: auth() });
    assert.strictEqual(res2.status, 503);
    assert.deepStrictEqual(await res2.json(), { ready: false });
  });
});

test('gateway: /ready 200 when llama healthy (origin /health, llama bearer)', async () => {
  const llama = fakeLlama();
  llama.setReply(() => new Response('{"status":"ok"}', { status: 200 }));
  await withGateway({ llama, env: { LLAMA_API_KEY: LLAMA_KEY } }, async ({ base }) => {
    const res = await fetch(`${base}/ready`, { headers: auth() });
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(await res.json(), { ready: true, active: 0, queued: 0 });
    assert.strictEqual(llama.calls[0].url, 'http://127.0.0.1:9931/health');
    assert.strictEqual(new Headers(llama.calls[0].init.headers).get('authorization'), `Bearer ${LLAMA_KEY}`);
    assert.ok(llama.calls[0].init.signal, 'ready check must have a timeout signal');
  });
});

// ---------- 로그 ----------

test('gateway: log lines never contain request text', async () => {
  const SECRET = '미공개연구계획서원문_양자암호_SECRET42';
  const OUT_SECRET = '모델응답원문_OUT77';
  const llama = fakeLlama();
  const lines = [];
  const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const k of Object.keys(orig)) console[k] = (...a) => { lines.push(a.map(String).join(' ')); };
  try {
    await withGateway({ llama }, async ({ base }) => {
      llama.setReply(() => llamaResponse({ keywords: [OUT_SECRET] }));
      assert.strictEqual((await postTask(base, task('keywords', SECRET, { requestId: 'abc-123<script>"x"' }))).status, 200);
      llama.setReply(() => llamaResponse(`broken ${OUT_SECRET}`));
      assert.strictEqual((await postTask(base, task('keywords', SECRET))).status, 502);
      assert.strictEqual((await postTask(base, task('evaluation', SECRET.repeat(1000)))).status, 413);
      assert.strictEqual((await postTask(base, task('keywords', SECRET), { headers: auth('bad') })).status, 401);
      assert.strictEqual((await postTask(base, task(SECRET, SECRET))).status, 400);
      llama.setReply(() => { throw new TypeError(`fetch failed ${OUT_SECRET}`); });
      assert.strictEqual((await postTask(base, task('keywords', SECRET))).status, 503);
      await until(() => lines.length >= 6);
    });
  } finally {
    Object.assign(console, orig);
  }
  assert.strictEqual(lines.length, 6, 'one log line per /v1/tasks request');
  for (const line of lines) {
    assert.ok(!line.includes(SECRET), 'request text leaked to log');
    assert.ok(!line.includes(OUT_SECRET), 'model/upstream text leaked to log');
    assert.ok(!line.includes(KEY), 'gateway key leaked to log');
    const obj = JSON.parse(line);
    for (const k of Object.keys(obj)) assert.ok(LOG_KEYS.includes(k), `unexpected key ${k}`);
    assert.strictEqual(obj.provider, 'llama');
  }
  const first = JSON.parse(lines[0]);
  assert.strictEqual(first.requestId, 'abc-123scriptx');
  assert.strictEqual(first.task, 'keywords');
  assert.strictEqual(first.status, 'ok');
  assert.strictEqual(first.model, 'ntis-local-qwen4');
  assert.strictEqual(first.inputTokens, 120);
  assert.strictEqual(JSON.parse(lines[1]).errorCode, 'INVALID_OUTPUT');
  assert.strictEqual(JSON.parse(lines[2]).errorCode, 'INPUT_TOO_LONG');
  assert.strictEqual(JSON.parse(lines[3]).errorCode, 'AUTH');
  assert.strictEqual(JSON.parse(lines[4]).task, undefined, 'unknown task name must not be logged');
  assert.strictEqual(JSON.parse(lines[5]).errorCode, 'UNAVAILABLE');
});

// ---------- 컨텍스트 기반 입력 한도 ----------

const propsRes = (nCtx) => () => new Response(JSON.stringify({ default_generation_settings: { n_ctx: nCtx }, total_slots: 1 }), { status: 200 });
const tokensRes = (n) => new Response(JSON.stringify({ tokens: new Array(n).fill(1) }), { status: 200 });

test('gateway: over-context review → INPUT_TOO_LONG with limitChars, no completion call', async () => {
  const llama = fakeLlama();
  llama.setProps(propsRes(8192));
  llama.setTokenize(() => tokensRes(9000)); // 스텁: 어떤 입력이든 9000토큰
  await withGateway({ llama }, async ({ base }) => {
    const j = await expectError(await postTask(base, task('review', '가'.repeat(6000))), 413, 'INPUT_TOO_LONG');
    assert.strictEqual(typeof j.error.limitChars, 'number');
    assert.ok(j.error.limitChars >= 0 && j.error.limitChars < 6000, String(j.error.limitChars));
    assert.strictEqual(llama.taskCalls().length, 0);
    assert.ok(!JSON.stringify(j).includes('가가가'), 'no user text in error body');
  });
});

test('gateway: limitChars = floor((nCtx - maxOut - 64 - systemTokens) * charsPerToken)', async () => {
  const llama = fakeLlama();
  llama.setProps(propsRes(8192));
  const TEXT = '나'.repeat(4000);
  // 본문 4000자 = 4000토큰(1자/토큰), 시스템 2000토큰 → 전체 6000, 한도 = (8192-2560-64-2000)*1
  llama.setTokenize((b) => tokensRes(b.content === TEXT ? 4000 : 6000));
  await withGateway({ llama }, async ({ base }) => {
    const j = await expectError(await postTask(base, task('review', TEXT)), 413, 'INPUT_TOO_LONG');
    // 6000 + 2560 + 64 > 8192 → 초과
    assert.strictEqual(j.error.limitChars, 3568);
  });
});

test('gateway: within budget passes to llama', async () => {
  const llama = fakeLlama();
  llama.setProps(propsRes(16384));
  llama.setReply(() => llamaResponse(OK_KW));
  await withGateway({ llama }, async ({ base }) => {
    const res = await postTask(base, task('keywords', '양자 암호 연구'));
    assert.strictEqual(res.status, 200);
    assert.strictEqual(llama.taskCalls().length, 1);
    assert.ok(llama.aux.some((c) => c.url.endsWith('/tokenize')));
  });
});

test('gateway: /props failure → falls back to static limits (no 413 from budget)', async () => {
  const llama = fakeLlama(); // 기본 /props 500
  llama.setReply(() => llamaResponse(OK_KW));
  await withGateway({ llama }, async ({ base }) => {
    const res = await postTask(base, task('keywords', '양자 암호 연구'));
    assert.strictEqual(res.status, 200);
    assert.strictEqual(llama.taskCalls().length, 1);
    assert.ok(!llama.aux.some((c) => c.url.endsWith('/tokenize')));
  });
});

test('gateway: /tokenize failure → falls back to static limits', async () => {
  const llama = fakeLlama();
  llama.setProps(propsRes(8192));
  llama.setTokenize(() => new Response('x', { status: 500 }));
  llama.setReply(() => llamaResponse(OK_KW));
  await withGateway({ llama }, async ({ base }) => {
    assert.strictEqual((await postTask(base, task('keywords', '양자'))).status, 200);
  });
});

test('gateway: /props n_ctx cached for 60s, sent with llama bearer', async () => {
  const llama = fakeLlama();
  llama.setProps(propsRes(16384));
  llama.setReply(() => llamaResponse(OK_KW));
  await withGateway({ llama, env: { LLAMA_API_KEY: LLAMA_KEY } }, async ({ base }) => {
    await postTask(base, task('keywords', '양자'));
    await postTask(base, task('keywords', '양자'));
    const props = llama.aux.filter((c) => c.url.endsWith('/props'));
    assert.strictEqual(props.length, 1);
    assert.strictEqual(props[0].url, 'http://127.0.0.1:9931/props');
    assert.strictEqual(new Headers(props[0].init.headers).get('authorization'), `Bearer ${LLAMA_KEY}`);
  });
});

test('gateway: authenticated /health reports nCtx and effectiveMaxChars; unauthenticated stays minimal', async () => {
  const llama = fakeLlama();
  llama.setProps(propsRes(8192));
  llama.setTokenize((b) => tokensRes(Math.min(b.content.length, 1000)));
  await withGateway({ llama }, async ({ base }) => {
    const j = await (await fetch(`${base}/health`, { headers: auth() })).json();
    assert.strictEqual(j.status, 'ok');
    assert.strictEqual(j.nCtx, 8192);
    assert.ok(Number.isInteger(j.maxConcurrent) && j.maxConcurrent >= 1, 'maxConcurrent (Gateway concurrency) for the benchmark level cap');
    for (const name of ['evaluation', 'review', 'review_summary', 'keywords']) {
      assert.ok(j.effectiveMaxChars[name] <= TASKS[name].maxInputChars);
    }
    assert.ok(j.effectiveMaxChars.review < 6500, 'context estimate must lower review limit at 8K');
    assert.deepStrictEqual(await (await fetch(`${base}/health`)).json(), { status: 'ok' });
  });
});

test('gateway: /health without /props → nCtx null, static limits', async () => {
  await withGateway({}, async ({ base }) => {
    const j = await (await fetch(`${base}/health`, { headers: auth() })).json();
    assert.strictEqual(j.nCtx, null);
    assert.deepStrictEqual(j.effectiveMaxChars, { evaluation: 15000, review: 6500, review_summary: 7000, keywords: 3000 });
  });
});

// ---------- 통합 KV 풀 분할 ----------

const poolProps = (nCtx, slots) => () => new Response(JSON.stringify({ default_generation_settings: { n_ctx: nCtx }, total_slots: slots }), { status: 200 });

async function nCtxFor({ props, env }) {
  const llama = fakeLlama();
  llama.setProps(props);
  let v;
  await withGateway({ llama, env }, async ({ base }) => {
    v = (await (await fetch(`${base}/health`, { headers: auth() })).json()).nCtx;
  });
  return v;
}

test('gateway: unified KV, n_ctx 16384, 2 slots, maxConcurrent 2 → 8192 per request', async () => {
  assert.strictEqual(await nCtxFor({ props: poolProps(16384, 2), env: { MAX_CONCURRENT_REQUESTS: '2' } }), 8192);
});

test('gateway: non-unified KV, per-slot n_ctx 16384, total_slots 2 → budget 16384', async () => {
  assert.strictEqual(await nCtxFor({ props: poolProps(16384, 2), env: { LLAMA_KV_UNIFIED: 'false', MAX_CONCURRENT_REQUESTS: '2' } }), 16384);
});

test('gateway config: GATEWAY_TASK_TIMEOUT_MS unset keeps per-task timeouts; valid value overrides', () => {
  assert.strictEqual(loadGatewayConfig({}).taskTimeoutMs, null);
  assert.strictEqual(loadGatewayConfig({ GATEWAY_TASK_TIMEOUT_MS: '240000' }).taskTimeoutMs, 240000);
  assert.strictEqual(loadGatewayConfig({ GATEWAY_TASK_TIMEOUT_MS: 'x' }).taskTimeoutMs, null);
});

test('gateway: LLAMA_KV_UNIFIED=false → no division (16384)', async () => {
  assert.strictEqual(await nCtxFor({ props: poolProps(16384, 2), env: { LLAMA_KV_UNIFIED: 'false' } }), 16384);
});

test('gateway: total_slots 1 → no division; missing total_slots → maxConcurrent', async () => {
  assert.strictEqual(await nCtxFor({ props: poolProps(16384, 1), env: {} }), 16384);
  const noSlots = () => new Response(JSON.stringify({ default_generation_settings: { n_ctx: 16384 } }), { status: 200 });
  assert.strictEqual(await nCtxFor({ props: noSlots, env: { MAX_CONCURRENT_REQUESTS: '2' } }), 8192);
  assert.strictEqual(await nCtxFor({ props: poolProps(65536, 4), env: {} }), 32768);
});

test('gateway: only literal false disables unified', () => {
  assert.strictEqual(loadGatewayConfig({ LLAMA_KV_UNIFIED: 'false' }).kvUnified, false);
  assert.strictEqual(loadGatewayConfig({ LLAMA_KV_UNIFIED: '0' }).kvUnified, true);
  assert.strictEqual(loadGatewayConfig({}).kvUnified, true);
});

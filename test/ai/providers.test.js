const test = require('node:test');
const assert = require('node:assert');
const { createChatProvider } = require('../../lib/ai/providers/chat');
const { createLocalGatewayProvider } = require('../../lib/ai/providers/local-gateway');

const realFetch = global.fetch;
let calls;
test.afterEach(() => { global.fetch = realFetch; });

function mockFetch(handler) {
  calls = [];
  global.fetch = async (url, init) => { calls.push({ url, init }); return handler(url, init); };
}
function jsonRes(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}
// 신호를 존중하는 지연 fetch
function hangingFetch() {
  return (url, init) => new Promise((_, reject) => {
    const keep = setTimeout(() => {}, 5000); // AbortSignal.timeout 타이머는 unref라 이벤트 루프 유지용
    init.signal.addEventListener('abort', () => clearTimeout(keep));
    init.signal.addEventListener('abort', () => reject(init.signal.reason || Object.assign(new Error('aborted'), { name: 'AbortError' })));
  });
}

const OK_CHAT = { choices: [{ message: { content: '{"a":1}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 11, completion_tokens: 7 } };
const baseReq = { task: 'summary', messages: [{ role: 'user', content: 'hi' }], schema: { type: 'object' }, maxTokens: 256, timeoutMs: 5000 };

function chat(extra = {}) {
  return createChatProvider({ id: 'groq', baseUrl: 'https://x.test/v1/', apiKey: 'K', model: 'm1', responseFormat: 'json_schema', ...extra });
}

test('chat json_schema body shape', async () => {
  mockFetch(() => jsonRes(200, OK_CHAT));
  const r = await chat().generate(baseReq);
  assert.strictEqual(calls[0].url, 'https://x.test/v1/chat/completions');
  assert.strictEqual(calls[0].init.headers.Authorization, 'Bearer K');
  const body = JSON.parse(calls[0].init.body);
  assert.deepStrictEqual(body, {
    model: 'm1', messages: baseReq.messages, max_tokens: 256, temperature: 0.3,
    response_format: { type: 'json_schema', json_schema: { name: 'summary', strict: true, schema: { type: 'object' } } },
  });
  assert.deepStrictEqual(r, { output: '{"a":1}', finishReason: 'stop', usage: { inputTokens: 11, outputTokens: 7 }, model: 'm1' });
});

test('chat json_object body and providerBody', async () => {
  mockFetch(() => jsonRes(200, OK_CHAT));
  const p = chat({ responseFormat: 'json_object', providerBody: (req) => ({ order: [req.task] }) });
  await p.generate(baseReq);
  const body = JSON.parse(calls[0].init.body);
  assert.deepStrictEqual(body.response_format, { type: 'json_object' });
  assert.deepStrictEqual(body.provider, { order: ['summary'] });
});

test('chat extraBody (object/function) is merged at top level', async () => {
  mockFetch(() => jsonRes(200, OK_CHAT));
  await chat({ extraBody: { reasoning: { enabled: false } } }).generate(baseReq);
  assert.deepStrictEqual(JSON.parse(calls[0].init.body).reasoning, { enabled: false });
  await chat({ extraBody: (req) => ({ tag: req.task }) }).generate(baseReq);
  assert.strictEqual(JSON.parse(calls[1].init.body).tag, 'summary');
  await chat().generate(baseReq);
  assert.strictEqual('reasoning' in JSON.parse(calls[2].init.body), false);
});

test('chat 429 with Retry-After', async () => {
  mockFetch(() => jsonRes(429, { error: 'secret body' }, { 'Retry-After': '3' }));
  await assert.rejects(chat().generate(baseReq), (e) => {
    assert.strictEqual(e.code, 'RATE_LIMITED');
    assert.strictEqual(e.retryAfterMs, 3000);
    assert.ok(!e.message.includes('secret'));
    return true;
  });
});

test('chat 404 -> MODEL_NOT_FOUND', async () => {
  mockFetch(() => jsonRes(404, {}));
  await assert.rejects(chat().generate(baseReq), { code: 'MODEL_NOT_FOUND' });
});

test('chat external abort -> CANCELLED', async () => {
  mockFetch(hangingFetch());
  const ac = new AbortController();
  const p = chat().generate({ ...baseReq, signal: ac.signal });
  setTimeout(() => ac.abort(), 10);
  await assert.rejects(p, { code: 'CANCELLED' });
});

test('chat pre-aborted signal -> CANCELLED without fetch', async () => {
  mockFetch(() => jsonRes(200, OK_CHAT));
  const ac = new AbortController(); ac.abort();
  await assert.rejects(chat().generate({ ...baseReq, signal: ac.signal }), { code: 'CANCELLED' });
  assert.strictEqual(calls.length, 0);
});

test('chat timeout -> TIMEOUT', async () => {
  mockFetch(hangingFetch());
  await assert.rejects(chat().generate({ ...baseReq, timeoutMs: 30 }), { code: 'TIMEOUT' });
});

test('chat missing content -> INVALID_OUTPUT', async () => {
  mockFetch(() => jsonRes(200, { choices: [{ message: {} }] }));
  await assert.rejects(chat().generate(baseReq), { code: 'INVALID_OUTPUT' });
});

const OK_LOCAL = { result: { title: 't' }, meta: { inputTokens: 5, outputTokens: 9, model: 'qwen' } };
const localReq = { requestId: 'r1', task: 'summary', text: 'hello', timeoutMs: 5000 };

test('local request: headers and exactly 4 body keys', async () => {
  mockFetch(() => jsonRes(200, OK_LOCAL));
  const p = createLocalGatewayProvider({ baseUrl: 'https://gw.test/', apiKey: 'A', cfClientId: 'id', cfClientSecret: 'sec' });
  const r = await p.generate(localReq);
  assert.strictEqual(calls[0].url, 'https://gw.test/v1/tasks');
  const h = calls[0].init.headers;
  assert.strictEqual(h.Authorization, 'Bearer A');
  assert.strictEqual(h['CF-Access-Client-Id'], 'id');
  assert.strictEqual(h['CF-Access-Client-Secret'], 'sec');
  const body = JSON.parse(calls[0].init.body);
  assert.deepStrictEqual(Object.keys(body).sort(), ['input', 'requestId', 'schemaVersion', 'task']);
  assert.deepStrictEqual(body, { requestId: 'r1', task: 'summary', input: { text: 'hello' }, schemaVersion: '1' });
  assert.deepStrictEqual(r, { output: { title: 't' }, finishReason: 'stop', usage: { inputTokens: 5, outputTokens: 9 }, model: 'qwen' });
});

test('local omits CF headers without cf values', async () => {
  mockFetch(() => jsonRes(200, OK_LOCAL));
  await createLocalGatewayProvider({ baseUrl: 'https://gw.test', apiKey: 'A' }).generate(localReq);
  const h = calls[0].init.headers;
  assert.ok(!('CF-Access-Client-Id' in h));
  assert.ok(!('CF-Access-Client-Secret' in h));
});

test('local error body code passthrough', async () => {
  mockFetch(() => jsonRes(429, { error: { code: 'OVERLOADED', message: 'busy' } }));
  const p = createLocalGatewayProvider({ baseUrl: 'https://gw.test', apiKey: 'A' });
  await assert.rejects(p.generate(localReq), { code: 'OVERLOADED' });
});

test('local unknown code falls back to status; non-JSON body ok', async () => {
  const p = createLocalGatewayProvider({ baseUrl: 'https://gw.test', apiKey: 'A' });
  mockFetch(() => jsonRes(429, { error: { code: 'WEIRD' } }));
  await assert.rejects(p.generate(localReq), { code: 'OVERLOADED' });
  mockFetch(() => jsonRes(413, { error: { code: 'WEIRD' } }));
  await assert.rejects(p.generate(localReq), { code: 'INPUT_TOO_LONG' });
  mockFetch(() => new Response('<html>oops</html>', { status: 502 }));
  await assert.rejects(p.generate(localReq), { code: 'UNAVAILABLE' });
});

test('local abort and timeout', async () => {
  const p = createLocalGatewayProvider({ baseUrl: 'https://gw.test', apiKey: 'A' });
  mockFetch(hangingFetch());
  const ac = new AbortController();
  const pr = p.generate({ ...localReq, signal: ac.signal });
  setTimeout(() => ac.abort(), 10);
  await assert.rejects(pr, { code: 'CANCELLED' });
  await assert.rejects(p.generate({ ...localReq, timeoutMs: 30 }), { code: 'TIMEOUT' });
});

test('local checkReady', async () => {
  const p = createLocalGatewayProvider({ baseUrl: 'https://gw.test/', apiKey: 'A', cfClientId: 'id', cfClientSecret: 's' });
  mockFetch(() => new Response('ok', { status: 200 }));
  assert.strictEqual(await p.checkReady(), true);
  assert.strictEqual(calls[0].url, 'https://gw.test/ready');
  assert.strictEqual(calls[0].init.headers['CF-Access-Client-Id'], 'id');
  mockFetch(() => new Response('', { status: 503 }));
  assert.strictEqual(await p.checkReady(), false);
  mockFetch(() => { throw new Error('down'); });
  assert.strictEqual(await p.checkReady(), false);
});

test('local: 413 body limitChars → AIError.limit', async () => {
  const p = createLocalGatewayProvider({ baseUrl: 'https://gw.test', apiKey: 'A' });
  mockFetch(() => jsonRes(413, { error: { code: 'INPUT_TOO_LONG', limitChars: 5123 } }));
  await assert.rejects(p.generate(localReq), (e) => e.code === 'INPUT_TOO_LONG' && e.limit === 5123 && e.provider === 'local');
  mockFetch(() => jsonRes(413, { error: { code: 'INPUT_TOO_LONG' } }));
  await assert.rejects(p.generate(localReq), (e) => e.code === 'INPUT_TOO_LONG' && e.limit === undefined);
  mockFetch(() => jsonRes(413, { error: { code: 'INPUT_TOO_LONG', limitChars: 'x' } }));
  await assert.rejects(p.generate(localReq), (e) => e.limit === undefined);
});

test('chat: 413은 장애가 아니라 입력 초과이고, 안내문을 그대로 보여 줄 수 있다', async () => {
  mockFetch(() => jsonRes(413, { error: { type: 'tokens', code: 'rate_limit_exceeded', message: 'Request too large' } }, { 'retry-after': '7' }));
  await assert.rejects(chat().generate(baseReq), (e) => e.code === 'INPUT_TOO_LONG' && e.status === 413 && e.provider === 'groq' && /내용을 줄여 주세요/.test(e.message));
});

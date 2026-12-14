const { test, afterEach } = require('node:test');
const assert = require('node:assert');
const { createOpenAICompatible } = require('../lib/providers/openai-compatible');
const { LlmUnavailableError, LlmTimeoutError } = require('../lib/llm-errors');

const realFetch = global.fetch;
afterEach(() => { global.fetch = realFetch; delete process.env.TEST_KEY; delete process.env.TEST_MODEL; });

function make() {
  return createOpenAICompatible({ name: 'groq', baseUrl: 'https://x/v1', apiKeyEnv: 'TEST_KEY', modelEnv: 'TEST_MODEL', defaultModel: 'm-default' });
}

test('isConfigured: 키 유무', () => {
  const p = make();
  delete process.env.TEST_KEY;
  assert.strictEqual(p.isConfigured(), false);
  process.env.TEST_KEY = 'k';
  assert.strictEqual(p.isConfigured(), true);
});

test('complete: 정상 content 반환', async () => {
  process.env.TEST_KEY = 'k';
  global.fetch = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: '응답' } }] }) });
  assert.strictEqual(await make().complete({ prompt: 'p' }), '응답');
});

test('complete: json 모드면 response_format 전송, 기본모델 사용', async () => {
  process.env.TEST_KEY = 'k';
  let body;
  global.fetch = async (url, opts) => { body = JSON.parse(opts.body); return { ok: true, json: async () => ({ choices: [{ message: { content: '{}' } }] }) }; };
  await make().complete({ prompt: 'p', json: true });
  assert.deepStrictEqual(body.response_format, { type: 'json_object' });
  assert.strictEqual(body.model, 'm-default');
  assert.strictEqual(body.messages[body.messages.length - 1].role, 'user');
});

test('complete: 비2xx→LlmUnavailableError', async () => {
  process.env.TEST_KEY = 'k';
  global.fetch = async () => ({ ok: false, status: 429, text: async () => 'rate' });
  await assert.rejects(() => make().complete({ prompt: 'p' }), LlmUnavailableError);
});

test('complete: abort→LlmTimeoutError', async () => {
  process.env.TEST_KEY = 'k';
  global.fetch = async () => { const e = new Error('a'); e.name = 'AbortError'; throw e; };
  await assert.rejects(() => make().complete({ prompt: 'p' }), LlmTimeoutError);
});

// ── 로컬 서버(llama.cpp 등) 옵션: 키 불필요 · env 기반 URL · 추가 파라미터 · 스키마 강제 ──
function makeLocal(extra = {}) {
  return createOpenAICompatible({
    name: 'llamacpp', baseUrlEnv: 'TEST_BASE_URL', apiKeyEnv: 'TEST_KEY', requiresKey: false,
    modelEnv: 'TEST_MODEL', defaultModel: 'local-model', ...extra,
  });
}
function captureFetch(store) {
  return async (url, opts) => {
    store.url = url; store.headers = opts.headers; store.body = JSON.parse(opts.body);
    return { ok: true, json: async () => ({ choices: [{ message: { content: '{}' } }] }) };
  };
}

test('local: requiresKey=false면 baseUrlEnv 유무로 isConfigured', () => {
  delete process.env.TEST_BASE_URL;
  delete process.env.TEST_KEY;
  assert.strictEqual(makeLocal().isConfigured(), false);
  process.env.TEST_BASE_URL = 'http://127.0.0.1:9931/v1';
  assert.strictEqual(makeLocal().isConfigured(), true);
  delete process.env.TEST_BASE_URL;
});

test('local: env URL로 요청, 키 없으면 Authorization 헤더 생략', async () => {
  process.env.TEST_BASE_URL = 'http://127.0.0.1:9931/v1/';
  delete process.env.TEST_KEY;
  const s = {};
  global.fetch = captureFetch(s);
  await makeLocal().complete({ prompt: 'p' });
  assert.strictEqual(s.url, 'http://127.0.0.1:9931/v1/chat/completions');
  assert.ok(!('Authorization' in s.headers));
  assert.strictEqual(s.body.model, 'local-model');
  delete process.env.TEST_BASE_URL;
});

test('local: extraBody(함수)가 json 여부를 받아 본문에 병합', async () => {
  process.env.TEST_BASE_URL = 'http://127.0.0.1:9931/v1';
  const s = {};
  global.fetch = captureFetch(s);
  const p = makeLocal({ extraBody: ({ json }) => ({ chat_template_kwargs: { enable_thinking: false }, presence_penalty: json ? 0 : 1.5 }) });
  await p.complete({ prompt: 'p', json: true });
  assert.deepStrictEqual(s.body.chat_template_kwargs, { enable_thinking: false });
  assert.strictEqual(s.body.presence_penalty, 0);
  await p.complete({ prompt: 'p' });
  assert.strictEqual(s.body.presence_penalty, 1.5);
  delete process.env.TEST_BASE_URL;
});

test('local: schemaMode=json_schema면 스키마를 response_format으로 전송', async () => {
  process.env.TEST_BASE_URL = 'http://127.0.0.1:9931/v1';
  const s = {};
  global.fetch = captureFetch(s);
  const schema = { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] };
  await makeLocal({ schemaMode: 'json_schema' }).complete({ prompt: 'p', json: true, jsonSchema: schema });
  assert.deepStrictEqual(s.body.response_format, { type: 'json_schema', json_schema: { name: 'response', schema } });
  delete process.env.TEST_BASE_URL;
});

test('기존 동작 유지: 기본(json_object)은 jsonSchema가 와도 json_object', async () => {
  process.env.TEST_KEY = 'k';
  const s = {};
  global.fetch = captureFetch(s);
  await make().complete({ prompt: 'p', json: true, jsonSchema: { type: 'object' } });
  assert.deepStrictEqual(s.body.response_format, { type: 'json_object' });
  assert.strictEqual(s.headers.Authorization, 'Bearer k');
});

const { test, afterEach } = require('node:test');
const assert = require('node:assert');
const llm = require('../lib/llm');

const realFetch = global.fetch;
afterEach(() => { global.fetch = realFetch; });

test('generate: 정상 텍스트 반환', async () => {
  global.fetch = async () => ({ ok: true, json: async () => ({ response: '결과 텍스트' }) });
  assert.strictEqual(await llm.generate('프롬프트'), '결과 텍스트');
});

test('연결 거부 시 LlmUnavailableError', async () => {
  global.fetch = async () => { throw new TypeError('fetch failed'); };
  await assert.rejects(() => llm.generate('p'), llm.LlmUnavailableError);
});

test('abort 시 LlmTimeoutError', async () => {
  global.fetch = async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e; };
  await assert.rejects(() => llm.generate('p'), llm.LlmTimeoutError);
});

test('HTTP 500 시 LlmUnavailableError', async () => {
  global.fetch = async () => ({ ok: false, status: 500, text: async () => 'internal error' });
  await assert.rejects(() => llm.generate('p'), llm.LlmUnavailableError);
});

test('response 필드 없으면 LlmUnavailableError', async () => {
  global.fetch = async () => ({ ok: true, json: async () => ({ error: 'model not found' }) });
  await assert.rejects(() => llm.generate('p'), llm.LlmUnavailableError);
});

test('generateJSON: 정상 파싱', async () => {
  global.fetch = async () => ({ ok: true, json: async () => ({ response: '{"a":1}' }) });
  assert.deepStrictEqual(await llm.generateJSON('p', { type: 'object' }), { a: 1 });
});

test('generateJSON: 1차 파싱 실패 후 재시도 성공', async () => {
  let n = 0;
  global.fetch = async () => {
    n++;
    return { ok: true, json: async () => ({ response: n === 1 ? '깨진 json' : '{"ok":true}' }) };
  };
  assert.deepStrictEqual(await llm.generateJSON('p', {}), { ok: true });
  assert.strictEqual(n, 2);
});

test('generateJSON: 재시도 후에도 실패하면 LlmParseError', async () => {
  global.fetch = async () => ({ ok: true, json: async () => ({ response: 'not json' }) });
  await assert.rejects(() => llm.generateJSON('p', {}), llm.LlmParseError);
});

test('llm: 활성 제공자 0개 → LlmUnavailableError', async () => {
  const prev = process.env.LLM_PROVIDERS;
  process.env.LLM_PROVIDERS = 'groq'; // 키 없음 → 비활성
  delete process.env.GROQ_API_KEY;
  await assert.rejects(() => llm.generate('p'), llm.LlmUnavailableError);
  process.env.LLM_PROVIDERS = prev;
});

test('llm: 첫 제공자 실패 → 다음 제공자로 폴백', async () => {
  const prev = process.env.LLM_PROVIDERS;
  process.env.LLM_PROVIDERS = 'groq,gemini';
  process.env.GEMINI_ENABLED = 'true';
  process.env.GROQ_API_KEY = 'k1';
  process.env.GEMINI_API_KEY = 'k2';
  let n = 0;
  global.fetch = async (url) => {
    n++;
    if (String(url).includes('groq')) return { ok: false, status: 429, text: async () => 'rate' };
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: '폴백성공' }] } }] }) };
  };
  assert.strictEqual(await llm.generate('p'), '폴백성공');
  assert.ok(n >= 2);
  process.env.LLM_PROVIDERS = prev;
  delete process.env.GROQ_API_KEY; delete process.env.GEMINI_API_KEY; delete process.env.GEMINI_ENABLED;
});

test('llm: llamacpp 제공자 — 로컬 URL로 스키마 강제 JSON 요청, 사고모드 off', async () => {
  const saved = { p: process.env.LLM_PROVIDERS, u: process.env.LLAMACPP_BASE_URL };
  process.env.LLM_PROVIDERS = 'llamacpp';
  process.env.LLAMACPP_BASE_URL = 'http://127.0.0.1:9931/v1';
  let sent;
  global.fetch = async (url, opts) => {
    sent = { url, body: JSON.parse(opts.body), headers: opts.headers };
    return { ok: true, json: async () => ({ choices: [{ message: { content: '{"keywords":["a"]}' } }] }) };
  };
  const schema = { type: 'object', properties: { keywords: { type: 'array', items: { type: 'string' } } }, required: ['keywords'] };
  const out = await llm.generateJSON('p', schema);
  assert.deepStrictEqual(out, { keywords: ['a'] });
  assert.strictEqual(sent.url, 'http://127.0.0.1:9931/v1/chat/completions');
  assert.strictEqual(sent.body.response_format.type, 'json_schema');
  assert.deepStrictEqual(sent.body.response_format.json_schema.schema, schema);
  assert.strictEqual(sent.body.chat_template_kwargs.enable_thinking, false);
  assert.ok(!('Authorization' in sent.headers));
  if (saved.p === undefined) delete process.env.LLM_PROVIDERS; else process.env.LLM_PROVIDERS = saved.p;
  if (saved.u === undefined) delete process.env.LLAMACPP_BASE_URL; else process.env.LLAMACPP_BASE_URL = saved.u;
});

test('llm: LLAMACPP_BASE_URL 없으면 llamacpp는 건너뛰고 다음 제공자 사용', async () => {
  const saved = { p: process.env.LLM_PROVIDERS, u: process.env.LLAMACPP_BASE_URL, g: process.env.GEMINI_API_KEY };
  process.env.LLM_PROVIDERS = 'llamacpp,gemini';
  process.env.GEMINI_ENABLED = 'true';
  delete process.env.LLAMACPP_BASE_URL;
  process.env.GEMINI_API_KEY = 'k';
  const urls = [];
  global.fetch = async (url) => { urls.push(String(url)); return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: '클라우드' }] } }] }) }; };
  assert.strictEqual(await llm.generate('p'), '클라우드');
  assert.ok(urls.every((u) => !u.includes('127.0.0.1')));
  if (saved.p === undefined) delete process.env.LLM_PROVIDERS; else process.env.LLM_PROVIDERS = saved.p;
  if (saved.u !== undefined) process.env.LLAMACPP_BASE_URL = saved.u;
  if (saved.g === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = saved.g;
  delete process.env.GEMINI_ENABLED;
});

test('llm: gemini는 GEMINI_ENABLED=true가 아니면 체인에 있어도 제외 (무료 약관상 기밀 데이터 금지)', async () => {
  const saved = { p: process.env.LLM_PROVIDERS, g: process.env.GEMINI_API_KEY, e: process.env.GEMINI_ENABLED };
  process.env.LLM_PROVIDERS = 'gemini';
  process.env.GEMINI_API_KEY = 'k';
  delete process.env.GEMINI_ENABLED;
  assert.deepStrictEqual(llm.activeProviders().map((p) => p.name), []);
  process.env.GEMINI_ENABLED = 'true';
  assert.deepStrictEqual(llm.activeProviders().map((p) => p.name), ['gemini']);
  if (saved.p === undefined) delete process.env.LLM_PROVIDERS; else process.env.LLM_PROVIDERS = saved.p;
  if (saved.g === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = saved.g;
  if (saved.e === undefined) delete process.env.GEMINI_ENABLED; else process.env.GEMINI_ENABLED = saved.e;
});

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { loadGatewayConfig, startGateway } = require('../../local-gateway/server');
const { callLlama } = require('../../local-gateway/inference');
const { checkLlamaReady } = require('../../local-gateway/health');
const { isAuthorized } = require('../../local-gateway/auth');
const { TASKS } = require('../../lib/ai/tasks');

test('gateway config: defaults per spec 16.2', () => {
  const c = loadGatewayConfig({});
  assert.strictEqual(c.host, '127.0.0.1');
  assert.strictEqual(c.port, 8081);
  assert.strictEqual(c.llamaBaseUrl, 'http://127.0.0.1:9931/v1');
  assert.strictEqual(c.llamaApiKey, '');
  assert.strictEqual(c.modelAlias, 'ntis-local-qwen4');
  assert.strictEqual(c.gatewayApiKey, '');
  assert.strictEqual(c.maxConcurrent, 2);
  assert.strictEqual(c.maxQueue, 4);
  assert.strictEqual(c.maxQueueWaitMs, 10000);
  assert.deepStrictEqual(c.maxInputChars, { evaluation: 15000, review: 6500, review_summary: 7000, keywords: 3000 });
});

test('gateway config: env overrides; invalid numbers fall back', () => {
  const c = loadGatewayConfig({
    HOST: '::1', PORT: '9000', LLAMA_BASE_URL: 'http://127.0.0.1:1234/v1/', LLAMA_MODEL_ALIAS: 'alias',
    MAX_CONCURRENT_REQUESTS: '3', MAX_QUEUE_SIZE: 'abc', MAX_QUEUE_WAIT_MS: '-5',
    MAX_EVALUATION_INPUT_CHARS: '100', MAX_REVIEW_INPUT_CHARS: '1.5', MAX_REVIEW_SUMMARY_INPUT_CHARS: '500', MAX_KEYWORD_INPUT_CHARS: '0',
  });
  assert.strictEqual(c.host, '::1');
  assert.strictEqual(c.port, 9000);
  assert.strictEqual(c.llamaBaseUrl, 'http://127.0.0.1:1234/v1');
  assert.strictEqual(c.modelAlias, 'alias');
  assert.strictEqual(c.maxConcurrent, 3);
  assert.strictEqual(c.maxQueue, 4);
  assert.strictEqual(c.maxQueueWaitMs, 10000);
  assert.deepStrictEqual(c.maxInputChars, { evaluation: 100, review: 6500, review_summary: 500, keywords: 3000 });
});

test('gateway: start refuses HOST=0.0.0.0', () => {
  assert.throws(() => startGateway({ HOST: '0.0.0.0', PORT: '0', GATEWAY_API_KEY: 'k' }), /HOST/);
  assert.throws(() => startGateway({ HOST: '192.168.0.10', PORT: '0', GATEWAY_API_KEY: 'k' }), /HOST/);
  assert.throws(() => startGateway({ HOST: '::', PORT: '0', GATEWAY_API_KEY: 'k' }), /HOST/);
});

test('gateway: start refuses a non-loopback LLAMA_BASE_URL host', () => {
  const base = { HOST: '127.0.0.1', PORT: '0', GATEWAY_API_KEY: 'k' };
  for (const url of ['http://192.168.0.10:9931/v1', 'https://api.example.com/v1', 'http://0.0.0.0:9931/v1', 'http://127.0.0.1.example.com/v1', 'http://[::]:9931/v1']) {
    assert.throws(() => startGateway({ ...base, LLAMA_BASE_URL: url }), /LLAMA_BASE_URL host/, url);
  }
  for (const url of ['http://127.0.0.1:9931/v1', 'http://localhost:9931/v1', 'http://LOCALHOST:9931/v1', 'http://[::1]:9931/v1']) {
    const server = startGateway({ ...base, LLAMA_BASE_URL: url });
    server.close();
  }
});

test('gateway: start refuses empty GATEWAY_API_KEY', () => {
  assert.throws(() => startGateway({ HOST: '127.0.0.1', PORT: '0' }), /GATEWAY_API_KEY/);
  assert.throws(() => startGateway({ HOST: '127.0.0.1', PORT: '0', GATEWAY_API_KEY: '   ' }), /GATEWAY_API_KEY/);
});

test('gateway: start listens on loopback with valid config', async () => {
  const server = startGateway({ HOST: '127.0.0.1', PORT: '0', GATEWAY_API_KEY: 'k' });
  try {
    await new Promise((r) => (server.listening ? r() : server.once('listening', r)));
    assert.strictEqual(server.address().address, '127.0.0.1');
    const res = await fetch(`http://127.0.0.1:${server.address().port}/health`);
    assert.deepStrictEqual(await res.json(), { status: 'ok' });
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});

test('gateway auth: timing-safe bearer compare', () => {
  assert.strictEqual(isAuthorized('Bearer secret', 'secret'), true);
  assert.strictEqual(isAuthorized('bearer secret', 'secret'), true);
  assert.strictEqual(isAuthorized('Bearer secre', 'secret'), false);
  assert.strictEqual(isAuthorized('Bearer secretX', 'secret'), false);
  assert.strictEqual(isAuthorized(undefined, 'secret'), false);
  assert.strictEqual(isAuthorized('Bearer ', ''), false);
  assert.strictEqual(isAuthorized('Bearer x', ''), false);
  assert.strictEqual(isAuthorized(['Bearer secret'], 'secret'), false);
});

function okFetch(calls, content = '{"keywords":["a"]}') {
  return async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({
      choices: [{ message: { content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 3, completion_tokens: 4 },
    }), { status: 200 });
  };
}

test('inference: callLlama posts fixed params with timeout signal', async () => {
  const calls = [];
  const config = loadGatewayConfig({ LLAMA_BASE_URL: 'http://127.0.0.1:9931/v1' });
  const r = await callLlama({ task: 'keywords', text: '양자', config, fetchImpl: okFetch(calls) });
  assert.deepStrictEqual(r, { result: { keywords: ['a'] }, warnings: [], inputTokens: 3, outputTokens: 4, model: 'ntis-local-qwen4' });
  assert.strictEqual(calls[0].url, 'http://127.0.0.1:9931/v1/chat/completions');
  const body = JSON.parse(calls[0].init.body);
  assert.strictEqual(body.max_tokens, TASKS.keywords.maxOutputTokens);
  assert.ok(calls[0].init.signal instanceof AbortSignal);
});

test('inference: caller abort → CANCELLED (not TIMEOUT)', async () => {
  const ac = new AbortController();
  const config = loadGatewayConfig({});
  const fetchImpl = (url, init) => new Promise((_, reject) => {
    init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    setImmediate(() => ac.abort());
  });
  await assert.rejects(callLlama({ task: 'keywords', text: 'x', signal: ac.signal, config, fetchImpl }), { code: 'CANCELLED' });
});

test('health: checkLlamaReady uses origin /health', async () => {
  const calls = [];
  const config = loadGatewayConfig({ LLAMA_BASE_URL: 'http://127.0.0.1:9931/v1' });
  const ok = await checkLlamaReady({ config, fetchImpl: async (url, init) => { calls.push({ url, init }); return new Response('{}', { status: 200 }); } });
  assert.strictEqual(ok, true);
  assert.strictEqual(calls[0].url, 'http://127.0.0.1:9931/health');
  assert.strictEqual(await checkLlamaReady({ config, fetchImpl: async () => new Response('', { status: 503 }) }), false);
  assert.strictEqual(await checkLlamaReady({ config, fetchImpl: async () => { throw new TypeError('fetch failed'); } }), false);
});

test('gateway config: 옛 .env의 큰 입력 한도는 작업 한도를 넘지 못한다', () => {
  const c = loadGatewayConfig({ MAX_REVIEW_INPUT_CHARS: '20000', MAX_EVALUATION_INPUT_CHARS: '9000' });
  assert.strictEqual(c.maxInputChars.review, 6500);
  assert.strictEqual(c.maxInputChars.evaluation, 9000);
});

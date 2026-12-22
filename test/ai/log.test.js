'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { logAIEvent, LOG_KEYS } = require('../../lib/ai/log');
const { createOrchestrator } = require('../../lib/ai/orchestrator');
const { AIError } = require('../../lib/ai/errors');
const { CircuitBreaker } = require('../../lib/ai/circuit-breaker');
const { Limiter } = require('../../lib/ai/concurrency');

const WHITELIST = ['ts', 'requestId', 'task', 'provider', 'model', 'durationMs', 'queueMs', 'inputTokens',
  'outputTokens', 'schemaValid', 'fallback', 'status', 'errorCode', 'privacyMode'];

// console.log 캡처 후 반드시 복원
async function capture(fn) {
  const lines = [];
  const orig = console.log;
  console.log = (...args) => { lines.push(args.map(String).join(' ')); };
  try {
    await fn();
  } finally {
    console.log = orig;
  }
  return lines;
}

const SECRET_TEXT = '미공개연구계획서원문_양자암호_XYZ123';
const SECRET_RESULT = '모델응답원문_ABC789';
const SECRET_KEY = 'gsk_live_SECRETKEY_000';

test('log: only whitelisted keys printed; text/result never appear', async () => {
  assert.deepStrictEqual([...LOG_KEYS].sort(), [...WHITELIST].sort());
  const lines = await capture(() => logAIEvent({
    requestId: 'r1', task: 'evaluation', provider: 'local', model: 'm', durationMs: 12, queueMs: 0,
    inputTokens: 1, outputTokens: 2, schemaValid: true, fallback: false, status: 'ok', privacyMode: 'local_only',
    text: SECRET_TEXT, result: { summary: SECRET_RESULT }, apiKey: SECRET_KEY, messages: [{ content: SECRET_TEXT }],
    prompt: SECRET_TEXT, headers: { Authorization: `Bearer ${SECRET_KEY}` },
  }));
  assert.strictEqual(lines.length, 1);
  const obj = JSON.parse(lines[0]);
  for (const k of Object.keys(obj)) assert.ok(WHITELIST.includes(k), `unexpected key ${k}`);
  assert.strictEqual(typeof obj.ts, 'string');
  assert.strictEqual(obj.provider, 'local');
  assert.strictEqual(obj.durationMs, 12);
  for (const s of [SECRET_TEXT, SECRET_RESULT, SECRET_KEY]) assert.ok(!lines[0].includes(s));

  // 화이트리스트 키라도 객체 값은 기록하지 않음
  const l2 = await capture(() => logAIEvent({ model: { raw: SECRET_RESULT }, errorCode: 'ALL_FAILED' }));
  const o2 = JSON.parse(l2[0]);
  assert.ok(!('model' in o2));
  assert.strictEqual(o2.errorCode, 'ALL_FAILED');
  assert.ok(!l2[0].includes(SECRET_RESULT));
});

test('log: orchestrator prints exactly one metadata line per run (success and failure)', async () => {
  const output = JSON.stringify({ keywords: [SECRET_RESULT] });
  let mode = 'ok';
  const provider = {
    async generate() {
      if (mode === 'fail') throw new AIError('UNAVAILABLE', SECRET_TEXT);
      return { output, finishReason: 'stop', usage: { inputTokens: 3, outputTokens: 4 }, model: 'm1' };
    },
  };
  const orch = createOrchestrator({
    descriptors: [{ id: 'local', provider, enabled: true, disabledReason: null, cost: 'free', privacyVerified: true, capabilities: {} }],
    breaker: new CircuitBreaker(),
    limiter: new Limiter({ maxConcurrent: 1, maxQueue: 0 }),
    config: { aiEnabled: true, totalTimeoutMs: 90000 },
  });
  const okLines = await capture(async () => {
    const r = await orch.run({ task: 'evaluation', text: SECRET_TEXT, requestId: 'req-1' }).catch((e) => e);
    assert.strictEqual(r.code, 'ALL_FAILED'); // evaluation 스키마 불일치 → 실패
    const r2 = await orch.run({ task: 'keywords', text: SECRET_TEXT, requestId: 'req-2' });
    assert.deepStrictEqual(r2.result.keywords, [SECRET_RESULT]);
    mode = 'fail';
    await orch.run({ task: 'review', text: SECRET_TEXT, requestId: 'req-3' }).catch(() => {});
  });
  assert.strictEqual(okLines.length, 3);
  const objs = okLines.map((l) => JSON.parse(l));
  for (const o of objs) for (const k of Object.keys(o)) assert.ok(WHITELIST.includes(k), `unexpected key ${k}`);
  assert.deepStrictEqual(objs.map((o) => o.requestId), ['req-1', 'req-2', 'req-3']);
  assert.deepStrictEqual(objs.map((o) => o.status), ['error', 'ok', 'error']);
  assert.strictEqual(objs[0].errorCode, 'ALL_FAILED');
  assert.strictEqual(objs[0].schemaValid, false);
  assert.strictEqual(objs[1].provider, 'local');
  assert.strictEqual(objs[1].outputTokens, 4);
  assert.strictEqual(objs[1].privacyMode, 'public_keywords');
  for (const l of okLines) {
    assert.ok(!l.includes(SECRET_TEXT), 'input text leaked');
    assert.ok(!l.includes(SECRET_RESULT), 'model output leaked');
  }
});

test('log: 검토 구간과 종합의 원문·요지·제안을 남기지 않는다', async () => {
  const { createApp } = require('../../server');
  const provider = {
    async generate(req) {
      const output = req.task === 'review'
        ? { gist: SECRET_RESULT, strengths: [SECRET_RESULT], weaknesses: [], edits: [{ id: 1, reason: SECRET_RESULT, revised: SECRET_RESULT }] }
        : { strengths: [], weaknesses: [], overallComment: SECRET_RESULT };
      return { output, finishReason: 'stop', usage: { inputTokens: 3, outputTokens: 4 }, model: 'm1' };
    },
  };
  const orchestrator = createOrchestrator({
    descriptors: [{ id: 'local', provider, enabled: true, disabledReason: null, cost: 'free', privacyVerified: true, capabilities: {} }],
    breaker: new CircuitBreaker(), limiter: new Limiter({ maxConcurrent: 1, maxQueue: 0 }), config: { aiEnabled: true, totalTimeoutMs: 90000 },
  });
  const server = await new Promise((r) => { const s = createApp({ orchestrator }).listen(0, '127.0.0.1', () => r(s)); });
  const post = (p, body) => fetch(`http://127.0.0.1:${server.address().port}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const statuses = [];
  const errors = [];
  const origError = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  let lines;
  try {
    lines = await capture(async () => {
      statuses.push((await post('/api/review', { paragraphs: [{ id: 1, text: SECRET_TEXT }], part: 1, parts: 1 })).status);
      statuses.push((await post('/api/review', { paragraphs: [{ id: 0, text: SECRET_TEXT }], part: 1, parts: 1 })).status);
      statuses.push((await post('/api/review/summary', { sections: [{ gist: SECRET_TEXT, strengths: [], weaknesses: [] }] })).status);
    });
  } finally { console.error = origError; server.closeAllConnections(); server.close(); }
  assert.deepStrictEqual(statuses, [200, 400, 200]);
  assert.strictEqual(lines.length, 2);
  for (const l of [...lines, ...errors]) assert.ok(!l.includes(SECRET_TEXT) && !l.includes(SECRET_RESULT), l);
});

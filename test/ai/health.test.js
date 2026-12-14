'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { CircuitBreaker } = require('../../lib/ai/circuit-breaker');
const { checkGroq, checkOpenRouter, checkLocal, startHealthMonitor } = require('../../lib/ai/health');

function jsonRes(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

// url 부분문자열 → 응답(또는 함수) 매핑. 호출 기록을 calls에 남긴다.
function fakeFetch(routes) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    for (const [key, val] of Object.entries(routes)) {
      if (String(url).includes(key)) {
        const v = typeof val === 'function' ? val() : val;
        if (v instanceof Error) throw v;
        return v;
      }
    }
    throw new Error(`unrouted ${url}`);
  };
  impl.calls = calls;
  return impl;
}

const GROQ_OK = { data: [{ id: 'qwen/qwen3.8-27b', active: true }] };
const MODEL = 'nvidia/nemotron-3.5-super-vl:free';
const or = (prompt, completion) => ({ data: [{ id: MODEL, pricing: { prompt, completion } }] });
const ZDR_PAID = { data: [{ model_id: 'nvidia/nemotron-3.5-super-vl', provider_name: 'P', pricing: { prompt: '0.00000015', completion: '0.0000005' } }] };
const ZDR_FREE = { data: [{ model_id: 'nvidia/nemotron-3.5-super-vl', provider_name: 'P', pricing: { prompt: '0', completion: '0' } }] };

test('checkGroq: 존재하고 active면 ok, Bearer 키 전송', async () => {
  const f = fakeFetch({ 'api.groq.com/openai/v1/models': jsonRes(200, GROQ_OK) });
  const r = await checkGroq({ apiKey: 'KEY', model: 'qwen/qwen3.8-27b', fetchImpl: f });
  assert.deepStrictEqual(r, { ok: true });
  assert.strictEqual(f.calls[0].init.headers.Authorization, 'Bearer KEY');
});

test('checkGroq: 목록에 없으면 MODEL_NOT_FOUND, active:false도 동일', async () => {
  const f = fakeFetch({ '/models': jsonRes(200, GROQ_OK) });
  assert.deepStrictEqual(await checkGroq({ apiKey: 'K', model: 'gone/model', fetchImpl: f }), { ok: false, reason: 'MODEL_NOT_FOUND' });
  const g = fakeFetch({ '/models': jsonRes(200, { data: [{ id: 'm', active: false }] }) });
  assert.strictEqual((await checkGroq({ apiKey: 'K', model: 'm', fetchImpl: g })).reason, 'MODEL_NOT_FOUND');
});

test('checkGroq: 네트워크/HTTP 오류는 throw하지 않고 CHECK_FAILED', async () => {
  const a = fakeFetch({ '/models': new Error('ECONNRESET') });
  assert.deepStrictEqual(await checkGroq({ apiKey: 'K', model: 'm', fetchImpl: a }), { ok: false, reason: 'CHECK_FAILED' });
  const b = fakeFetch({ '/models': jsonRes(500, {}) });
  assert.strictEqual((await checkGroq({ apiKey: 'K', model: 'm', fetchImpl: b })).reason, 'CHECK_FAILED');
  const c = fakeFetch({ '/models': new Response('not json', { status: 200 }) });
  assert.strictEqual((await checkGroq({ apiKey: 'K', model: 'm', fetchImpl: c })).reason, 'CHECK_FAILED');
});

test('checkOpenRouter: 무료 + ZDR 무료 없음 → free:true, zdrFree:false', async () => {
  const f = fakeFetch({ '/endpoints/zdr': jsonRes(200, ZDR_PAID), '/api/v1/models': jsonRes(200, or('0', '0')) });
  const r = await checkOpenRouter({ apiKey: 'K', model: MODEL, fetchImpl: f });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.free, true);
  assert.strictEqual(r.zdrFree, false);
  const zdrCall = f.calls.find((c) => c.url.includes('/endpoints/zdr'));
  assert.strictEqual(zdrCall.init.headers.Authorization, 'Bearer K');
});

test('checkOpenRouter: ZDR 무료 엔드포인트 존재 → zdrFree:true (숫자 0도 무료)', async () => {
  const f = fakeFetch({ '/endpoints/zdr': jsonRes(200, ZDR_FREE), '/api/v1/models': jsonRes(200, or(0, 0)) });
  const r = await checkOpenRouter({ apiKey: 'K', model: MODEL, fetchImpl: f });
  assert.deepStrictEqual([r.ok, r.free, r.zdrFree], [true, true, true]);
});

test('checkOpenRouter: 가격 > 0 → PAID_MODEL, 목록에 없음 → MODEL_NOT_FOUND', async () => {
  const paid = fakeFetch({ '/api/v1/models': jsonRes(200, or('0.000001', '0')), '/endpoints/zdr': jsonRes(200, ZDR_PAID) });
  const r = await checkOpenRouter({ apiKey: 'K', model: MODEL, fetchImpl: paid });
  assert.deepStrictEqual([r.ok, r.free, r.reason], [false, false, 'PAID_MODEL']);
  const none = fakeFetch({ '/api/v1/models': jsonRes(200, { data: [] }), '/endpoints/zdr': jsonRes(200, ZDR_PAID) });
  const r2 = await checkOpenRouter({ apiKey: 'K', model: MODEL, fetchImpl: none });
  assert.deepStrictEqual([r2.ok, r2.reason], [false, 'MODEL_NOT_FOUND']);
});

test('checkOpenRouter: 모델 목록 실패 → CHECK_FAILED, ZDR만 실패 → ok이지만 zdrReason CHECK_FAILED', async () => {
  const a = fakeFetch({ '/api/v1/models': new Error('boom'), '/endpoints/zdr': jsonRes(200, ZDR_PAID) });
  assert.strictEqual((await checkOpenRouter({ apiKey: 'K', model: MODEL, fetchImpl: a })).reason, 'CHECK_FAILED');
  const b = fakeFetch({ '/api/v1/models': jsonRes(200, or('0', '0')), '/endpoints/zdr': jsonRes(503, {}) });
  const r = await checkOpenRouter({ apiKey: 'K', model: MODEL, fetchImpl: b });
  assert.deepStrictEqual([r.ok, r.free, r.zdrFree, r.zdrReason], [true, true, false, 'CHECK_FAILED']);
});

test('checkLocal: provider.checkReady 결과 반영, 예외·부재도 안전', async () => {
  assert.deepStrictEqual(await checkLocal({ checkReady: async () => true }), { ok: true });
  assert.deepStrictEqual(await checkLocal({ checkReady: async () => false }), { ok: false, reason: 'NOT_READY' });
  assert.strictEqual((await checkLocal({ checkReady: async () => { throw new Error('x'); } })).ok, false);
  assert.strictEqual((await checkLocal(null)).ok, false);
});

function setup({ routes, privacy = true, groqEnabled = true, orEnabled = true }) {
  const breaker = new CircuitBreaker();
  const descriptors = [
    { id: 'groq', enabled: groqEnabled, privacyVerified: false, provider: { model: 'qwen/qwen3.8-27b' } },
    { id: 'openrouter', enabled: orEnabled, privacyVerified: privacy, provider: { model: MODEL } },
  ];
  const state = { routes };
  const fetchImpl = async (url, init) => fakeFetch(state.routes)(url, init);
  const config = { groq: { apiKey: 'G', model: 'qwen/qwen3.8-27b' }, openrouter: { apiKey: 'O', model: MODEL } };
  const mon = startHealthMonitor({ descriptors, breaker, config, intervalMs: 3600000, fetchImpl });
  return { breaker, descriptors, state, mon };
}
const GOOD = () => ({
  'api.groq.com': jsonRes(200, GROQ_OK),
  '/endpoints/zdr': jsonRes(200, ZDR_FREE),
  'openrouter.ai/api/v1/models': jsonRes(200, or('0', '0')),
});

test('monitor: groq 모델 없음 → DISABLED(MODEL_NOT_FOUND), 다음 주기 회복 → enable', async () => {
  const s = setup({ routes: { ...GOOD(), 'api.groq.com': jsonRes(200, { data: [] }) } });
  await s.mon.firstRun;
  assert.deepStrictEqual([s.breaker.state('groq').state, s.breaker.state('groq').reason], ['DISABLED', 'MODEL_NOT_FOUND']);
  assert.strictEqual(s.breaker.state('openrouter').state, 'CLOSED');
  s.state.routes = GOOD();
  await s.mon.runOnce();
  assert.strictEqual(s.breaker.state('groq').state, 'CLOSED');
  assert.strictEqual(s.mon.lastResults().groq.ok, true);
  s.mon.stop();
});

test('monitor: openrouter 유료화 → PAID_MODEL disable', async () => {
  const s = setup({ routes: { ...GOOD(), 'openrouter.ai/api/v1/models': jsonRes(200, or('0.1', '0.1')) } });
  await s.mon.firstRun;
  assert.deepStrictEqual([s.breaker.state('openrouter').state, s.breaker.state('openrouter').reason], ['DISABLED', 'PAID_MODEL']);
  s.mon.stop();
});

test('monitor: zdrFree:false → privacyVerified 강등(키워드용 유지), 회복 시 원래 값 복원', async () => {
  const s = setup({ routes: { ...GOOD(), '/endpoints/zdr': jsonRes(200, ZDR_PAID) } });
  await s.mon.firstRun;
  const orD = s.descriptors[1];
  assert.strictEqual(orD.privacyVerified, false);
  assert.strictEqual(s.breaker.state('openrouter').state, 'CLOSED');
  s.state.routes = GOOD();
  await s.mon.runOnce();
  assert.strictEqual(orD.privacyVerified, true);
  s.mon.stop();
});

test('monitor: 원래 privacyVerified:false였다면 복원해도 true가 되지 않는다', async () => {
  const s = setup({ privacy: false, routes: { ...GOOD(), '/endpoints/zdr': jsonRes(200, ZDR_PAID) } });
  await s.mon.firstRun;
  s.state.routes = GOOD();
  await s.mon.runOnce();
  assert.strictEqual(s.descriptors[1].privacyVerified, false);
  s.mon.stop();
});

test('monitor: 일시적 네트워크 오류(CHECK_FAILED)는 disable/강등하지 않는다', async () => {
  const s = setup({ routes: { 'api.groq.com': new Error('net'), 'openrouter.ai': new Error('net') } });
  await s.mon.firstRun;
  assert.strictEqual(s.breaker.state('groq').state, 'CLOSED');
  assert.strictEqual(s.breaker.state('openrouter').state, 'CLOSED');
  assert.strictEqual(s.descriptors[1].privacyVerified, true);
  s.mon.stop();
});

test('health: zdr CHECK_FAILED demotes privacyVerified (fail closed)', async () => {
  const s = setup({ routes: { ...GOOD(), '/endpoints/zdr': jsonRes(500, {}) } });
  await s.mon.firstRun;
  assert.strictEqual(s.descriptors[1].privacyVerified, false);
  assert.strictEqual(s.breaker.state('openrouter').state, 'CLOSED'); // 키워드 용도는 유지
  s.state.routes = { ...GOOD(), '/endpoints/zdr': jsonRes(500, {}) };
  await s.mon.runOnce();
  assert.strictEqual(s.descriptors[1].privacyVerified, false); // 불확실하면 계속 강등
  s.state.routes = GOOD(); // 성공 + zdrFree:true 일 때만 복원
  await s.mon.runOnce();
  assert.strictEqual(s.descriptors[1].privacyVerified, true);
  s.mon.stop();
});

test('monitor: enabled:false descriptor는 건드리지 않고, 자신이 끄지 않은 것은 enable하지 않는다', async () => {
  const s = setup({ groqEnabled: false, routes: GOOD() });
  s.breaker.disable('groq', 'MANUAL');
  s.breaker.disable('openrouter', 'MANUAL');
  await s.mon.firstRun;
  assert.strictEqual(s.breaker.state('groq').reason, 'MANUAL');
  assert.strictEqual(s.breaker.state('openrouter').state, 'DISABLED'); // 수동 disable 유지
  assert.strictEqual(s.mon.lastResults().groq, undefined);
  s.mon.stop();
});

test('monitor: stop() 후 타이머 정리, 예외가 새지 않는다', async () => {
  const s = setup({ routes: GOOD() });
  await s.mon.firstRun;
  s.mon.stop();
  s.mon.stop();
});

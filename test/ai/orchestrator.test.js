'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createOrchestrator } = require('../../lib/ai/orchestrator');
const { extractKeywordsHeuristic } = require('../../lib/ai/keywords-fallback');
const { AIError } = require('../../lib/ai/errors');
const { CircuitBreaker } = require('../../lib/ai/circuit-breaker');
const { Limiter } = require('../../lib/ai/concurrency');

const EVAL_OK = JSON.stringify({
  clarity: { score: 7, comment: '명확함' },
  originality: { score: 6, comment: '보통' },
  feasibility: { score: 8, comment: '가능' },
  impact: { score: 7, comment: '큼' },
  totalScore: 7,
  summary: '요약',
  suggestions: ['a', 'b', 'c'],
});
const KW_OK = JSON.stringify({ keywords: ['인공지능', '의료영상'] });
const TEXT = '인공지능 기반 의료영상 분석 연구계획서 본문';

// 가짜 시계
function fakeClock(start = 1_000_000) {
  let t = start;
  const now = () => t;
  now.advance = (ms) => { t += ms; };
  return now;
}

// 가짜 provider: impl(req, n) → 반환값 또는 throw
function fakeProvider(impl) {
  const p = {
    calls: [],
    async generate(req) {
      p.calls.push(req);
      return impl(req, p.calls.length);
    },
  };
  return p;
}
const ok = (output, model = 'm') => () => ({ output, finishReason: 'stop', usage: { inputTokens: 10, outputTokens: 5 }, model });
const fail = (code, opts) => () => { throw new AIError(code, code, opts); };

function desc(id, provider, extra = {}) {
  return {
    id,
    provider,
    enabled: true,
    disabledReason: null,
    cost: 'free',
    privacyVerified: id === 'local',
    capabilities: { evaluation: true, review: true, keywords: true },
    ...extra,
  };
}

function setup({ descriptors, now = fakeClock(), config = {} } = {}) {
  const breaker = new CircuitBreaker({ now });
  const limiter = new Limiter({ maxConcurrent: 8, maxQueue: 16 });
  const logs = [];
  const orch = createOrchestrator({
    descriptors,
    breaker,
    limiter,
    config: { aiEnabled: true, totalTimeoutMs: 65000, ...config },
    log: (f) => logs.push(f),
    now,
  });
  return { orch, breaker, limiter, logs, now };
}

test('orchestrator: local success → provider local, fallback false', async () => {
  const local = fakeProvider(ok(EVAL_OK, 'qwen-local'));
  const { orch, breaker, logs } = setup({ descriptors: [desc('local', local)] });
  const r = await orch.run({ task: 'evaluation', text: TEXT, allowCloud: false, requestId: 'r1' });
  assert.strictEqual(r.meta.provider, 'local');
  assert.strictEqual(r.meta.model, 'qwen-local');
  assert.strictEqual(r.meta.fallback, false);
  assert.strictEqual(r.result.totalScore, 7);
  assert.deepStrictEqual(r.meta.warnings, []);
  assert.strictEqual(typeof r.meta.durationMs, 'number');
  assert.strictEqual(typeof r.meta.queueMs, 'number');
  // 요청 형태
  const req = local.calls[0];
  assert.strictEqual(req.task, 'evaluation');
  assert.strictEqual(req.text, TEXT);
  assert.strictEqual(req.privacyMode, 'local_only');
  assert.strictEqual(req.requestId, 'r1');
  assert.strictEqual(req.maxTokens, 1536);
  assert.strictEqual(req.timeoutMs, 30000 + 10000); // R1: 로컬 = 추론 + Gateway 대기
  assert.ok(Array.isArray(req.messages) && req.messages.length === 2);
  assert.ok(req.schema && req.schema.type === 'object');
  assert.strictEqual(breaker.state('local').state, 'CLOSED');
  assert.strictEqual(logs.length, 1);
  assert.strictEqual(logs[0].status, 'ok');
  assert.strictEqual(logs[0].provider, 'local');
  assert.strictEqual(logs[0].schemaValid, true);
  assert.strictEqual(logs[0].inputTokens, 10);
  assert.strictEqual(logs[0].outputTokens, 5);
  assert.strictEqual(logs[0].privacyMode, 'local_only');
});

test('orchestrator: local fails, allowCloud false → ALL_FAILED and groq never called', async () => {
  const local = fakeProvider(fail('UNAVAILABLE'));
  const groq = fakeProvider(ok(EVAL_OK));
  const { orch, breaker, logs } = setup({
    descriptors: [desc('local', local), desc('groq', groq, { privacyVerified: true })],
  });
  await assert.rejects(
    orch.run({ task: 'evaluation', text: TEXT, allowCloud: false }),
    (e) => e instanceof AIError && e.code === 'ALL_FAILED' && e.cause && e.cause.code === 'UNAVAILABLE',
  );
  assert.strictEqual(local.calls.length, 1);
  assert.strictEqual(groq.calls.length, 0);
  assert.strictEqual(breaker.state('local').failures, 1);
  assert.strictEqual(logs.length, 1);
  assert.strictEqual(logs[0].status, 'error');
  assert.strictEqual(logs[0].errorCode, 'ALL_FAILED');
});

test('orchestrator: local fails, allowCloud true + groq verified → groq, fallback true', async () => {
  const local = fakeProvider(fail('TIMEOUT'));
  const groq = fakeProvider(ok(EVAL_OK, 'qwen/qwen3.8-27b'));
  const { orch } = setup({
    descriptors: [desc('local', local), desc('groq', groq, { privacyVerified: true })],
  });
  const r = await orch.run({ task: 'evaluation', text: TEXT, allowCloud: true });
  assert.strictEqual(r.meta.provider, 'groq');
  assert.strictEqual(r.meta.fallback, true);
  assert.strictEqual(groq.calls[0].privacyMode, 'cloud_allowed');
  assert.strictEqual(groq.calls[0].timeoutMs, 25000);
});

test('orchestrator: allowCloud true but groq not verified → groq never called', async () => {
  const local = fakeProvider(fail('TIMEOUT'));
  const groq = fakeProvider(ok(EVAL_OK));
  const { orch } = setup({ descriptors: [desc('local', local), desc('groq', groq, { privacyVerified: false })] });
  await assert.rejects(orch.run({ task: 'review', text: TEXT, allowCloud: true }), { code: 'ALL_FAILED' });
  assert.strictEqual(groq.calls.length, 0);
});

test('orchestrator: policy re-check before each call (privacyVerified revoked mid-run → not called)', async () => {
  const descriptors = [];
  const local = fakeProvider(() => {
    descriptors[1].privacyVerified = false; // 로컬 호출 중 검증 철회
    throw new AIError('UNAVAILABLE');
  });
  const groq = fakeProvider(ok(EVAL_OK));
  descriptors.push(desc('local', local), desc('groq', groq, { privacyVerified: true }));
  const { orch } = setup({ descriptors });
  await assert.rejects(orch.run({ task: 'evaluation', text: TEXT, allowCloud: true }), { code: 'ALL_FAILED' });
  assert.strictEqual(groq.calls.length, 0);
});

test('orchestrator: groq 429 then openrouter', async () => {
  const now = fakeClock();
  const groq = fakeProvider(fail('RATE_LIMITED', { status: 429, retryAfterMs: 30000 }));
  const openrouter = fakeProvider(ok(KW_OK, 'nvidia/x:free'));
  const { orch, breaker } = setup({ now, descriptors: [desc('groq', groq), desc('openrouter', openrouter)] });
  const r = await orch.run({ task: 'keywords', text: TEXT });
  assert.strictEqual(r.meta.provider, 'openrouter');
  assert.strictEqual(r.meta.fallback, true);
  assert.deepStrictEqual(r.result, { keywords: ['인공지능', '의료영상'] });
  assert.strictEqual(openrouter.calls[0].privacyMode, 'public_keywords');
  assert.strictEqual(openrouter.calls[0].timeoutMs, 10000);
  const s = breaker.state('groq');
  assert.strictEqual(s.state, 'OPEN');
  assert.strictEqual(s.openUntil, now() + 30000);
  // 쿨다운 중 groq는 건너뜀
  const r2 = await orch.run({ task: 'keywords', text: TEXT });
  assert.strictEqual(r2.meta.provider, 'openrouter');
  assert.strictEqual(groq.calls.length, 1);
});

test('orchestrator: 429 without Retry-After → cooldown 60000ms', async () => {
  const now = fakeClock();
  const groq = fakeProvider(fail('RATE_LIMITED', { status: 429 }));
  const openrouter = fakeProvider(ok(KW_OK));
  const { orch, breaker } = setup({ now, descriptors: [desc('groq', groq), desc('openrouter', openrouter)] });
  await orch.run({ task: 'keywords', text: TEXT });
  assert.strictEqual(breaker.state('groq').openUntil, now() + 60000);
});

test('orchestrator: groq 404 → breaker DISABLED for groq', async () => {
  const groq = fakeProvider(fail('MODEL_NOT_FOUND', { status: 404 }));
  const openrouter = fakeProvider(ok(KW_OK));
  const { orch, breaker } = setup({ descriptors: [desc('groq', groq), desc('openrouter', openrouter)] });
  const r = await orch.run({ task: 'keywords', text: TEXT });
  assert.strictEqual(r.meta.provider, 'openrouter');
  const s = breaker.state('groq');
  assert.strictEqual(s.state, 'DISABLED');
  assert.strictEqual(s.reason, 'MODEL_NOT_FOUND');
  const st = orch.status();
  assert.strictEqual(st.providers.groq.breaker.state, 'DISABLED');
  assert.strictEqual(st.providers.groq.enabled, true);
  assert.deepStrictEqual(st.limiter, { active: 0, queued: 0 });
});

test('orchestrator: invalid JSON from provider → next provider; never returned', async () => {
  const local = fakeProvider(ok('여기 결과입니다 {"keywords": ["x"]'));
  const groq = fakeProvider(ok(KW_OK));
  const { orch, breaker, logs } = setup({ descriptors: [desc('local', local), desc('groq', groq)] });
  const r = await orch.run({ task: 'keywords', text: TEXT });
  assert.strictEqual(r.meta.provider, 'groq');
  assert.deepStrictEqual(r.result, { keywords: ['인공지능', '의료영상'] });
  assert.strictEqual(breaker.state('local').failures, 1);
  assert.strictEqual(logs.length, 1);
});

test('orchestrator: truncated output (finishReason length) → next provider', async () => {
  const local = fakeProvider(() => ({ output: KW_OK, finishReason: 'length', usage: {}, model: 'm' }));
  const groq = fakeProvider(ok(KW_OK));
  const { orch } = setup({ descriptors: [desc('local', local), desc('groq', groq)] });
  const r = await orch.run({ task: 'keywords', text: TEXT });
  assert.strictEqual(r.meta.provider, 'groq');
});

test('orchestrator: aborted signal stops fallback', async () => {
  const ac = new AbortController();
  const local = fakeProvider(() => {
    ac.abort();
    throw new AIError('CANCELLED', 'aborted', { provider: 'local' });
  });
  const groq = fakeProvider(ok(EVAL_OK));
  const { orch, breaker, logs } = setup({
    descriptors: [desc('local', local), desc('groq', groq, { privacyVerified: true })],
  });
  await assert.rejects(orch.run({ task: 'evaluation', text: TEXT, allowCloud: true, signal: ac.signal }), { code: 'CANCELLED' });
  assert.strictEqual(local.calls.length, 1);
  assert.strictEqual(local.calls[0].signal, ac.signal);
  assert.strictEqual(groq.calls.length, 0);
  assert.strictEqual(breaker.state('local').failures, 0); // 취소는 차단기에 보고하지 않음
  assert.strictEqual(logs.length, 1);
  assert.strictEqual(logs[0].errorCode, 'CANCELLED');
});

test('orchestrator: abort reported as TIMEOUT by provider still → CANCELLED, no fallback', async () => {
  const ac = new AbortController();
  const local = fakeProvider(() => { ac.abort(); throw new AIError('TIMEOUT'); });
  const groq = fakeProvider(ok(KW_OK));
  const { orch, breaker } = setup({ descriptors: [desc('local', local), desc('groq', groq)] });
  await assert.rejects(orch.run({ task: 'keywords', text: TEXT, signal: ac.signal }), { code: 'CANCELLED' });
  assert.strictEqual(groq.calls.length, 0);
  assert.strictEqual(breaker.state('local').failures, 0);
});

test('orchestrator: already-aborted signal → CANCELLED, zero provider calls', async () => {
  const ac = new AbortController();
  ac.abort();
  const local = fakeProvider(ok(KW_OK));
  const { orch } = setup({ descriptors: [desc('local', local)] });
  await assert.rejects(orch.run({ task: 'keywords', text: TEXT, signal: ac.signal }), { code: 'CANCELLED' });
  assert.strictEqual(local.calls.length, 0);
});

test('orchestrator: over-limit input → INPUT_TOO_LONG, zero provider calls', async () => {
  const local = fakeProvider(ok(EVAL_OK));
  const { orch, logs } = setup({ descriptors: [desc('local', local)] });
  await assert.rejects(
    orch.run({ task: 'evaluation', text: '가'.repeat(15001) }),
    (e) => e.code === 'INPUT_TOO_LONG' && e.limit === 15000 && /최대 15,000자/.test(e.message) && /15,001자/.test(e.message),
  );
  // 경계값은 허용 (서로게이트 쌍은 1자로 셈)
  await orch.run({ task: 'evaluation', text: '😀'.repeat(15000) });
  assert.strictEqual(local.calls.length, 1);
  assert.strictEqual(logs.length, 2);
  assert.strictEqual(logs[0].errorCode, 'INPUT_TOO_LONG');
});

test('orchestrator: invalid input/task → INPUT_INVALID, zero provider calls', async () => {
  const local = fakeProvider(ok(EVAL_OK));
  const { orch } = setup({ descriptors: [desc('local', local)] });
  for (const args of [
    { task: 'summary', text: TEXT },
    { task: 'evaluation', text: '   \n ' },
    { task: 'evaluation', text: '' },
    { task: 'evaluation', text: 123 },
    { task: 'evaluation' },
  ]) {
    await assert.rejects(orch.run(args), { code: 'INPUT_INVALID' });
  }
  assert.strictEqual(local.calls.length, 0);
});

test('orchestrator: aiEnabled false → AI_DISABLED (wins over invalid input)', async () => {
  const local = fakeProvider(ok(KW_OK));
  const { orch } = setup({ descriptors: [desc('local', local)], config: { aiEnabled: false } });
  await assert.rejects(orch.run({ task: 'keywords', text: TEXT }), { code: 'AI_DISABLED' });
  for (const args of [
    { task: 'summary', text: TEXT },
    { task: 'evaluation', text: '' },
    { task: 'evaluation', text: '가'.repeat(15001) },
  ]) {
    await assert.rejects(orch.run(args), { code: 'AI_DISABLED' });
  }
  assert.strictEqual(local.calls.length, 0);
});

test('orchestrator: deadline shrinks second provider timeout', async () => {
  const now = fakeClock();
  const local = fakeProvider(() => { now.advance(50000); throw new AIError('UNAVAILABLE'); });
  const groq = fakeProvider(ok(EVAL_OK));
  const { orch } = setup({ now, descriptors: [desc('local', local), desc('groq', groq, { privacyVerified: true })] });
  const r = await orch.run({ task: 'evaluation', text: TEXT, allowCloud: true });
  assert.strictEqual(r.meta.provider, 'groq');
  assert.ok(groq.calls[0].timeoutMs <= 15000, `timeoutMs=${groq.calls[0].timeoutMs}`);
  assert.strictEqual(r.meta.durationMs, 50000);
});

test('orchestrator: remaining < 2000ms → no further providers', async () => {
  const now = fakeClock();
  const local = fakeProvider(() => { now.advance(63500); throw new AIError('UNAVAILABLE'); });
  const groq = fakeProvider(ok(EVAL_OK));
  const { orch, breaker } = setup({ now, descriptors: [desc('local', local), desc('groq', groq, { privacyVerified: true })] });
  await assert.rejects(orch.run({ task: 'evaluation', text: TEXT, allowCloud: true }), { code: 'ALL_FAILED' });
  assert.strictEqual(groq.calls.length, 0);
  assert.strictEqual(breaker.state('groq').state, 'CLOSED'); // HALF_OPEN 시험 등을 소모하지 않음
});

test('orchestrator: breaker-skipped primary still reports fallback true', async () => {
  const local = fakeProvider(ok(KW_OK));
  const groq = fakeProvider(ok(KW_OK));
  const { orch, breaker } = setup({ descriptors: [desc('local', local), desc('groq', groq)] });
  breaker.cooldown('local', 60000);
  const r = await orch.run({ task: 'keywords', text: TEXT });
  assert.strictEqual(local.calls.length, 0);
  assert.strictEqual(r.meta.provider, 'groq');
  assert.strictEqual(r.meta.fallback, true);
  // 주 Provider가 성공하면 fallback false
  breaker.enable('local');
  const r2 = await orch.run({ task: 'keywords', text: TEXT });
  assert.strictEqual(r2.meta.provider, 'local');
  assert.strictEqual(r2.meta.fallback, false);
});

test('orchestrator: non-fallback provider error is rethrown (no further providers)', async () => {
  const local = fakeProvider(fail('INPUT_TOO_LONG', { limit: 3000 }));
  const groq = fakeProvider(ok(KW_OK));
  const { orch } = setup({ descriptors: [desc('local', local), desc('groq', groq)] });
  await assert.rejects(orch.run({ task: 'keywords', text: TEXT }), { code: 'INPUT_TOO_LONG' });
  assert.strictEqual(groq.calls.length, 0);
});

test('orchestrator: non-AIError from provider counts as PROVIDER_ERROR', async () => {
  const local = fakeProvider(() => { throw new TypeError('boom'); });
  const { orch, breaker } = setup({ descriptors: [desc('local', local)] });
  await assert.rejects(
    orch.run({ task: 'evaluation', text: TEXT }),
    (e) => e.code === 'ALL_FAILED' && e.cause.code === 'PROVIDER_ERROR',
  );
  assert.strictEqual(breaker.state('local').failures, 1);
});

test('orchestrator: no eligible provider → ALL_FAILED', async () => {
  const local = fakeProvider(ok(EVAL_OK));
  const { orch } = setup({ descriptors: [desc('local', local, { enabled: false, disabledReason: 'DISABLED' })] });
  await assert.rejects(orch.run({ task: 'evaluation', text: TEXT }), { code: 'ALL_FAILED' });
  assert.strictEqual(local.calls.length, 0);
  assert.deepStrictEqual(orch.status().providers.local, {
    enabled: false,
    disabledReason: 'DISABLED',
    breaker: { state: 'CLOSED', failures: 0, openUntil: null, reason: null },
  });
});

test('orchestrator: keywords all fail → heuristic keywords', async () => {
  const local = fakeProvider(fail('UNAVAILABLE'));
  const groq = fakeProvider(fail('RATE_LIMITED'));
  const { orch, logs } = setup({ descriptors: [desc('local', local), desc('groq', groq)] });
  const text = '딥러닝을 이용한 의료영상 분석 연구. 의료영상의 병변 탐지와 딥러닝 모델 경량화.';
  const r = await orch.run({ task: 'keywords', text });
  assert.strictEqual(r.meta.provider, 'heuristic');
  assert.strictEqual(r.meta.model, null);
  assert.strictEqual(r.meta.fallback, true);
  assert.ok(Array.isArray(r.result.keywords) && r.result.keywords.length > 0);
  assert.deepStrictEqual(r.result.keywords.slice(0, 2), ['의료영상', '딥러닝']);
  assert.strictEqual(logs.length, 1);
  assert.strictEqual(logs[0].provider, 'heuristic');
});

test('orchestrator: keywords with no eligible provider → heuristic; heuristic empty → ALL_FAILED', async () => {
  const { orch } = setup({ descriptors: [] });
  const r = await orch.run({ task: 'keywords', text: '자율주행 라이다 센서' });
  assert.strictEqual(r.meta.provider, 'heuristic');
  await assert.rejects(orch.run({ task: 'keywords', text: '연구 개발 본 및' }), { code: 'ALL_FAILED' });
});

test('keywords heuristic: strips particles, drops stopwords, ranks by frequency then length', () => {
  const kw = extractKeywordsHeuristic('인공지능을 위한 기술 개발. 인공지능의 의료영상 분석과 의료영상에서 병변 탐지, 연구 및 평가');
  assert.deepStrictEqual(kw, ['인공지능', '의료영상', '분석', '병변', '탐지']);
  for (const k of ['연구', '개발', '기술', '위한', '및']) assert.ok(!kw.includes(k));
  assert.deepStrictEqual(extractKeywordsHeuristic(''), []);
  assert.ok(extractKeywordsHeuristic('가 나 다').length === 0); // 1글자 제외
  const many = extractKeywordsHeuristic('알파 베타 감마 델타 엡실론 제타 에타');
  assert.strictEqual(many.length, 5);
  assert.strictEqual(new Set(many).size, 5);
  assert.ok(!extractKeywordsHeuristic('a'.repeat(21) + ' 센서').includes('a'.repeat(21)));
});

// I3: 동의 없는 요청이 로컬 실패로 끝났고, 동의하면 쓸 수 있는 검증 클라우드가 있으면 표시(클라우드는 호출하지 않음).
test('orchestrator: local_only 실패 + 검증 클라우드 enabled → ALL_FAILED.cloudConsentAvailable, 클라우드 미호출', async () => {
  const local = fakeProvider(fail('UNAVAILABLE'));
  const groq = fakeProvider(ok(EVAL_OK));
  const { orch } = setup({ descriptors: [desc('local', local), desc('groq', groq, { privacyVerified: true })] });
  await assert.rejects(
    orch.run({ task: 'evaluation', text: TEXT, allowCloud: false }),
    (e) => e.code === 'ALL_FAILED' && e.cloudConsentAvailable === true,
  );
  assert.strictEqual(groq.calls.length, 0);
});

test('orchestrator: 로컬 비활성(후보 없음) + 검증 클라우드 → cloudConsentAvailable', async () => {
  const groq = fakeProvider(ok(EVAL_OK));
  const { orch } = setup({
    descriptors: [desc('local', null, { enabled: false, disabledReason: 'DISABLED' }), desc('groq', groq, { privacyVerified: true })],
  });
  await assert.rejects(orch.run({ task: 'review', text: TEXT }), (e) => e.code === 'ALL_FAILED' && e.cloudConsentAvailable === true);
  assert.strictEqual(groq.calls.length, 0);
});

test('orchestrator: 검증 클라우드 없음 또는 이미 동의한 요청 → cloudConsentAvailable 없음', async () => {
  const unverified = setup({ descriptors: [desc('local', fakeProvider(fail('UNAVAILABLE'))), desc('groq', fakeProvider(ok(EVAL_OK)))] });
  await assert.rejects(unverified.orch.run({ task: 'evaluation', text: TEXT }), (e) => e.code === 'ALL_FAILED' && e.cloudConsentAvailable === undefined);
  const disabled = setup({
    descriptors: [desc('local', fakeProvider(fail('UNAVAILABLE'))), desc('groq', null, { enabled: false, disabledReason: 'DISABLED', privacyVerified: true })],
  });
  await assert.rejects(disabled.orch.run({ task: 'evaluation', text: TEXT }), (e) => e.code === 'ALL_FAILED' && e.cloudConsentAvailable === undefined);
  const consented = setup({
    descriptors: [desc('local', fakeProvider(fail('UNAVAILABLE'))), desc('groq', fakeProvider(fail('UNAVAILABLE')), { privacyVerified: true })],
  });
  await assert.rejects(consented.orch.run({ task: 'evaluation', text: TEXT, allowCloud: true }), (e) => e.code === 'ALL_FAILED' && e.cloudConsentAvailable === undefined);
});

// ---------- 한도 대기 안내와 검토 형식 오류 ----------
const pair = (localImpl, groqImpl) => {
  const local = fakeProvider(localImpl);
  const groq = fakeProvider(groqImpl);
  return { local, groq, ...setup({ descriptors: [desc('local', local), desc('groq', groq, { privacyVerified: true })] }) };
};

test('orchestrator: 한도 대기 중인 후보가 있으면 ALL_FAILED에 가장 이른 대기 시간을 싣는다', async () => {
  const { orch, groq, now } = pair(fail('UNAVAILABLE'), fail('RATE_LIMITED', { retryAfterMs: 20000 }));
  const run = () => orch.run({ task: 'review', text: TEXT, allowCloud: true });
  await assert.rejects(run(), (e) => e.code === 'ALL_FAILED' && e.retryAfterMs === 20000);
  now.advance(5000);
  await assert.rejects(run(), (e) => e.code === 'ALL_FAILED' && e.retryAfterMs === 15000);
  assert.strictEqual(groq.calls.length, 1, '대기 중에는 호출하지 않는다');
});

test('orchestrator: 한도 문제가 아니면 대기 시간이 없다', async () => {
  const { orch } = pair(fail('UNAVAILABLE'), fail('UNAVAILABLE'));
  await assert.rejects(orch.run({ task: 'review', text: TEXT, allowCloud: true }), (e) => e.code === 'ALL_FAILED' && e.retryAfterMs === undefined);
});

test('orchestrator: 동의하지 않은 요청에는 외부 AI의 대기 시간을 싣지 않는다', async () => {
  const { orch, breaker, groq } = pair(fail('UNAVAILABLE'), ok(EVAL_OK));
  breaker.cooldown('groq', 20000);
  await assert.rejects(orch.run({ task: 'review', text: TEXT }), (e) => e.retryAfterMs === undefined && e.cloudConsentAvailable === true);
  assert.strictEqual(groq.calls.length, 0);
});

test('orchestrator: 검토 작업의 형식 오류는 차단기를 열지 않고, 평가와 시간 초과는 연다', async () => {
  const stateAfter3 = async (task, impl) => {
    const { orch, breaker } = setup({ descriptors: [desc('local', fakeProvider(impl))] });
    for (let i = 0; i < 3; i++) await assert.rejects(orch.run({ task, text: TEXT }));
    return breaker.state('local').state;
  };
  assert.strictEqual(await stateAfter3('review', ok('형식 아님')), 'CLOSED');
  assert.strictEqual(await stateAfter3('review_summary', fail('INVALID_OUTPUT')), 'CLOSED');
  assert.strictEqual(await stateAfter3('evaluation', ok('형식 아님')), 'OPEN');
  assert.strictEqual(await stateAfter3('review', fail('TIMEOUT')), 'OPEN');
});

test('orchestrator: 시험 요청이 취소되거나 형식 오류로 끝나면 다음 요청이 바로 시험할 수 있다', async () => {
  const ctl = new AbortController();
  const local = fakeProvider((req, n) => {
    if (n === 1) { ctl.abort(); throw new AIError('CANCELLED', 'c'); }
    return ok(n === 2 ? '형식 아님' : JSON.stringify({ gist: 'g', strengths: [], weaknesses: [], edits: [] }))();
  });
  const { orch, breaker, now } = setup({ descriptors: [desc('local', local)] });
  breaker.cooldown('local', 1000);
  now.advance(1000);
  await assert.rejects(orch.run({ task: 'review', text: TEXT, signal: ctl.signal }), { code: 'CANCELLED' });
  await assert.rejects(orch.run({ task: 'review', text: TEXT }), { code: 'ALL_FAILED' });
  const r = await orch.run({ task: 'review', text: TEXT });
  assert.strictEqual(r.meta.provider, 'local');
  assert.strictEqual(breaker.state('local').state, 'CLOSED');
});

// Provider별 입력 한도 (Groq 무료 한도는 로컬보다 짧은 글만 받는다)
const LONG = '😀'.repeat(101); // 101자, UTF-16 길이 202
const short = { maxInputChars: { evaluation: 100 }, privacyVerified: true };

test('orchestrator: 외부 AI의 한도를 넘는 글은 보내지 않고 그 한도를 알린다', async () => {
  const groq = fakeProvider(ok(EVAL_OK));
  const { orch, breaker, logs } = setup({ descriptors: [desc('groq', groq, short)] });
  await assert.rejects(
    orch.run({ task: 'evaluation', text: LONG, allowCloud: true }),
    (e) => e.code === 'INPUT_TOO_LONG' && e.limit === 100 && e.provider === 'groq',
  );
  assert.strictEqual(groq.calls.length, 0);
  assert.strictEqual(breaker.state('groq').failures, 0);
  assert.strictEqual(logs[0].provider, 'groq');
  assert.strictEqual(logs[0].errorCode, 'INPUT_TOO_LONG');
  // 경계값은 보낸다(코드포인트 기준)
  await orch.run({ task: 'evaluation', text: '😀'.repeat(100), allowCloud: true });
  assert.strictEqual(groq.calls.length, 1);
});

test('orchestrator: 외부 AI 한도는 로컬이 처리하는 글을 막지 않는다', async () => {
  const local = fakeProvider(ok(EVAL_OK));
  const { orch } = setup({ descriptors: [desc('local', local), desc('groq', fakeProvider(ok(EVAL_OK)), short)] });
  const r = await orch.run({ task: 'evaluation', text: LONG, allowCloud: true });
  assert.strictEqual(r.meta.provider, 'local');
});

test('orchestrator: 로컬이 실패하고 외부 AI에는 너무 긴 글이면 외부 AI 한도를 알린다', async () => {
  const groq = fakeProvider(ok(EVAL_OK));
  const { orch } = setup({ descriptors: [desc('local', fakeProvider(fail('UNAVAILABLE'))), desc('groq', groq, short)] });
  await assert.rejects(orch.run({ task: 'evaluation', text: LONG, allowCloud: true }), (e) => e.code === 'INPUT_TOO_LONG' && e.limit === 100);
  assert.strictEqual(groq.calls.length, 0);
});

test('orchestrator: 동의를 물을 때 글이 외부 AI 한도를 넘으면 한도를 함께 알린다', async () => {
  const { orch } = setup({ descriptors: [desc('local', fakeProvider(fail('UNAVAILABLE'))), desc('groq', fakeProvider(ok(EVAL_OK)), short)] });
  await assert.rejects(orch.run({ task: 'evaluation', text: LONG }), (e) => e.cloudConsentAvailable === true && e.cloudLimit === 100);
  await assert.rejects(orch.run({ task: 'evaluation', text: TEXT }), (e) => e.cloudConsentAvailable === true && e.cloudLimit === undefined);
});

test('orchestrator: 시험 요청이 입력 초과로 거절되어도 다음 사람의 요청을 막지 않는다', async () => {
  const groq = fakeProvider((req, n) => (n === 1 ? fail('INPUT_TOO_LONG')() : ok(EVAL_OK)()));
  const { orch, breaker, now } = setup({ descriptors: [desc('groq', groq, { privacyVerified: true })] });
  breaker.cooldown('groq', 1000);
  now.advance(1001);
  await assert.rejects(orch.run({ task: 'evaluation', text: TEXT, allowCloud: true }), { code: 'INPUT_TOO_LONG' });
  const r = await orch.run({ task: 'evaluation', text: TEXT, allowCloud: true });
  assert.strictEqual(r.meta.provider, 'groq');
});

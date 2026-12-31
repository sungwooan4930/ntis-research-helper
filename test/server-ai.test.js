'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { createApp } = require('../server');
const { createOrchestrator } = require('../lib/ai/orchestrator');
const { CircuitBreaker } = require('../lib/ai/circuit-breaker');
const { Limiter } = require('../lib/ai/concurrency');
const { AIError } = require('../lib/ai/errors');
const ReviewRun = require('../public/review-run');

const OK_REVIEW = { gist: 'g', strengths: ['s'], weaknesses: [], edits: [{ id: 1, reason: 'r', revised: '고친 글' }] };
const REVIEW = { paragraphs: [{ id: 1, text: '원래 글' }], part: 1, parts: 1 };
const SUMMARY = { sections: [{ gist: 'g', strengths: ['s'], weaknesses: [] }] };
const OK_EVAL = { clarity: { score: 7, comment: 'c' }, summary: 's' };

function fakeOrchestrator(impl) {
  const calls = [];
  return {
    calls,
    async run(args) {
      calls.push(args);
      return impl(args);
    },
    status() { return { providers: {}, limiter: { active: 0, queued: 0 } }; },
  };
}

async function start(opts) {
  const app = createApp(opts);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

async function withServer(opts, fn) {
  const s = await start(opts);
  try { await fn(s.base); } finally { await s.close(); }
}

const post = (base, path, body) => fetch(base + path, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

const okOrch = () => fakeOrchestrator(async ({ task }) => ({ result: task === 'review' ? OK_REVIEW : OK_EVAL, meta: { provider: 'local', model: 'm' } }));

test('ai route: success keeps old JSON shape + X-AI-Provider', async () => {
  const orch = okOrch();
  await withServer({ orchestrator: orch }, async (base) => {
    const res = await post(base, '/api/evaluate', { content: '연구 내용' });
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(await res.json(), OK_EVAL);
    assert.strictEqual(res.headers.get('x-ai-provider'), 'local');
    assert.match(res.headers.get('x-request-id'), /^[0-9a-f-]{36}$/);
    assert.strictEqual(orch.calls[0].task, 'evaluation');
    assert.strictEqual(orch.calls[0].text, '연구 내용');
    assert.strictEqual(orch.calls[0].allowCloud, false);
  });
});

test('ai route: client X-Request-Id is ignored', async () => {
  const orch = okOrch();
  await withServer({ orchestrator: orch }, async (base) => {
    const res = await fetch(base + '/api/review', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-request-id': 'evil' },
      body: JSON.stringify(REVIEW),
    });
    assert.notStrictEqual(res.headers.get('x-request-id'), 'evil');
    assert.strictEqual(orch.calls[0].task, 'review');
    assert.strictEqual(orch.calls[0].requestId, res.headers.get('x-request-id'));
  });
});

test('ai route: search-assist returns { keywords } with keywords task', async () => {
  const orch = fakeOrchestrator(async () => ({ result: { keywords: ['a', 'b'], extra: 1 }, meta: { provider: 'heuristic' } }));
  await withServer({ orchestrator: orch }, async (base) => {
    const res = await post(base, '/api/search-assist', { description: '설명' });
    assert.deepStrictEqual(await res.json(), { keywords: ['a', 'b'] });
    assert.strictEqual(orch.calls[0].task, 'keywords');
    assert.strictEqual(orch.calls[0].text, '설명');
  });
});

test('ai route: missing field → route-specific 400 without orchestrator call', async () => {
  const orch = okOrch();
  await withServer({ orchestrator: orch }, async (base) => {
    let r = await post(base, '/api/evaluate', {});
    assert.strictEqual(r.status, 400);
    assert.strictEqual((await r.json()).error, '평가할 연구과제 내용을 입력해주세요.');
    r = await post(base, '/api/review', {});
    assert.strictEqual((await r.json()).error, '신청서 내용을 입력해주세요.');
    r = await post(base, '/api/search-assist', {});
    assert.strictEqual((await r.json()).error, '연구 설명을 입력해주세요.');
    assert.strictEqual(orch.calls.length, 0);
  });
});

test('ai route: INPUT_INVALID from orchestrator maps to route 400 message', async () => {
  const orch = fakeOrchestrator(async () => { throw new AIError('INPUT_INVALID', 'x'); });
  await withServer({ orchestrator: orch }, async (base) => {
    const r = await post(base, '/api/evaluate', { content: '   ' });
    assert.strictEqual(r.status, 400);
    assert.strictEqual((await r.json()).error, '평가할 연구과제 내용을 입력해주세요.');
  });
});

test('ai route: no eligible provider → 503 with search notice', async () => {
  const orch = fakeOrchestrator(async () => { throw new AIError('ALL_FAILED', 'none'); });
  await withServer({ orchestrator: orch }, async (base) => {
    const r = await post(base, '/api/evaluate', { content: 'x' });
    assert.strictEqual(r.status, 503);
    assert.strictEqual((await r.json()).error, '현재 AI 분석 서버를 이용할 수 없습니다. NTIS 유사과제 검색은 계속 이용할 수 있습니다.');
  });
});

test('ai route: local off + verified cloud available → distinct 503 quoting the consent checkbox label verbatim', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { CLOUD_CONSENT_LABEL } = require('../server');
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'proposal.html'), 'utf8');
  // 체크박스 두 개(평가·검토) 모두 같은 문구여야 안내가 화면과 일치한다
  assert.strictEqual(html.split(`> ${CLOUD_CONSENT_LABEL}</label>`).length - 1, 2);
  const orch = fakeOrchestrator(async () => {
    const e = new AIError('ALL_FAILED', 'none');
    e.cloudConsentAvailable = true;
    throw e;
  });
  await withServer({ orchestrator: orch }, async (base) => {
    for (const [route, body0] of [['/api/evaluate', { content: 'x' }], ['/api/review', REVIEW], ['/api/review/summary', SUMMARY]]) {
      const r = await post(base, route, body0);
      assert.strictEqual(r.status, 503);
      const body = await r.json();
      assert.strictEqual(body.code, 'LOCAL_OFF_CLOUD_CONSENT');
      assert.ok(body.error.includes('운영자 AI 서버가 응답하지 않습니다') && !body.error.includes('꺼져 있습니다'), body.error);
      assert.ok(body.error.includes(`'${CLOUD_CONSENT_LABEL}'`), body.error);
      assert.ok(body.error.includes('외부 무료 AI로 처리됩니다'), body.error);
    }
  });
});

test('ai route: error code → status mapping', async () => {
  const table = [
    ['UNAVAILABLE', 503], ['AI_DISABLED', 503], ['OVERLOADED', 429], ['TIMEOUT', 504], ['INVALID_OUTPUT', 502],
  ];
  for (const [code, status] of table) {
    const orch = fakeOrchestrator(async () => { throw new AIError(code, 'm'); });
    await withServer({ orchestrator: orch }, async (base) => {
      const r = await post(base, '/api/review', REVIEW);
      assert.strictEqual(r.status, status, code);
    });
  }
});

test('ai route: over-limit input → 413 before any provider call', async () => {
  let generateCalls = 0;
  const descriptors = [{
    id: 'local', enabled: true, disabledReason: null, privacyVerified: true, cost: 'free',
    capabilities: { evaluation: true, review: true, keywords: true },
    provider: { async generate() { generateCalls++; return { output: {}, model: 'm' }; } },
  }];
  const orchestrator = createOrchestrator({
    descriptors, breaker: new CircuitBreaker(), limiter: new Limiter({ maxConcurrent: 2, maxQueue: 2, maxWaitMs: 1000 }),
    config: { aiEnabled: true, totalTimeoutMs: 90000 },
  });
  await withServer({ orchestrator }, async (base) => {
    const r = await post(base, '/api/evaluate', { content: 'a'.repeat(15001) });
    assert.strictEqual(r.status, 413);
    assert.strictEqual((await r.json()).error, '입력은 최대 15,000자까지 분석할 수 있습니다. (현재 15,001자)');
    assert.strictEqual(generateCalls, 0);
  });
});

test('ai route: allowCloud string "true" is not consent', async () => {
  const orch = okOrch();
  await withServer({ orchestrator: orch }, async (base) => {
    await post(base, '/api/evaluate', { content: 'x', allowCloud: 'true' });
    await post(base, '/api/evaluate', { content: 'x', allowCloud: 1 });
    await post(base, '/api/evaluate', { content: 'x', allowCloud: true });
    assert.deepStrictEqual(orch.calls.map((c) => c.allowCloud), [false, false, true]);
  });
});

test('rate limit: 평가 3회와 검토 10회(구간+종합)를 따로 센다', async () => {
  const orch = okOrch();
  await withServer({ orchestrator: orch }, async (base) => {
    const evals = [];
    for (let i = 0; i < 4; i++) evals.push((await post(base, '/api/evaluate', { content: 'x' })).status);
    assert.deepStrictEqual(evals, [200, 200, 200, 429]);
    const reviews = [];
    for (let i = 0; i < 9; i++) reviews.push((await post(base, '/api/review', REVIEW)).status);
    reviews.push((await post(base, '/api/review/summary', SUMMARY)).status);
    assert.deepStrictEqual(reviews, Array(10).fill(200));
    const over = await post(base, '/api/review', REVIEW);
    assert.strictEqual(over.status, 429);
    assert.ok(Number(over.headers.get('retry-after')) > 0);
  });
});

test('review: 구간 요청 → 정리된 제안', async () => {
  const orch = fakeOrchestrator(async () => ({
    result: { ...OK_REVIEW, edits: [...OK_REVIEW.edits, { id: 77, reason: 'r', revised: '없는 문단' }] }, meta: { provider: 'groq' },
  }));
  await withServer({ orchestrator: orch }, async (base) => {
    const res = await post(base, '/api/review', { ...REVIEW, allowCloud: true });
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(await res.json(), OK_REVIEW);
    assert.strictEqual(orch.calls[0].task, 'review');
    assert.strictEqual(orch.calls[0].allowCloud, true);
    assert.strictEqual(orch.calls[0].text, '[전체 1구간 중 1구간]\n\n[문단 1] 원래 글');
  });
});

test('review: 종합 요청', async () => {
  const result = { strengths: ['a'], weaknesses: [], overallComment: 'c' };
  const orch = fakeOrchestrator(async () => ({ result, meta: { provider: 'local' } }));
  await withServer({ orchestrator: orch }, async (base) => {
    const res = await post(base, '/api/review/summary', SUMMARY);
    assert.deepStrictEqual(await res.json(), result);
    assert.strictEqual(orch.calls[0].task, 'review_summary');
    assert.strictEqual(orch.calls[0].allowCloud, false);
  });
});

test('review: 잘못된 요청은 AI를 부르지 않는다', async () => {
  const orch = okOrch();
  await withServer({ orchestrator: orch }, async (base) => {
    let r = await post(base, '/api/review', { content: '옛 화면' });
    assert.strictEqual(r.status, 400);
    assert.strictEqual((await r.json()).error, '페이지를 새로고침한 뒤 다시 시도해 주세요.');
    r = await post(base, '/api/review', { ...REVIEW, paragraphs: Array.from({ length: 9 }, (_, i) => ({ id: i + 1, text: '가'.repeat(600) })) });
    assert.strictEqual(r.status, 413);
    r = await post(base, '/api/review/summary', { sections: [] });
    assert.strictEqual(r.status, 400);
    assert.strictEqual(orch.calls.length, 0);
  });
});

function realOrchestrator(localImpl, cloudImpl) {
  const cloudCalls = [];
  const d = (id, generate) => ({ id, enabled: true, disabledReason: null, privacyVerified: true, cost: 'free', capabilities: {}, provider: { generate } });
  const orchestrator = createOrchestrator({
    descriptors: [d('local', localImpl), d('groq', async (req) => { cloudCalls.push(req); return cloudImpl(req); })],
    breaker: new CircuitBreaker(), limiter: new Limiter({ maxConcurrent: 2, maxQueue: 2, maxWaitMs: 1000 }),
    config: { aiEnabled: true, totalTimeoutMs: 90000 }, log: () => {},
  });
  return { orchestrator, cloudCalls };
}
const down = async () => { throw new AIError('UNAVAILABLE', 'x'); };

test('review: 동의가 없으면 구간도 종합도 외부 AI로 가지 않는다', async () => {
  const { orchestrator, cloudCalls } = realOrchestrator(down, async () => ({ output: OK_REVIEW }));
  await withServer({ orchestrator }, async (base) => {
    for (const [route, b] of [['/api/review', REVIEW], ['/api/review/summary', SUMMARY]]) {
      for (const allowCloud of [undefined, false, 'true', 1]) {
        const r = await post(base, route, { ...b, allowCloud });
        assert.strictEqual(r.status, 503);
        assert.strictEqual((await r.json()).code, 'LOCAL_OFF_CLOUD_CONSENT');
      }
    }
    assert.strictEqual(cloudCalls.length, 0);
    assert.strictEqual((await post(base, '/api/review', { ...REVIEW, allowCloud: true })).status, 200);
    assert.strictEqual(cloudCalls.length, 1);
  });
});

test('ai route: 외부 AI 한도 초과 → 429 AI_RATE_LIMITED + Retry-After(올림)', async () => {
  const { orchestrator } = realOrchestrator(down, async () => { throw new AIError('RATE_LIMITED', 'x', { retryAfterMs: 19200 }); });
  await withServer({ orchestrator }, async (base) => {
    const r = await post(base, '/api/review', { ...REVIEW, allowCloud: true });
    assert.strictEqual(r.status, 429);
    assert.strictEqual(r.headers.get('retry-after'), '20');
    const j = await r.json();
    assert.strictEqual(j.code, 'AI_RATE_LIMITED');
    assert.match(j.error, /잠시 후 다시 시도/);
  });
});

// 실제 오케스트레이터 → 서버 → 화면 진행기
async function reviewThrough(localImpl, cloudImpl, allowCloud) {
  const { orchestrator, cloudCalls } = realOrchestrator(localImpl, cloudImpl);
  const statuses = [];
  const sleeps = [];
  const run = ReviewRun.create('원래 글이다. 연구를 한다.');
  await withServer({ orchestrator }, (base) => ReviewRun.advance(run, {
    isCancelled: () => false, onChange() {}, sleep: async (sec) => { sleeps.push(sec); },
    async post(route, b) {
      const r = await post(base, route, { ...b, allowCloud });
      statuses.push(r.status);
      return { ok: r.ok, status: r.status, data: await r.json(), retryAfterSec: Number(r.headers.get('retry-after')) || undefined };
    },
  }));
  return { run, statuses, sleeps, cloudCalls };
}
const failOnce = (code) => {
  let n = 0;
  return async ({ task }) => {
    if (++n === 1) { if (code === 'INVALID_OUTPUT') return { output: '형식이 틀린 답' }; throw new AIError(code, 'x'); }
    return { output: task === 'review' ? { ...OK_REVIEW, edits: [] } : { strengths: ['s'], weaknesses: ['w'], overallComment: 'c' } };
  };
};

test('review: 형식 오류와 시간 초과는 실제 서버를 거쳐도 한 번 다시 보낸다', async () => {
  for (const [code, status] of [['INVALID_OUTPUT', 502], ['TIMEOUT', 504]]) {
    const { run, statuses } = await reviewThrough(down, failOnce(code), true);
    assert.deepStrictEqual([statuses, run.summaryStatus], [[status, 200, 200], 'done'], code);
  }
});

test('review: 로컬이 형식을 틀리면 외부 AI 동의를 묻지 않고 다시 보낸다', async () => {
  const { run, statuses, cloudCalls } = await reviewThrough(failOnce('INVALID_OUTPUT'), down, false);
  assert.deepStrictEqual([statuses, run.stop, run.summaryStatus, cloudCalls.length], [[502, 200, 200], null, 'done', 0]);
});

test('review: AI가 바쁘면 기다렸다 다시 보낸다', async () => {
  const { run, statuses, sleeps } = await reviewThrough(down, failOnce('OVERLOADED'), true);
  assert.deepStrictEqual([statuses, sleeps, run.summaryStatus], [[429, 200, 200], [20], 'done']);
});

test('ai route: 동의 안내가 한도 안내보다 먼저다', async () => {
  const orch = fakeOrchestrator(async () => { throw Object.assign(new AIError('ALL_FAILED', 'x', { retryAfterMs: 5000 }), { cloudConsentAvailable: true }); });
  await withServer({ orchestrator: orch }, async (base) => {
    const r = await post(base, '/api/review', REVIEW);
    assert.strictEqual(r.status, 503);
    assert.strictEqual((await r.json()).code, 'LOCAL_OFF_CLOUD_CONSENT');
  });
});

test('admin status: 404 without ADMIN_TOKEN, 401 wrong token, 200 right token', async () => {
  const orch = okOrch();
  await withServer({ orchestrator: orch, adminToken: '' }, async (base) => {
    assert.strictEqual((await fetch(base + '/api/admin/ai-status')).status, 404);
  });
  await withServer({ orchestrator: orch, adminToken: 'secret-token' }, async (base) => {
    assert.strictEqual((await fetch(base + '/api/admin/ai-status')).status, 401);
    let r = await fetch(base + '/api/admin/ai-status', { headers: { authorization: 'Bearer nope' } });
    assert.strictEqual(r.status, 401);
    r = await fetch(base + '/api/admin/ai-status', { headers: { authorization: 'Bearer secret-token' } });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(await r.json(), orch.status());
  });
});

test('500 body never contains internal message', async () => {
  const orch = fakeOrchestrator(async () => { throw new Error('secret internal detail sk-123'); });
  await withServer({ orchestrator: orch }, async (base) => {
    const r = await post(base, '/api/evaluate', { content: 'x' });
    assert.strictEqual(r.status, 500);
    const text = await r.text();
    assert.ok(!text.includes('secret'));
    assert.strictEqual(JSON.parse(text).error, 'AI 처리 중 오류가 발생했습니다.');
  });
});

test('client disconnect aborts orchestrator signal', async () => {
  let signal;
  let started;
  const startedP = new Promise((r) => { started = r; });
  const orch = fakeOrchestrator(({ signal: s }) => new Promise((_, reject) => {
    signal = s;
    started();
    s.addEventListener('abort', () => reject(new AIError('CANCELLED', 'c')));
  }));
  await withServer({ orchestrator: orch }, async (base) => {
    const ac = new AbortController();
    const req = fetch(base + '/api/review', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(REVIEW), signal: ac.signal,
    }).catch(() => {});
    await startedP;
    ac.abort();
    await req;
    await new Promise((r) => setTimeout(r, 100));
    assert.strictEqual(signal.aborted, true);
  });
});

test('request that completes normally does not abort its signal', async () => {
  const orch = okOrch();
  await withServer({ orchestrator: orch }, async (base) => {
    await post(base, '/api/evaluate', { content: 'x' });
    await new Promise((r) => setTimeout(r, 50));
    assert.strictEqual(orch.calls[0].signal.aborted, false);
  });
});

test('server: 413 message uses limit when present', async () => {
  const orch = fakeOrchestrator(async () => { throw new AIError('INPUT_TOO_LONG', 'HTTP 413', { limit: 5123, provider: 'local' }); });
  await withServer({ orchestrator: orch }, async (base) => {
    const r = await post(base, '/api/review', REVIEW);
    assert.strictEqual(r.status, 413);
    assert.strictEqual((await r.json()).error, '현재 AI 서버 기준 최대 약 5,123자까지 분석할 수 있습니다.');
  });
});

test('server: 413 without limit keeps existing message', async () => {
  const orch = fakeOrchestrator(async () => { throw new AIError('INPUT_TOO_LONG', '기존 문구', { provider: 'local' }); });
  await withServer({ orchestrator: orch }, async (base) => {
    const r = await post(base, '/api/review', REVIEW);
    assert.strictEqual((await r.json()).error, '기존 문구');
  });
});

test('server: 외부 AI에도 너무 긴 글이면 동의 안내에 줄여야 할 길이를 덧붙인다', async () => {
  const orch = fakeOrchestrator(async () => { throw Object.assign(new AIError('ALL_FAILED', 'x'), { cloudConsentAvailable: true, cloudLimit: 10000 }); });
  await withServer({ orchestrator: orch }, async (base) => {
    const r = await post(base, '/api/evaluate', { content: 'x' });
    assert.strictEqual(r.status, 503);
    const b = await r.json();
    assert.strictEqual(b.code, 'LOCAL_OFF_CLOUD_CONSENT');
    assert.match(b.error, /외부 무료 AI는 최대 약 10,000자까지/);
  });
});

'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { CircuitBreaker } = require('../../lib/ai/circuit-breaker');

function make(opts = {}) {
  const clock = { t: 1000 };
  const cb = new CircuitBreaker({ now: () => clock.t, ...opts });
  return { cb, clock };
}

test('unknown id starts CLOSED', () => {
  const { cb } = make();
  assert.strictEqual(cb.canRequest('a'), true);
  assert.strictEqual(cb.state('a').state, 'CLOSED');
  assert.strictEqual(cb.state('a').failures, 0);
});

test('opens on 3rd failure', () => {
  const { cb } = make();
  cb.recordFailure('a');
  cb.recordFailure('a');
  assert.strictEqual(cb.canRequest('a'), true);
  cb.recordFailure('a');
  assert.strictEqual(cb.state('a').state, 'OPEN');
  assert.strictEqual(cb.canRequest('a'), false);
});

test('59,999ms false; 60,000ms first call true then false (HALF_OPEN)', () => {
  const { cb, clock } = make();
  for (let i = 0; i < 3; i++) cb.recordFailure('a');
  clock.t += 59999;
  assert.strictEqual(cb.canRequest('a'), false);
  clock.t += 1;
  assert.strictEqual(cb.state('a').state, 'HALF_OPEN');
  assert.strictEqual(cb.canRequest('a'), true);
  assert.strictEqual(cb.canRequest('a'), false);
});

test('probe success -> CLOSED', () => {
  const { cb, clock } = make();
  for (let i = 0; i < 3; i++) cb.recordFailure('a');
  clock.t += 60000;
  assert.strictEqual(cb.canRequest('a'), true);
  cb.recordSuccess('a');
  assert.strictEqual(cb.state('a').state, 'CLOSED');
  assert.strictEqual(cb.state('a').failures, 0);
  assert.strictEqual(cb.canRequest('a'), true);
});

test('probe failure -> OPEN restarts full openMs', () => {
  const { cb, clock } = make();
  for (let i = 0; i < 3; i++) cb.recordFailure('a');
  clock.t += 60000;
  assert.strictEqual(cb.canRequest('a'), true);
  cb.recordFailure('a');
  assert.strictEqual(cb.state('a').state, 'OPEN');
  clock.t += 59999;
  assert.strictEqual(cb.canRequest('a'), false);
  clock.t += 1;
  assert.strictEqual(cb.canRequest('a'), true);
});

test('cooldown blocks for ms then HALF_OPEN', () => {
  const { cb, clock } = make();
  cb.cooldown('g', 7000);
  assert.strictEqual(cb.state('g').state, 'OPEN');
  clock.t += 6999;
  assert.strictEqual(cb.canRequest('g'), false);
  clock.t += 1;
  assert.strictEqual(cb.state('g').state, 'HALF_OPEN');
  assert.strictEqual(cb.canRequest('g'), true);
  assert.strictEqual(cb.canRequest('g'), false);
  assert.strictEqual(cb.state('g').failures, 0);
});

test('disable persists over time; enable resets to CLOSED', () => {
  const { cb, clock } = make();
  cb.disable('a', 'down');
  clock.t += 10 * 60000;
  assert.strictEqual(cb.canRequest('a'), false);
  const s = cb.state('a');
  assert.strictEqual(s.state, 'DISABLED');
  assert.strictEqual(s.reason, 'down');
  cb.recordSuccess('a');
  assert.strictEqual(cb.state('a').state, 'DISABLED');
  cb.enable('a');
  assert.strictEqual(cb.state('a').state, 'CLOSED');
  assert.strictEqual(cb.state('a').failures, 0);
  assert.strictEqual(cb.canRequest('a'), true);
});

test('recordSuccess resets failures', () => {
  const { cb } = make();
  cb.recordFailure('a');
  cb.recordFailure('a');
  cb.recordSuccess('a');
  assert.strictEqual(cb.state('a').failures, 0);
  cb.recordFailure('a');
  cb.recordFailure('a');
  assert.strictEqual(cb.state('a').state, 'CLOSED');
});

test('custom options and snapshot', () => {
  const { cb } = make({ failureThreshold: 1, openMs: 10 });
  cb.recordFailure('a');
  cb.canRequest('b');
  cb.disable('c', 'x');
  const snap = cb.snapshot();
  assert.strictEqual(snap.a.state, 'OPEN');
  assert.strictEqual(snap.a.openUntil, 1010);
  assert.strictEqual(snap.c.state, 'DISABLED');
  assert.strictEqual(snap.c.reason, 'x');
});

test('abandoned HALF_OPEN probe expires after openMs', () => {
  const { cb, clock } = make();
  for (let i = 0; i < 3; i++) cb.recordFailure('a');
  clock.t += 60000;
  assert.strictEqual(cb.canRequest('a'), true);
  assert.strictEqual(cb.canRequest('a'), false);
  clock.t += 59999;
  assert.strictEqual(cb.canRequest('a'), false);
  clock.t += 1;
  assert.strictEqual(cb.canRequest('a'), true);
  assert.strictEqual(cb.canRequest('a'), false);
});

test('rateLimitWaitMs: 한도 때문에 열린 동안만 남은 시간을 알려 준다', () => {
  const { cb, clock } = make();
  assert.strictEqual(cb.rateLimitWaitMs('a'), null);
  cb.cooldown('a', 20000);
  assert.strictEqual(cb.rateLimitWaitMs('a'), 20000);
  clock.t += 5000;
  assert.strictEqual(cb.rateLimitWaitMs('a'), 15000);
  clock.t += 15000;
  assert.strictEqual(cb.rateLimitWaitMs('a'), 1000); // 풀렸지만 아직 아무도 시험하지 않음
  assert.strictEqual(cb.canRequest('a'), true);
  assert.strictEqual(cb.rateLimitWaitMs('a'), 5000); // 다른 요청이 시험 중
  cb.recordSuccess('a');
  assert.strictEqual(cb.rateLimitWaitMs('a'), null);
});

test('rateLimitWaitMs: 반복 실패로 열리면 null', () => {
  const { cb, clock } = make();
  for (let i = 0; i < 3; i++) cb.recordFailure('a');
  assert.strictEqual(cb.rateLimitWaitMs('a'), null);
  cb.enable('a');
  cb.cooldown('a', 1000);
  clock.t += 1000;
  cb.canRequest('a');
  cb.recordFailure('a');
  assert.strictEqual(cb.rateLimitWaitMs('a'), null);
});

test('releaseProbe: 결과를 세지 않고 시험 자리만 돌려준다', () => {
  const { cb, clock } = make();
  for (let i = 0; i < 3; i++) cb.recordFailure('a');
  clock.t += 60000;
  assert.strictEqual(cb.canRequest('a'), true);
  assert.strictEqual(cb.canRequest('a'), false);
  cb.releaseProbe('a');
  assert.strictEqual(cb.state('a').state, 'HALF_OPEN');
  assert.strictEqual(cb.rateLimitWaitMs('a'), null);
  assert.strictEqual(cb.canRequest('a'), true);
  cb.releaseProbe('b');
  assert.strictEqual(cb.state('b').state, 'CLOSED');
});

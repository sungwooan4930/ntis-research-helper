'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { Limiter } = require('../../lib/ai/concurrency');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('동시 2/대기 1: 2개 즉시, 3번째는 대기 후 실행(queueMs>0), 4번째 즉시 OVERLOADED', async () => {
  const lim = new Limiter({ maxConcurrent: 2, maxQueue: 1, maxWaitMs: 1000 });
  const d1 = deferred();
  const d2 = deferred();
  const started = [];
  const p1 = lim.run(() => { started.push(1); return d1.promise; });
  const p2 = lim.run(() => { started.push(2); return d2.promise; });
  const p3 = lim.run(() => { started.push(3); return 'c'; });
  assert.deepStrictEqual(started, [1, 2]);
  assert.deepStrictEqual(lim.stats(), { active: 2, queued: 1 });

  await assert.rejects(lim.run(() => 'x'), (e) => e.code === 'OVERLOADED');

  await sleep(20);
  d1.resolve('a');
  const r1 = await p1;
  assert.strictEqual(r1.value, 'a');
  assert.strictEqual(r1.queueMs, 0);
  const r3 = await p3;
  assert.strictEqual(r3.value, 'c');
  assert.ok(r3.queueMs > 0);
  assert.deepStrictEqual(started, [1, 2, 3]);
  d2.resolve('b');
  await p2;
  assert.deepStrictEqual(lim.stats(), { active: 0, queued: 0 });
});

test('FIFO 순서', async () => {
  const lim = new Limiter({ maxConcurrent: 1, maxQueue: 3, maxWaitMs: 1000 });
  const d = deferred();
  const order = [];
  const ps = [
    lim.run(() => d.promise),
    lim.run(() => { order.push('b'); }),
    lim.run(() => { order.push('c'); }),
    lim.run(() => { order.push('d'); }),
  ];
  d.resolve();
  await Promise.all(ps);
  assert.deepStrictEqual(order, ['b', 'c', 'd']);
});

test('대기 maxWaitMs 초과 → OVERLOADED, 대기열에서 제거', async () => {
  const lim = new Limiter({ maxConcurrent: 1, maxQueue: 1, maxWaitMs: 50 });
  const d = deferred();
  const p1 = lim.run(() => d.promise);
  const t0 = Date.now();
  await assert.rejects(lim.run(() => 'x'), (e) => e.code === 'OVERLOADED');
  assert.ok(Date.now() - t0 >= 40);
  assert.strictEqual(lim.stats().queued, 0);
  d.resolve();
  await p1;
});

test('대기 중 abort → CANCELLED, queued===0', async () => {
  const lim = new Limiter({ maxConcurrent: 1, maxQueue: 2, maxWaitMs: 1000 });
  const d = deferred();
  const p1 = lim.run(() => d.promise);
  const ac = new AbortController();
  let ran = false;
  const p2 = lim.run(() => { ran = true; }, { signal: ac.signal });
  assert.strictEqual(lim.stats().queued, 1);
  ac.abort();
  await assert.rejects(p2, (e) => e.code === 'CANCELLED');
  assert.strictEqual(lim.stats().queued, 0);
  d.resolve();
  await p1;
  assert.strictEqual(ran, false);
});

test('이미 abort된 signal → 즉시 CANCELLED, 슬롯 미점유', async () => {
  const lim = new Limiter({ maxConcurrent: 1, maxQueue: 1, maxWaitMs: 1000 });
  const ac = new AbortController();
  ac.abort();
  let ran = false;
  await assert.rejects(lim.run(() => { ran = true; }, { signal: ac.signal }), (e) => e.code === 'CANCELLED');
  assert.strictEqual(ran, false);
  assert.deepStrictEqual(lim.stats(), { active: 0, queued: 0 });
});

test('fn이 throw/reject해도 슬롯 반환', async () => {
  const lim = new Limiter({ maxConcurrent: 1, maxQueue: 1, maxWaitMs: 1000 });
  await assert.rejects(lim.run(() => { throw new Error('boom'); }), /boom/);
  assert.strictEqual(lim.stats().active, 0);
  await assert.rejects(lim.run(async () => { throw new Error('boom2'); }), /boom2/);
  assert.strictEqual(lim.stats().active, 0);
  const r = await lim.run(() => 1);
  assert.strictEqual(r.value, 1);
});

test('실행 중 abort는 한도기가 관여하지 않음(fn 종료 시 슬롯 반환)', async () => {
  const lim = new Limiter({ maxConcurrent: 1, maxQueue: 1, maxWaitMs: 1000 });
  const ac = new AbortController();
  const d = deferred();
  const p = lim.run(() => d.promise, { signal: ac.signal });
  ac.abort();
  assert.strictEqual(lim.stats().active, 1);
  d.resolve('ok');
  assert.strictEqual((await p).value, 'ok');
  assert.strictEqual(lim.stats().active, 0);
});

// queueMs 고정: 즉시 시작은 정확히 0, 대기 후 시작은 단조 시계로 측정해 최소 1(0으로 떨어지지 않음).
test('queueMs: 즉시 시작 0, 대기 후 시작 >= 1', async () => {
  const lim = new Limiter({ maxConcurrent: 1, maxQueue: 1, maxWaitMs: 1000 });
  const d1 = deferred();
  const p1 = lim.run(() => d1.promise);
  const p2 = lim.run(() => 'b');
  d1.resolve('a'); // 같은 틱에 풀어도 대기했던 항목은 0이 아니다
  const r1 = await p1;
  const r2 = await p2;
  assert.strictEqual(r1.queueMs, 0);
  assert.strictEqual(r2.value, 'b');
  assert.ok(Number.isInteger(r2.queueMs) && r2.queueMs >= 1, `queued queueMs=${r2.queueMs}`);
  const r3 = await lim.run(() => 'c');
  assert.strictEqual(r3.queueMs, 0);
});

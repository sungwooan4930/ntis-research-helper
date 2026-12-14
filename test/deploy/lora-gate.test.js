'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { evaluateLoraGate } = require('../../deploy/lib/lora-gate');

const one = (schemaOk, hanzi, total = 30) => ({ schemaOk, total, hanzi });
// same counts for both tasks unless given per task
const run = (schemaOk, hanzi, total = 30) => ({ evaluation: one(schemaOk, hanzi, total), review: one(schemaOk, hanzi, total) });

test('lora-gate: 29/30 and 0 hanzi and not worse → keep', () => {
  const r = evaluateLoraGate(run(29, 0), run(28, 1));
  assert.strictEqual(r.keep, true);
  assert.deepStrictEqual(r.reasons, []);
});
test('lora-gate: hanzi 1 → drop', () => {
  const r = evaluateLoraGate(run(30, 1), run(30, 5));
  assert.strictEqual(r.keep, false);
  assert.ok(r.reasons.some((x) => /hanzi/.test(x)));
});
test('lora-gate: worse schema than without → drop', () => {
  const r = evaluateLoraGate(run(29, 0), run(30, 0));
  assert.strictEqual(r.keep, false);
  assert.ok(r.reasons.some((x) => /worse than without/.test(x)));
});
test('lora-gate: tie with without → keep (equal is not worse)', () => {
  const r = evaluateLoraGate(run(30, 0), run(30, 0));
  assert.strictEqual(r.keep, true);
  assert.deepStrictEqual(r.reasons, []);
});
test('lora-gate: schemaOk 28/30 → drop', () => {
  const r = evaluateLoraGate(run(28, 0), run(27, 0));
  assert.strictEqual(r.keep, false);
  assert.ok(r.reasons.some((x) => /29\/30/.test(x)));
});
test('lora-gate: threshold scales with total (6/6 keep, 5/6 drop)', () => {
  assert.strictEqual(evaluateLoraGate(run(6, 0, 6), run(5, 0, 6)).keep, true);
  assert.strictEqual(evaluateLoraGate(run(5, 0, 6), run(4, 0, 6)).keep, false);
});
test('lora-gate: eval 28/30 + review 30/30 → drop (no pooling across tasks)', () => {
  const r = evaluateLoraGate({ evaluation: one(28, 0), review: one(30, 0) }, { evaluation: one(27, 0), review: one(30, 0) });
  assert.strictEqual(r.keep, false);
  assert.ok(r.reasons.some((x) => /^evaluation: .*29\/30/.test(x)));
  assert.ok(!r.reasons.some((x) => /^review:/.test(x)));
});
test('lora-gate: hanzi is judged per task (review hanzi 1 → drop even if evaluation is clean)', () => {
  const r = evaluateLoraGate({ evaluation: one(30, 0), review: one(30, 1) }, { evaluation: one(30, 0), review: one(30, 3) });
  assert.strictEqual(r.keep, false);
  assert.ok(r.reasons.some((x) => /^review: hanzi/.test(x)));
});
test('lora-gate: worse than without in one task only → drop', () => {
  const r = evaluateLoraGate({ evaluation: one(29, 0), review: one(30, 0) }, { evaluation: one(30, 0), review: one(29, 0) });
  assert.strictEqual(r.keep, false);
  assert.ok(r.reasons.some((x) => /^evaluation: .*worse than without/.test(x)));
});
test('lora-gate: invalid input throws', () => {
  assert.throws(() => evaluateLoraGate(run(0, 0, 0), run(1, 0, 1)));
  assert.throws(() => evaluateLoraGate(run(1, 0, 1), null));
  assert.throws(() => evaluateLoraGate(run(31, 0, 30), run(1, 0, 30)));
  assert.throws(() => evaluateLoraGate(run(5, 0, 6), run(5, 0, 30)), /same total/);
  assert.throws(() => evaluateLoraGate({ evaluation: one(30, 0) }, run(30, 0)));
});

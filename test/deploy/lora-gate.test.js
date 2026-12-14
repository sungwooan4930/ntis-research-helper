'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { evaluateLoraGate } = require('../../deploy/lib/lora-gate');

const run = (schemaOk, hanzi, total = 30) => ({ schemaOk, total, hanzi });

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
test('lora-gate: threshold scales with total (58/60 keep, 57/60 drop)', () => {
  assert.strictEqual(evaluateLoraGate(run(58, 0, 60), run(50, 0, 60)).keep, true);
  assert.strictEqual(evaluateLoraGate(run(57, 0, 60), run(50, 0, 60)).keep, false);
});
test('lora-gate: invalid input throws', () => {
  assert.throws(() => evaluateLoraGate(run(0, 0, 0), run(1, 0, 1)));
  assert.throws(() => evaluateLoraGate(run(1, 0, 1), null));
  assert.throws(() => evaluateLoraGate(run(31, 0, 30), run(1, 0, 30)));
  assert.throws(() => evaluateLoraGate(run(5, 0, 6), run(5, 0, 30)), /same total/);
});

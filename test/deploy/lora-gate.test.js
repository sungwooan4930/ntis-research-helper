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
test('lora-gate: hanzi 1 vs 1 without (no real improvement) → drop', () => {
  const r = evaluateLoraGate(run(30, 1), run(30, 1));
  assert.strictEqual(r.keep, false);
  assert.ok(r.reasons.some((x) => /hanzi responses 1/.test(x)));
});
test('lora-gate: personal-PC 2026-12-15 counts (review 1 vs 12, eval 0 vs 8) → keep', () => {
  const r = evaluateLoraGate({ evaluation: one(30, 0), review: one(30, 1) }, { evaluation: one(30, 8), review: one(30, 12) });
  assert.strictEqual(r.keep, true);
  assert.deepStrictEqual(r.reasons, []);
});
test('lora-gate: non-zero hanzi must be <= half of without (3 vs 5 → drop, 3 vs 6 → keep)', () => {
  assert.strictEqual(evaluateLoraGate(run(30, 3), run(30, 5)).keep, false);
  assert.strictEqual(evaluateLoraGate(run(30, 3), run(30, 6)).keep, true);
});
test('lora-gate: non-zero hanzi must be <= 10% of total (4/30 → drop even vs 30 without; 3/30 → keep)', () => {
  const r = evaluateLoraGate(run(30, 4), run(30, 30));
  assert.strictEqual(r.keep, false);
  assert.ok(r.reasons.some((x) => /10%/.test(x)));
  assert.strictEqual(evaluateLoraGate(run(30, 3), run(30, 30)).keep, true);
});
test('lora-gate: 10% scales with total (quick 6 cases: 1 hanzi > 0.6 → drop)', () => {
  assert.strictEqual(evaluateLoraGate(run(6, 1, 6), run(6, 6, 6)).keep, false);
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
test('lora-gate: hanzi is judged per task (review hanzi 2 vs 3 → drop even if evaluation is clean)', () => {
  const r = evaluateLoraGate({ evaluation: one(30, 0), review: one(30, 2) }, { evaluation: one(30, 0), review: one(30, 3) });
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

// --- request errors (timeouts etc.) are not a quality signal (2026-12-15 personal-PC rerun) ---
test('lora-gate: personal-PC rerun (eval 29/30 with 1 timeout, hanzi 1 vs 14) → keep', () => {
  const r = evaluateLoraGate(
    { evaluation: { schemaOk: 29, total: 30, hanzi: 1, errors: 1 }, review: { schemaOk: 30, total: 30, hanzi: 0, errors: 0 } },
    { evaluation: { schemaOk: 30, total: 30, hanzi: 14, errors: 0 }, review: { schemaOk: 30, total: 30, hanzi: 15, errors: 0 } },
  );
  assert.strictEqual(r.keep, true);
  assert.deepStrictEqual(r.reasons, []);
});
test('lora-gate: an invalid model output (not a request error) is still worse than without → drop', () => {
  const r = evaluateLoraGate(run(29, 0), run(30, 0));
  assert.strictEqual(r.keep, false);
  assert.ok(r.reasons.some((x) => /invalid outputs 1 is worse than without LoRA 0/.test(x)));
});
test('lora-gate: errors on the without side do not make the LoRA look worse', () => {
  const r = evaluateLoraGate(run(30, 0), { evaluation: { schemaOk: 28, total: 30, hanzi: 9, errors: 2 }, review: { schemaOk: 30, total: 30, hanzi: 9 } });
  assert.strictEqual(r.keep, true);
});
test('lora-gate: more than 10% request errors → throws (inconclusive, never a drop verdict)', () => {
  assert.throws(
    () => evaluateLoraGate({ evaluation: { schemaOk: 26, total: 30, hanzi: 0, errors: 4 }, review: one(30, 0) }, run(30, 5)),
    /4\/30 requests failed/,
  );
  // exactly 10% is still judged
  assert.strictEqual(evaluateLoraGate({ evaluation: { schemaOk: 27, total: 30, hanzi: 0, errors: 3 }, review: one(30, 0) }, run(30, 5)).keep, true);
});
test('lora-gate: errors must be a non-negative integer and fit in total', () => {
  assert.throws(() => evaluateLoraGate({ evaluation: { schemaOk: 30, total: 30, hanzi: 0, errors: -1 }, review: one(30, 0) }, run(30, 0)));
  assert.throws(() => evaluateLoraGate({ evaluation: { schemaOk: 30, total: 30, hanzi: 0, errors: 1 }, review: one(30, 0) }, run(30, 0)), /exceeds total/);
});

'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { validateOutput } = require('../../lib/ai/validator');

const item = { score: 7, comment: '좋음' };
const evalOk = () => ({ clarity: { ...item }, originality: { ...item }, feasibility: { ...item }, impact: { ...item }, totalScore: 7, summary: '요약', suggestions: ['a', 'b', 'c'] });
const bad = (task, raw, opts) => assert.throws(() => validateOutput(task, raw, opts), (e) => e.code === 'INVALID_OUTPUT');

test('validator: valid evaluation passes, extra key stripped', () => {
  const o = evalOk(); o.extra = 1; o.clarity.zzz = 2;
  const r = validateOutput('evaluation', JSON.stringify(o));
  assert.deepStrictEqual(r.warnings, []);
  assert.strictEqual(r.data.extra, undefined);
  assert.strictEqual(r.data.clarity.zzz, undefined);
  assert.strictEqual(r.data.totalScore, 7);
});
test('validator: object input is not mutated', () => {
  const o = evalOk(); o.extra = 1;
  const r = validateOutput('evaluation', o);
  assert.strictEqual(o.extra, 1);
  assert.strictEqual(r.data.extra, undefined);
});
test('validator: score 11 → INVALID_OUTPUT', () => { const o = evalOk(); o.clarity.score = 11; bad('evaluation', o); });
test('validator: score 7.5 → INVALID_OUTPUT', () => { const o = evalOk(); o.clarity.score = 7.5; bad('evaluation', o); });
test('validator: empty comment → INVALID_OUTPUT', () => { const o = evalOk(); o.clarity.comment = ''; bad('evaluation', o); });
test('validator: missing impact → INVALID_OUTPUT', () => { const o = evalOk(); delete o.impact; bad('evaluation', o); });
test('validator: fenced json accepted; prose-wrapped rejected', () => {
  const j = JSON.stringify(evalOk());
  assert.strictEqual(validateOutput('evaluation', '```json\n' + j + '\n```').data.totalScore, 7);
  assert.strictEqual(validateOutput('evaluation', '  ```\n' + j + '\n```  ').data.totalScore, 7);
  bad('evaluation', '결과는 다음과 같습니다 ' + j);
  bad('evaluation', 'not json');
  bad('evaluation', '');
});
test('validator: finishReason length → INVALID_OUTPUT', () => {
  bad('evaluation', JSON.stringify(evalOk()), { finishReason: 'length' });
});
test('validator: error message does not echo model output', () => {
  try { validateOutput('evaluation', 'SECRET_MODEL_TEXT'); assert.fail(); }
  catch (e) { assert.ok(!e.message.includes('SECRET_MODEL_TEXT')); }
});
const rev = (n) => ({ strengths: ['s'], weaknesses: ['w'], overallComment: 'c', revisedContent: '가'.repeat(n) });
test('validator: review revised length warnings', () => {
  const a = validateOutput('review', rev(857));
  assert.ok(a.data && a.warnings.includes('REVISED_LENGTH_OUT_OF_RANGE'));
  assert.deepStrictEqual(validateOutput('review', rev(1200)).warnings, []);
  assert.deepStrictEqual(validateOutput('review', rev(1000)).warnings, []);
  assert.deepStrictEqual(validateOutput('review', rev(1500)).warnings, []);
  assert.deepStrictEqual(validateOutput('review', rev(1501)).warnings, ['REVISED_LENGTH_OUT_OF_RANGE']);
});
test('validator: keywords normalized', () => {
  const r = validateOutput('keywords', { keywords: [' 딥러닝 ', '딥러닝', '', '의료영상\n분석', 'a'.repeat(31), '폐결절', 'x1', 'x2', 'x3'] });
  assert.deepStrictEqual(r.data.keywords, ['딥러닝', '폐결절', 'x1', 'x2', 'x3']);
  bad('keywords', { keywords: ['', ' ', 'a'.repeat(31)] });
  bad('keywords', { keywords: [] });
});

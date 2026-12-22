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
const edit = (id) => ({ id, reason: 'r', revised: '고친 글' });
const rev = (o = {}) => ({ gist: 'g', strengths: ['s'], weaknesses: ['w'], edits: [edit(1)], ...o });
test('validator: review lists longer than the limit are clipped, not rejected', () => {
  const r = validateOutput('review', rev({ strengths: ['1', '2', '3', '4'], weaknesses: ['1', '2', '3', '4'], edits: [1, 2, 3, 4, 5, 6, 7].map(edit) }));
  assert.deepStrictEqual(r.data.strengths, ['1', '2']);
  assert.strictEqual(r.data.weaknesses.length, 3);
  assert.deepStrictEqual(r.data.edits.map((e) => e.id), [1, 2, 3, 4, 5]);
  assert.deepStrictEqual(r.warnings, []);
});
test('validator: review with nothing to fix is valid', () => {
  assert.deepStrictEqual(validateOutput('review', rev({ strengths: [], weaknesses: [], edits: [] })).data.edits, []);
});
test('validator: malformed review → INVALID_OUTPUT', () => {
  bad('review', rev({ edits: [{ ...edit(1), id: '1' }] }));
  bad('review', rev({ edits: [{ id: 1, reason: 'r' }] }));
  bad('review', rev({ gist: undefined }));
  bad('review', rev({ edits: 'x' }));
});
test('validator: review_summary allows empty lists and clips long ones', () => {
  const nine = Array.from({ length: 9 }, (_, i) => `${i}`);
  assert.deepStrictEqual(validateOutput('review_summary', { strengths: [], weaknesses: [], overallComment: 'c' }).data.strengths, []);
  const r = validateOutput('review_summary', { strengths: nine, weaknesses: nine, overallComment: 'c' }).data;
  assert.deepStrictEqual([r.strengths.length, r.weaknesses.length], [5, 7]);
  bad('review_summary', { strengths: [], weaknesses: [] });
});
test('validator: keywords normalized', () => {
  const r = validateOutput('keywords', { keywords: [' 딥러닝 ', '딥러닝', '', '의료영상\n분석', 'a'.repeat(31), '폐결절', 'x1', 'x2', 'x3'] });
  assert.deepStrictEqual(r.data.keywords, ['딥러닝', '폐결절', 'x1', 'x2', 'x3']);
  bad('keywords', { keywords: ['', ' ', 'a'.repeat(31)] });
  bad('keywords', { keywords: [] });
});

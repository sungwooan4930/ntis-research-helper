'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { parseReviewBody, parseSummaryBody, cleanEdits, sampleReviewText, ReviewInputError } = require('../lib/review');
const { TASKS } = require('../lib/ai/tasks');

const P = (id, text = `본문 ${id}`) => ({ id, text });
const body = (o = {}) => ({ paragraphs: [P(11), P(12)], part: 2, parts: 4, ...o });
const fails = (fn, status, re) => assert.throws(fn, (e) => e instanceof ReviewInputError && e.status === status && (!re || re.test(e.message)));

test('review: 문단 번호와 구간 위치를 붙여 모델 입력을 만든다', () => {
  const r = parseReviewBody(body());
  assert.strictEqual(r.text, '[전체 4구간 중 2구간]\n\n[문단 11] 본문 11\n\n[문단 12] 본문 12');
  assert.deepStrictEqual(r.paragraphs, [P(11), P(12)]);
});

test('review: 예전 형식은 새로고침을 안내한다', () => {
  fails(() => parseReviewBody({ content: '옛 화면' }), 400, /^페이지를 새로고침한 뒤 다시 시도해 주세요\.$/);
  fails(() => parseReviewBody({}), 400, /신청서 내용을 입력해주세요/);
  fails(() => parseReviewBody(undefined), 400);
});

test('review: 잘못된 구간 요청은 400', () => {
  const bad = [
    { paragraphs: [] }, { paragraphs: 'x' }, { paragraphs: [null] }, { paragraphs: [P(1), P(1)] }, { paragraphs: [P(0)] },
    { paragraphs: [P('1')] }, { paragraphs: [P(1.5)] }, { paragraphs: [P(1, '')] }, { paragraphs: [P(1, ' \n ')] },
    { paragraphs: [P(1, '가'.repeat(601))] }, { paragraphs: [P(1, 5)] },
    { paragraphs: Array.from({ length: 101 }, (_, i) => P(i + 1, 'a')) },
    { part: 0 }, { part: 5 }, { parts: 11 }, { part: '2' }, { part: undefined }, { parts: undefined },
  ];
  for (const o of bad) fails(() => parseReviewBody(body(o)), 400);
  assert.ok(parseReviewBody(body({ paragraphs: [P(1, '😀'.repeat(600))] })));
});

test('review: 합계 5,000자를 넘으면 413', () => {
  const ten = (last) => [...Array.from({ length: 9 }, (_, i) => P(i + 1, '가'.repeat(500))), P(10, '가'.repeat(last))];
  assert.ok(parseReviewBody(body({ paragraphs: ten(500) })));
  fails(() => parseReviewBody(body({ paragraphs: ten(501) })), 413);
});

test('review: 허용된 가장 큰 요청도 작업 한도 안에 든다', () => {
  const paragraphs = Array.from({ length: 100 }, (_, i) => P(19900 + i, '가'.repeat(50)));
  assert.ok([...parseReviewBody({ paragraphs, part: 10, parts: 10 }).text].length <= TASKS.review.maxInputChars);
  const sections = Array.from({ length: 10 }, () => ({ gist: '가'.repeat(100), strengths: Array(2).fill('나'.repeat(100)), weaknesses: Array(3).fill('다'.repeat(100)) }));
  assert.ok([...parseSummaryBody({ sections }).text].length <= TASKS.review_summary.maxInputChars);
});

test('summary: 요지와 지적만 구간별로 적는다', () => {
  const r = parseSummaryBody({ sections: [{ gist: 'g1', strengths: ['s1'], weaknesses: [] }, { gist: 'g2', strengths: [], weaknesses: ['w1', 'w2'] }] });
  assert.strictEqual(r.text, '[구간 1]\n요지: g1\n강점:\n- s1\n\n[구간 2]\n요지: g2\n보완할 점:\n- w1\n- w2');
});

test('summary: 잘못된 요청은 400, 6,000자 초과는 413', () => {
  const s = (o = {}) => ({ gist: 'g', strengths: [], weaknesses: [], ...o });
  for (const sections of [undefined, [], Array(11).fill(s()), [s({ gist: '' })], [s({ gist: 3 })], [s({ strengths: [1] })], [s({ weaknesses: 'x' })], [s({ strengths: ['a', 'b', 'c'] })], [null]]) {
    fails(() => parseSummaryBody({ sections }), 400);
  }
  assert.ok(parseSummaryBody({ sections: [s({ gist: '가'.repeat(6000) })] }));
  fails(() => parseSummaryBody({ sections: [s({ gist: '가'.repeat(6001) })] }), 413);
});

test('review: 쓸 수 없는 제안만 버린다', () => {
  const e = (id, revised) => ({ id, reason: 'r', revised });
  const result = { gist: 'g', strengths: [], weaknesses: [], edits: [e(99, 'x'), e(11, '고침'), e(11, '두 번째'), e(12, ' 본문\n12 ')] };
  const copy = JSON.parse(JSON.stringify(result));
  assert.deepStrictEqual(cleanEdits(result, [P(11), P(12)]).edits, [e(11, '고침')]);
  assert.deepStrictEqual(result, copy);
});

test('review: 모델이 되돌려준 문단 표시는 떼어 낸다', () => {
  const run = (revised, text = '원래 글') => cleanEdits({ edits: [{ id: 12, reason: 'r', revised }] }, [P(12, text)]).edits;
  assert.strictEqual(run('[문단 12] 고친 글')[0].revised, '고친 글');
  assert.strictEqual(run('  [문단12]\n고친 글 ')[0].revised, '고친 글');
  assert.deepStrictEqual(run('[문단 12] 원래 글'), []);
  assert.deepStrictEqual(run('[문단 12] '), []);
  assert.strictEqual(run('[문단 12] 고친 글', '[문단 12] 원래 글')[0].revised, '[문단 12] 고친 글');
});

test('review: 스크립트용 입력은 실제 요청과 같은 형식이다', () => {
  assert.strictEqual(sampleReviewText('첫째\n\n둘째'), '[전체 1구간 중 1구간]\n\n[문단 1] 첫째\n\n[문단 2] 둘째');
});

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const S = require('../public/segments');

const DIR = path.join(__dirname, 'fixtures', 'proposals');
const FIXTURES = fs.readdirSync(DIR).filter((f) => f.endsWith('.txt')).map((f) => fs.readFileSync(path.join(DIR, f), 'utf8'));
const EDGE = [
  '', '  \n', 'a\r\n\r\nb', 'a\n\n\n\nb\n', '가'.repeat(20000), '😀'.repeat(700), '문장이다. '.repeat(500),
  '줄\n'.repeat(3000), ' \n앞뒤 공백\n ', 'x\n \t \ny', '\uFEFF제목\n\n본문',
];
// 문장마다 수치가 다른 긴 문서
const longDoc = (n) => {
  let s = '';
  for (let i = 1; [...s].length < n; i++) s += `${i}차 실험은 시료 ${i * 7}개로 수행하고 결과를 비교한다.${i % 6 === 0 ? '\n\n' : ' '}`;
  return [...s].slice(0, n).join('');
};

function invariant(t) {
  const doc = S.split(t);
  assert.strictEqual(S.join(doc), t);
  assert.strictEqual(doc.seps.length, doc.paragraphs.length + 1);
  doc.paragraphs.forEach((p, i) => {
    assert.strictEqual(p.id, i + 1);
    assert.ok(S.count(p.text) >= 1 && S.count(p.text) <= 600, `len ${S.count(p.text)}`);
    assert.notStrictEqual(p.text.trim(), '');
  });
  return doc;
}

test('segments: split/join은 원문을 그대로 복원한다', () => {
  assert.strictEqual(FIXTURES.length, 30);
  for (const t of [...FIXTURES, ...EDGE, longDoc(20000)]) invariant(t);
});

test('segments: 긴 덩어리는 문장 끝에서 자른다', () => {
  const doc = invariant('이 문장은 시험용이다. '.repeat(200).trim());
  assert.ok(doc.paragraphs.length > 1);
  for (const p of doc.paragraphs) assert.ok(p.text.endsWith('다.'), p.text.slice(-10));
});

test('segments: 줄바꿈이 있으면 문장 끝보다 줄 끝을 먼저 쓴다', () => {
  const doc = invariant(`${'가'.repeat(400)}\n${'나'.repeat(100)}. ${'다'.repeat(300)}`);
  assert.strictEqual(doc.paragraphs[0].text, '가'.repeat(400));
});

test('segments: 강제 자르기도 이모지를 깨지 않는다', () => {
  for (const p of invariant('😀'.repeat(700)).paragraphs) assert.ok(p.text.isWellFormed ? p.text.isWellFormed() : !/^[\uDC00-\uDFFF]/.test(p.text));
});

test('segments: 구간은 5,000자 이하로 순서대로 묶인다', () => {
  const doc = S.split(longDoc(20000));
  const secs = S.pack(doc.paragraphs);
  assert.ok(secs.length >= 4 && secs.length <= 5, `${secs.length}`);
  secs.forEach((s, i) => {
    assert.strictEqual(s.part, i + 1);
    assert.strictEqual(s.parts, secs.length);
    assert.ok(s.paragraphs.reduce((a, p) => a + S.count(p.text), 0) <= 5000);
  });
  assert.deepStrictEqual(secs.flatMap((s) => s.paragraphs), doc.paragraphs);
});

test('segments: 짧은 문단 수천 개도 10구간 이하로 묶인다', () => {
  for (const unit of ['칸\n\n', '칸 이름\n\n', '표의 한 칸에 든 설명 글\n\n', `${'가'.repeat(299)}\n\n가\n\n`]) {
    const doc = invariant([...unit.repeat(20000)].slice(0, 20000).join(''));
    const secs = S.pack(doc.paragraphs);
    assert.ok(secs.length <= 10, `${unit}: ${secs.length}`);
    for (const s of secs) assert.ok(s.paragraphs.length <= 100);
  }
});

test('segments: 제안을 넣어도 나머지는 그대로다', () => {
  const t = '첫 문단\r\n\r\n둘째 문단\n\n\n셋째 문단\n';
  const doc = S.split(t);
  assert.strictEqual(S.join(doc, { 2: '고친 $& 문단' }), '첫 문단\r\n\r\n고친 $& 문단\n\n\n셋째 문단\n');
});

const types = (r) => r.warnings.map((w) => w.type).sort();
const check = (a, b, full = a) => S.checkEdit(a, b, full);

test('segments: 원문의 숫자가 빠지면 적용하지 않는다', () => {
  const r = check('연구비 5억원, 기간 2년으로 진행한다.', '연구비와 기간 2년으로 나누어 진행한다.');
  assert.strictEqual(r.apply, false);
  assert.deepStrictEqual(r.warnings, [{ type: 'lost', values: ['5억'] }]);
  assert.deepStrictEqual(types(check('예산은 5억이다.', '예산은 5만이다.')), ['invented', 'lost']);
  assert.deepStrictEqual(types(check('3명이 3년 수행', '모두가 3년 수행')), ['lost']);
});

test('segments: 표기만 다른 숫자는 같은 것으로 본다', () => {
  for (const [a, b] of [['1,000명 대상', '1000명 대상'], ['５억 규모', '5억 규모'], ['90 % 달성', '90% 달성'], ['5 억 규모', '5억 규모']]) {
    assert.deepStrictEqual(check(a, b), { apply: true, warnings: [], blanks: 0 }, `${a} / ${b}`);
  }
});

test('segments: 문서에 없던 숫자는 적용하지 않고, 다른 곳에 있으면 괜찮다', () => {
  const r = check('정확도를 높인다.', '정확도를 90%까지 높인다.');
  assert.strictEqual(r.apply, false);
  assert.deepStrictEqual(r.warnings, [{ type: 'invented', values: ['90%'] }]);
  assert.strictEqual(check('정확도를 높인다.', '정확도를 90%까지 높인다.', '목표는 90%. 정확도를 높인다.').apply, true);
});

test('segments: 길이가 60% 미만이면 적용하지 않는다', () => {
  assert.deepStrictEqual(types(check('가'.repeat(100), '가'.repeat(59))), ['short']);
  assert.strictEqual(check('가'.repeat(100), '가'.repeat(60)).apply, true);
});

test('segments: 새 대괄호 빈칸을 센다', () => {
  assert.deepStrictEqual(check('정확도를 높인다.', '정확도를 [목표 수치 입력]까지 높인다.'), { apply: true, warnings: [], blanks: 1 });
  assert.strictEqual(check('계획 [별첨] 참고', '계획은 [별첨]을 참고').blanks, 0);
  assert.strictEqual(S.countBlanks('[가 입력] 그리고 [나 입력] [별첨]', '[별첨]'), 2);
});

test('segments: 종합 요청은 한도에 맞게 줄인다', () => {
  const big = Array.from({ length: 4 }, () => ({ gist: '가'.repeat(1000), strengths: ['나'.repeat(500), '다'.repeat(500)], weaknesses: ['라'.repeat(1000)] }));
  const total = (list) => list.reduce((n, s) => n + S.count(s.gist) + [...s.strengths, ...s.weaknesses].reduce((a, x) => a + S.count(x), 0), 0);
  const out = S.summarySections(big);
  assert.ok(total(out) <= 6000 && total(out) > 5000, `${total(out)}`);
  assert.deepStrictEqual(out.map((s) => [s.strengths.length, s.weaknesses.length]), Array(4).fill([2, 1]));
  const small = [{ gist: 'a', strengths: [], weaknesses: ['b'] }];
  assert.deepStrictEqual(S.summarySections(small), small);
});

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

test('segments: 문장 끝이 없을 때만 줄 끝에서 자른다', () => {
  assert.strictEqual(invariant(`${'가'.repeat(400)}\n${'나'.repeat(300)}`).paragraphs[0].text, '가'.repeat(400));
  const both = invariant(`${'가'.repeat(400)}\n${'나'.repeat(100)}. ${'다'.repeat(300)}`);
  assert.ok(both.paragraphs[0].text.endsWith('나.'));
});

test('segments: 줄마다 끊긴 PDF 글도 문장 중간에서 자르지 않는다', () => {
  const words = '본 연구는 의료 영상을 자동으로 분석하는 시스템을 개발하는 것을 목표로 한다. '.repeat(60).trim().split(' ');
  const lines = [''];
  for (const w of words) { if (lines[lines.length - 1].length + w.length > 38) lines.push(w); else lines[lines.length - 1] = `${lines[lines.length - 1]} ${w}`.trim(); }
  const doc = invariant(lines.join('\n'));
  assert.ok(doc.paragraphs.length > 3);
  for (const p of doc.paragraphs) assert.ok(p.text.endsWith('한다.'), p.text.slice(-12));
});

test('segments: 목록 번호의 점은 문장 끝이 아니다', () => {
  const item = (n) => `${n}. ${'항목 내용 '.repeat(30).trim()}`;
  const doc = invariant([1, 2, 3, 4, 5].map(item).join('\n'));
  for (const p of doc.paragraphs) assert.ok(!/(^|\s)\d\.$/.test(p.text), p.text.slice(-12));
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

test('segments: 다른 문단을 고친 듯한 제안은 적용하지 않는다', () => {
  const a = '본 연구는 의료 영상을 자동으로 분석하여 병변을 찾는 시스템을 개발하고 병원에서 검증한다.';
  const b = '연구책임자는 관련 분야에서 오래 일했으며 여러 과제를 이끌었고 참여 인력을 지도한 경험이 많다.';
  assert.deepStrictEqual(check(a, b), { apply: false, warnings: [{ type: 'unrelated' }], blanks: 0 });
  assert.strictEqual(check(a, '의료 영상을 자동 분석해 병변을 찾는 시스템을 개발하고, [병원 이름 입력] 병원에서 성능을 검증한다.').apply, true);
});

test('segments: 합성 문서끼리 문단이 바뀐 제안은 거의 모두 걸러진다', () => {
  const paras = FIXTURES.map((t) => S.split(t).paragraphs[0].text);
  let missed = 0;
  let total = 0;
  paras.forEach((a, i) => paras.forEach((b, j) => { if (i !== j) { total++; if (check(a, b, a + b).apply) missed++; } }));
  assert.ok(missed / total < 0.02, `${missed}/${total}`);
});

test('segments: 숫자가 같아도 기간·%p 단위가 바뀌면 적용하지 않는다', () => {
  assert.strictEqual(check('기간은 2년이다.', '기간은 2개월이다.').apply, false);
  assert.strictEqual(check('정확도를 5%p 높인다.', '정확도를 5% 높인다.').apply, false);
  assert.strictEqual(check('3 년 동안 5 %p 높인다.', '3년 동안 5%p 높인다.').apply, true);
});

test('segments: 문서에 없던 영어 낱말이 섞인 제안은 적용하지 않는다', () => {
  const r = check('통합적 틀을 제시한다.', '통합적 틀을 제시하며, SCI급 논문 [목표 논문 수]편 이상을publication한다.');
  assert.deepStrictEqual(r, { apply: false, warnings: [{ type: 'english', values: ['publication'] }], blanks: 1 });
  assert.deepStrictEqual(check('모델을 만든다.', '모델을 만들고 Deep Learning, deep learning으로 검증한다.').warnings, [{ type: 'english', values: ['Deep', 'Learning'] }]);
});

test('segments: 문서에 있던 영어, 약어, 단위, 빈칸 속 영어는 막지 않는다', () => {
  assert.strictEqual(check('모델을 만든다.', 'Transformer 모델을 만든다.', '모델을 만든다. transformer 구조를 쓴다.').apply, true);
  assert.strictEqual(check('뇌 신호를 측정한다.', '뇌 신호를 fNIRS, EEG, IoT 센서로 측정한다.').apply, true);
  assert.strictEqual(check('길이 5 단위로 측정한다.', '길이 5 mm 단위로 측정한다.').apply, true);
  assert.strictEqual(check('논문을 쓴다.', '논문을 [Nature 등 목표 학술지]에 쓴다.').apply, true);
});

test('segments: 한글 용어 뒤 괄호에 적은 영어는 막지 않고, 문장 속 영어는 막는다', () => {
  assert.strictEqual(check('감도를 높인다.', '감도(sensitivity)와 법적 쟁점 재현율(Issue Recall)을 높인다.').apply, true);
  assert.deepStrictEqual(check('감도를 높인다.', '감도(sensitivity)를 improve하고 높인다.').warnings, [{ type: 'english', values: ['improve'] }]);
  assert.deepStrictEqual(check('감도를 높인다.', '감도를 높인다. (the model improves)').warnings, [{ type: 'english', values: ['the', 'model', 'improves'] }]);
});

test('segments: 원문의 내용이 통째로 빠진 제안은 적용하지 않는다', () => {
  const a = '본 시스템은 치매 진단의 객관성과 재현성을 높여 의료 접근성 격차를 완화하는 데 기여할 것이며, 향후 신경퇴행성 질환 전반으로 확장 가능한 범용 영상 분석 플랫폼의 기반을 마련할 것으로 기대된다. 또한 해석 가능성을 확보하여 임상 현장에서의 수용성을 높인다.';
  const b = '본 시스템은 치매 진단의 객관성과 재현성을 높여, 진단 시간 단축을 통해 의료 접근성 격차를 완화하는 데 기여할 수 있을 것으로 기대된다. 또한 해석 가능성을 확보하여 임상 현장에서의 수용성을 높이고, 조기 개입에 실질적인 근거를 제공한다.';
  assert.deepStrictEqual(check(a, b), { apply: false, warnings: [{ type: 'dropped', values: ['향후 신경퇴행성 질환 전반으로 확장 가능한 범용 영상 분석 플랫폼의 기반을 마련할 것으로 기대된다.'] }], blanks: 0 });
});

test('segments: 마침표 뒤 문장이 빠져도 찾고, 소수점에서는 나누지 않는다', () => {
  const kept = '판독 오차를 0.5 단위로 측정하여 기존 장비와 비교하고 그 결과를 표준 절차로 정리한다.';
  const r = check(`${kept} 개발한 장비는 도서 지역 보건소에 우선 보급한다.`, `${kept} 측정은 동일한 시료를 세 번 반복하여 평균으로 계산한다.`);
  assert.deepStrictEqual(r.warnings, [{ type: 'dropped', values: ['개발한 장비는 도서 지역 보건소에 우선 보급한다.'] }]);
});

test('segments: 표현을 다듬거나 순서를 바꾼 제안은 내용이 빠진 것으로 보지 않는다', () => {
  assert.strictEqual(check('고문헌 접근성의 비약적 향상을 통해 실증 연구의 폭과 깊이를 크게 넓힐 수 있다.', '고문헌 접근성 향상을 통해 실증 연구의 폭과 깊이를 넓힐 수 있다.').apply, true);
  assert.strictEqual(check('수질 자료를 장기간 수집하고, 오염 원인을 지역별로 분석한다.', '오염 원인을 지역별로 분석하고, 이를 위해 수질 자료를 장기간 수집한다.').apply, true);
  assert.strictEqual(check('또한, 이를 통해, 수질 자료를 장기간 수집하고 분석한다.', '수질 자료를 장기간 수집하고 분석한다.').apply, true);
});

test('segments: 글이 통째로 다르면 빠진 내용을 따로 늘어놓지 않는다', () => {
  const r = check('농가의 재배 자료를 모아 지역별 지침을 만들고 보급한다.', '초전도 박막 계면에서 생기는 응력의 물리적 기원을 규명한다.');
  assert.deepStrictEqual(r.warnings, [{ type: 'unrelated' }]);
});

test('segments: 마침표 없는 목록에서 빠진 항목도 찾는다', () => {
  const items = ['- 전국 하천의 수질 측정 자료 수집', '- 오염원별 기여도 산정 모형 개발', '- 예보 담당자용 상황판 시범 운영'];
  for (const eol of ['\n', '\r\n']) {
    const r = check(items.join(eol), [items[0] + ' 및 품질 관리 기준 수립', items[1] + ' 후 관측값과 비교 검증'].join(eol));
    assert.deepStrictEqual(r.warnings, [{ type: 'dropped', values: [items[2]] }]);
  }
  assert.strictEqual(check('전국 하천의 수질 자료를\n꾸준히 수집하여 분석한다.', '전국 하천의 수질 자료를 수집하여 분석한다.').apply, true);
});

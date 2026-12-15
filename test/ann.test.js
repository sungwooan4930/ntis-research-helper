const { test } = require('node:test');
const assert = require('node:assert');
const ann = require('../public/ann.js');

test('annToday: 한국 시각 기준 날짜', () => {
  assert.strictEqual(ann.annToday(Date.UTC(2026, 11, 14, 15, 0)), '2026-12-15');
  assert.strictEqual(ann.annToday(Date.UTC(2026, 11, 14, 14, 59)), '2026-12-14');
});

test('annDeadline: 오늘 마감·마감 임박·일반·날짜 없음', () => {
  assert.deepStrictEqual(ann.annDeadline('2026-12-15', '2026-12-15'), { n: 0, text: '오늘 마감', soon: true });
  assert.deepStrictEqual(ann.annDeadline('2026-12-18', '2026-12-15'), { n: 3, text: 'D-3', soon: true });
  assert.deepStrictEqual(ann.annDeadline('2026-12-19', '2026-12-15'), { n: 4, text: 'D-4', soon: false });
  assert.deepStrictEqual(ann.annDeadline('2027-01-05', '2026-12-15'), { n: 21, text: 'D-21', soon: false });
  assert.strictEqual(ann.annDeadline(null, '2026-12-15'), null);
  assert.strictEqual(ann.annDeadline('2026-12-14', '2026-12-15'), null);
});

test('annRange / annMd', () => {
  assert.strictEqual(ann.annMd('2027-01-06'), '01.06');
  assert.strictEqual(ann.annRange('2026-12-17', '2027-01-06'), '12.17 – 01.06');
  assert.strictEqual(ann.annRange(null, null), null);
});

test('annUpdated: KST 시각 표기, 6시간 초과면 지연', () => {
  const t = Date.UTC(2026, 11, 15, 3, 20); // KST 12:20
  assert.deepStrictEqual(ann.annUpdated(new Date(t).toISOString(), t + 60e3), { text: '12월 15일 12:20 갱신', late: false });
  assert.strictEqual(ann.annUpdated(new Date(t).toISOString(), t + 6 * 3600e3 + 1).late, true);
  assert.strictEqual(ann.annUpdated(null, t), null);
});

test('safeIrisUrl: iris.go.kr https만 허용', () => {
  assert.strictEqual(ann.safeIrisUrl('https://www.iris.go.kr/contents/retrieveBsnsAncmView.do?ancmId=1&ancmPrg=ancmIng'), 'https://www.iris.go.kr/contents/retrieveBsnsAncmView.do?ancmId=1&ancmPrg=ancmIng');
  assert.strictEqual(ann.safeIrisUrl('javascript:alert(1)'), '');
  assert.strictEqual(ann.safeIrisUrl('https://www.iris.go.kr.evil.com/'), '');
  assert.strictEqual(ann.safeIrisUrl(null), '');
});

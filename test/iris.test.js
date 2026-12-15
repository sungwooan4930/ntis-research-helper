const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const iris = require('../lib/iris');

const fx = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', 'iris', name), 'utf8');

test('parseList: 카운트·페이지와 정상 행을 읽는다', () => {
  const r = iris.parseList(fx('list-ing.html'));
  assert.strictEqual(r.total, 2);
  assert.strictEqual(r.page, 1);
  assert.strictEqual(r.pages, 1);
  assert.deepStrictEqual(r.items[0], {
    id: '025237',
    title: '2026년도 국제협력 분야 정책연구과제 (글로벌 R&D …) 공모',
    ministry: '과학기술정보통신부',
    agency: '한국연구재단',
    postedAt: '2026-12-10',
    type: '자유공모',
  });
});

test('parseList: ancmId가 숫자가 아니거나 onclick이 없는 행은 버린다', () => {
  const ids = iris.parseList(fx('list-ing.html')).items.map((x) => x.id);
  assert.deepStrictEqual(ids, ['025237', '025097']);
});

test('parseList: 엔티티는 평문으로 디코드하고, 부처만 있으면 agency는 빈 문자열', () => {
  const it = iris.parseList(fx('list-ing.html')).items[1];
  assert.strictEqual(it.title, '<script>x</script>');
  assert.strictEqual(it.ministry, '농촌진흥청');
  assert.strictEqual(it.agency, '');
  assert.strictEqual(it.type, '지정공모,품목지정공모');
});

test('parseList: 카운트 문구가 없으면 null', () => {
  const r = iris.parseList('<html><body><ul></ul></body></html>');
  assert.deepStrictEqual(r, { total: null, page: null, pages: null, items: [] });
});

test('parsePeriod: 접수기간 칸만 읽는다', () => {
  assert.deepStrictEqual(iris.parsePeriod(fx('detail.html')), { startDate: '2026-12-17', endDate: '2027-01-06' });
  assert.strictEqual(iris.parsePeriod('<p>접수기간 : 2026. 12. 7 ～ 2027. 1. 6</p>'), null);
});

test('decodeEntities: 명명·숫자 엔티티', () => {
  assert.strictEqual(iris.decodeEntities('R&amp;D &lt;b&gt; &quot;x&quot; &#39;y&#39; &#44032;&#xAC00;&nbsp;z'), 'R&D <b> "x" \'y\' 가가 z');
});

test('detailUrl: 허용된 형식만 만든다', () => {
  assert.strictEqual(iris.detailUrl('025237', 'ancmIng'), 'https://www.iris.go.kr/contents/retrieveBsnsAncmView.do?ancmId=025237&ancmPrg=ancmIng');
  assert.strictEqual(iris.detailUrl('1;x', 'ancmIng'), null);
  assert.strictEqual(iris.detailUrl('1', 'evil'), null);
  assert.strictEqual(iris.IRIS_ORIGIN, 'https://www.iris.go.kr');
});

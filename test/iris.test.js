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

// ---------- Task 2: todayKst / buildPayload / createAnnouncements ----------

const item = (id, title, extra = {}) => ({ id, title, ministry: '부처', agency: '기관', postedAt: '2026-12-01', type: '자유공모', ...extra });

test('todayKst: 한국 시각 날짜', () => {
  assert.strictEqual(iris.todayKst(Date.UTC(2026, 11, 14, 15, 30)), '2026-12-15');
  assert.strictEqual(iris.todayKst(Date.UTC(2026, 11, 14, 14, 59)), '2026-12-14');
});

test('buildPayload: 중복은 open에만, test 제목·마감 지난 공고 제외, 정렬', () => {
  const periods = new Map([
    ['1', { startDate: '2026-12-01', endDate: '2026-12-20' }],
    ['2', { startDate: '2026-12-01', endDate: '2026-12-16' }],
    ['3', { startDate: '2026-12-01', endDate: '2026-12-14' }],
    ['4', null],
    ['5', { startDate: '2027-01-10', endDate: '2027-01-20' }],
    ['6', { startDate: '2026-12-20', endDate: '2027-01-05' }],
  ]);
  const p = iris.buildPayload({
    ing: [item('1', '공고 하나입니다'), item('2', '공고 둘입니다'), item('3', '마감 지난 공고'), item('4', '날짜 없는 공고')],
    pre: [item('5', '예정 공고 하나'), item('9', 'test'), item('1', '공고 하나입니다'), item('6', '예정 공고 둘'), item('7', '짧음'), item('8', '가')],
    periods,
    today: '2026-12-15',
  });
  assert.deepStrictEqual(p.open.map((x) => x.id), ['2', '1', '4']);
  assert.deepStrictEqual(p.upcoming.map((x) => x.id), ['6', '5']);
  assert.strictEqual(p.open[0].url, iris.detailUrl('2', 'ancmIng'));
  assert.strictEqual(p.upcoming[0].url, iris.detailUrl('6', 'ancmPre'));
  assert.strictEqual(p.open[0].endDate, '2026-12-16');
  assert.strictEqual(p.open[2].startDate, null);
  assert.strictEqual(p.open[2].endDate, null);
});

test('buildPayload: 마감일 당일은 open에 남는다', () => {
  const p = iris.buildPayload({ ing: [item('1', '오늘 마감 공고')], pre: [], periods: new Map([['1', { startDate: '2026-12-01', endDate: '2026-12-15' }]]), today: '2026-12-15' });
  assert.strictEqual(p.open.length, 1);
});

// 가짜 IRIS: URL별 픽스처, 호출 기록
function fakeIris({ ing = fx('list-ing.html'), pre = fx('list-pre.html'), detail = fx('detail.html') } = {}) {
  const calls = [];
  const fetchText = async (url) => {
    calls.push(url);
    if (url.includes('ancmPrg=ancmIng&pageIndex')) return typeof ing === 'function' ? ing() : ing;
    if (url.includes('ancmPrg=ancmPre&pageIndex')) return typeof pre === 'function' ? pre() : pre;
    if (url.includes('retrieveBsnsAncmView.do')) return typeof detail === 'function' ? detail() : detail;
    throw new Error('unexpected ' + url);
  };
  return { calls, fetchText };
}
const T0 = Date.UTC(2026, 11, 15, 3, 0); // KST 12:00
const tick = () => new Promise((r) => setImmediate(r));

test('createAnnouncements: 첫 get은 갱신해서 채운다', async () => {
  const f = fakeIris();
  const a = iris.createAnnouncements({ fetchText: f.fetchText, now: () => T0, delayMs: 0, log: () => {} });
  const p = await a.get();
  assert.strictEqual(p.error, false);
  assert.strictEqual(p.stale, false);
  assert.strictEqual(p.source, 'IRIS');
  assert.strictEqual(p.updatedAt, new Date(T0).toISOString());
  assert.deepStrictEqual(p.open.map((x) => x.id), ['025237', '025097']);
  assert.deepStrictEqual(p.upcoming.map((x) => x.id), ['023737']);
  assert.strictEqual(p.open[0].endDate, '2027-01-06');
  // 목록 2 + 상세 3(025237, 025097, 023737) — 중복·test 공고는 상세를 요청하지 않는다
  assert.strictEqual(f.calls.length, 5);
});

test('createAnnouncements: TTL 안에서는 다시 요청하지 않고, 동시 요청은 한 번만 갱신', async () => {
  const f = fakeIris();
  const a = iris.createAnnouncements({ fetchText: f.fetchText, now: () => T0, delayMs: 0, log: () => {} });
  await Promise.all([a.get(), a.get(), a.get()]);
  assert.strictEqual(f.calls.length, 5);
  await a.get();
  assert.strictEqual(f.calls.length, 5);
});

test('createAnnouncements: TTL이 지나면 이전 데이터를 바로 주고 뒤에서 갱신', async () => {
  let t = T0;
  const f = fakeIris();
  const a = iris.createAnnouncements({ fetchText: f.fetchText, now: () => t, delayMs: 0, log: () => {} });
  const first = await a.get();
  t = T0 + 3 * 3600e3 + 1;
  const second = await a.get();
  assert.strictEqual(second.updatedAt, first.updatedAt);
  for (let i = 0; i < 20; i++) await tick();
  const third = await a.get();
  assert.strictEqual(third.updatedAt, new Date(t).toISOString());
  assert.strictEqual(f.calls.length, 10);
});

test('createAnnouncements: 콜드 상태에서 IRIS가 멈추면 coldWaitMs 뒤 error', async () => {
  const f = fakeIris({ ing: () => new Promise(() => {}) });
  const a = iris.createAnnouncements({ fetchText: f.fetchText, now: () => T0, delayMs: 0, coldWaitMs: 50, log: () => {} });
  const start = Date.now();
  const p = await a.get();
  assert.ok(Date.now() - start < 1000);
  assert.deepStrictEqual(
    { error: p.error, stale: p.stale, updatedAt: p.updatedAt, open: p.open, upcoming: p.upcoming },
    { error: true, stale: true, updatedAt: null, open: [], upcoming: [] },
  );
});

test('createAnnouncements: 실패 후 failBackoffMs 동안 다시 요청하지 않는다', async () => {
  let t = T0;
  const f = fakeIris({ ing: () => { throw new Error('boom'); } });
  const a = iris.createAnnouncements({ fetchText: f.fetchText, now: () => t, delayMs: 0, log: () => {} });
  const p1 = await a.get();
  assert.strictEqual(p1.error, true);
  const n = f.calls.length;
  t = T0 + 14 * 60e3;
  await a.get();
  assert.strictEqual(f.calls.length, n);
  t = T0 + 16 * 60e3;
  await a.get();
  assert.ok(f.calls.length > n);
});

test('createAnnouncements: 구조 변경(전체N건>0인데 0행)이면 이전 캐시 유지 + stale', async () => {
  let t = T0;
  let broken = false;
  const broke = '<p>전체3건 현재 페이지 1/1</p><ul><li>바뀐 마크업</li></ul>';
  const f = fakeIris({ ing: () => (broken ? broke : fx('list-ing.html')) });
  const logs = [];
  const a = iris.createAnnouncements({ fetchText: f.fetchText, now: () => t, delayMs: 0, log: (m) => logs.push(m) });
  const first = await a.get();
  broken = true;
  t = T0 + 3 * 3600e3 + 1;
  await a.get();
  for (let i = 0; i < 20; i++) await tick();
  const p = await a.get();
  assert.strictEqual(p.stale, true);
  assert.strictEqual(p.error, false);
  assert.strictEqual(p.updatedAt, first.updatedAt);
  assert.deepStrictEqual(p.open.map((x) => x.id), first.open.map((x) => x.id));
  assert.ok(logs.some((m) => String(m).includes('IRIS_STRUCTURE')));
});

test('createAnnouncements: 콜드에서 구조 변경이면 error', async () => {
  const f = fakeIris({ ing: '<p>전체3건 현재 페이지 1/1</p>' });
  const a = iris.createAnnouncements({ fetchText: f.fetchText, now: () => T0, delayMs: 0, log: () => {} });
  const p = await a.get();
  assert.strictEqual(p.error, true);
});

test('createAnnouncements: 상세에서 기간을 못 읽으면 날짜 null로 포함', async () => {
  const f = fakeIris({ detail: '<html>상세 없음</html>' });
  const a = iris.createAnnouncements({ fetchText: f.fetchText, now: () => T0, delayMs: 0, log: () => {} });
  const p = await a.get();
  assert.strictEqual(p.open.length, 2);
  assert.ok(p.open.every((x) => x.startDate === null && x.endDate === null));
});

test('createAnnouncements: 여러 페이지를 pageIndex로 따라간다(maxPages 상한)', async () => {
  const calls = [];
  const page = (n) => `<p>전체30건 현재 페이지 ${n}/9</p>` + fx('list-ing.html').split('<ul class="dbody">')[1]
    .replace(/025237/g, `9${n}01`).replace(/025097/g, `9${n}02`);
  const fetchText = async (url) => {
    calls.push(url);
    const m = url.match(/ancmPrg=(\w+)&pageIndex=(\d+)/);
    if (m) return m[1] === 'ancmIng' ? page(Number(m[2])) : fx('list-pre.html');
    return fx('detail.html');
  };
  const a = iris.createAnnouncements({ fetchText, now: () => T0, delayMs: 0, maxPages: 3, log: () => {} });
  const p = await a.get();
  assert.strictEqual(calls.filter((u) => u.includes('ancmIng&pageIndex')).length, 3);
  assert.strictEqual(p.open.length, 6);
});

test('createAnnouncements: 콜드 대기 시간이 지나도 갱신이 진행 중이면 pending, 실패면 pending 아님', async () => {
  let release;
  const f = fakeIris({ ing: () => new Promise((r) => { release = () => r(fx('list-ing.html')); }) });
  const a = iris.createAnnouncements({ fetchText: f.fetchText, now: () => T0, delayMs: 0, coldWaitMs: 30, log: () => {} });
  const p1 = await a.get();
  assert.strictEqual(p1.error, true);
  assert.strictEqual(p1.pending, true);
  release();
  for (let i = 0; i < 20; i++) await tick();
  const p2 = await a.get();
  assert.strictEqual(p2.error, false);
  assert.strictEqual(p2.open.length, 2);

  const g = fakeIris({ ing: () => { throw new Error('boom'); } });
  const b = iris.createAnnouncements({ fetchText: g.fetchText, now: () => T0, delayMs: 0, log: () => {} });
  const p3 = await b.get();
  assert.strictEqual(p3.error, true);
  assert.strictEqual(p3.pending, false);
});

// ---------- 최종 리뷰 반영 ----------

test('상세 요청이 연속 3번 실패하면 나머지 상세는 요청하지 않는다', async () => {
  const calls = [];
  const many = '<p>전체8건 현재 페이지 1/1</p>' + Array.from({ length: 8 }, (_, i) =>
    `<li><span class="inst_title">부처 &gt; 기관</span><strong class="title"><a href="" onclick="f_x_view('70${i}','ancmIng')">공고 번호 ${i} 입니다</a></strong></li>`).join('');
  const fetchText = async (url) => {
    calls.push(url);
    if (url.includes('ancmIng&pageIndex')) return many;
    if (url.includes('ancmPre&pageIndex')) return '<p>전체0건 현재 페이지 1/1</p>';
    throw new Error('503');
  };
  const a = iris.createAnnouncements({ fetchText, now: () => T0, delayMs: 0, log: () => {} });
  const p = await a.get();
  assert.strictEqual(calls.filter((u) => u.includes('retrieveBsnsAncmView')).length, 3);
  assert.strictEqual(p.open.length, 8);
  assert.strictEqual(p.stale, true); // 날짜를 대부분 못 읽었으면 새 데이터라도 stale로 알린다
});

test('상세 실패 시 이전 캐시의 접수기간을 다시 쓰고, 15분 뒤 다시 갱신한다', async () => {
  let t = T0;
  let detailDown = false;
  const f = fakeIris({ detail: () => { if (detailDown) throw new Error('503'); return fx('detail.html'); } });
  const logs = [];
  const a = iris.createAnnouncements({ fetchText: f.fetchText, now: () => t, delayMs: 0, log: (m) => logs.push(m) });
  await a.get();
  detailDown = true;
  t = T0 + 3 * 3600e3 + 1;
  await a.get();
  for (let i = 0; i < 20; i++) await tick();
  const p = await a.get();
  assert.ok(p.open.every((x) => x.endDate === '2027-01-06'));
  assert.strictEqual(p.stale, true);
  assert.ok(logs.some((m) => String(m).includes('IRIS_DETAIL')));
  // 15분 뒤 다시 시도(3시간을 기다리지 않음)
  detailDown = false;
  const n = f.calls.length;
  t += 16 * 60e3;
  await a.get();
  for (let i = 0; i < 20; i++) await tick();
  assert.ok(f.calls.length > n);
  assert.strictEqual((await a.get()).stale, false);
});

test('한 상태 목록만 카운트 문구 없이 비어 있으면 다른 목록은 그대로 보여 준다', async () => {
  const f = fakeIris({ pre: '<html><body><p>공고가 없습니다</p></body></html>' });
  const a = iris.createAnnouncements({ fetchText: f.fetchText, now: () => T0, delayMs: 0, log: () => {} });
  const p = await a.get();
  assert.strictEqual(p.error, false);
  assert.strictEqual(p.open.length, 2);
  assert.strictEqual(p.upcoming.length, 0);
});

test('defaultFetchText: IRIS 밖으로 리다이렉트되면 거부한다', async () => {
  const orig = global.fetch;
  global.fetch = async () => ({ ok: true, status: 200, url: 'https://evil.example/x', text: async () => '<p>x</p>' });
  try {
    await assert.rejects(iris.defaultFetchText('https://www.iris.go.kr/contents/a'), (e) => e.code === 'IRIS_REDIRECT');
  } finally {
    global.fetch = orig;
  }
});

// ---------- 후속: 응답 크기 상한, 갱신 전체 시간 상한 ----------

test('defaultFetchText: 응답이 2MB를 넘으면 IRIS_TOO_LARGE로 거부한다', async () => {
  const orig = global.fetch;
  global.fetch = async (url) => {
    const r = new Response('x'.repeat(2 * 1024 * 1024 + 10), { status: 200 });
    Object.defineProperty(r, 'url', { value: url });
    return r;
  };
  try {
    await assert.rejects(iris.defaultFetchText('https://www.iris.go.kr/contents/a'), (e) => e.code === 'IRIS_TOO_LARGE');
  } finally {
    global.fetch = orig;
  }
});

test('defaultFetchText: 2MB 이하 응답은 그대로 읽는다', async () => {
  const orig = global.fetch;
  global.fetch = async (url) => {
    const r = new Response('<p>한글 본문</p>', { status: 200 });
    Object.defineProperty(r, 'url', { value: url });
    return r;
  };
  try {
    assert.strictEqual(await iris.defaultFetchText('https://www.iris.go.kr/contents/a'), '<p>한글 본문</p>');
  } finally {
    global.fetch = orig;
  }
});

test('createAnnouncements: 갱신이 전체 시간 상한을 넘으면 실패로 처리하고 멈춘 갱신의 결과는 버린다', async () => {
  let release;
  let hang = true;
  const f = fakeIris({ ing: () => (hang ? new Promise((r) => { release = () => r(fx('list-ing.html')); }) : fx('list-ing.html')) });
  let t = T0;
  const logs = [];
  const a = iris.createAnnouncements({ fetchText: f.fetchText, now: () => t, delayMs: 0, coldWaitMs: 200, refreshDeadlineMs: 30, log: (m) => logs.push(m) });
  const p1 = await a.get();
  assert.strictEqual(p1.error, true);
  assert.strictEqual(p1.pending, false); // 상한을 넘겨 실패로 끝났으므로 더 기다리라고 하지 않는다
  assert.ok(logs.some((m) => String(m).includes('IRIS_DEADLINE')));
  // 멈춰 있던 요청이 늦게 끝나도 캐시를 덮어쓰지 않는다
  release();
  for (let i = 0; i < 20; i++) await tick();
  assert.strictEqual((await a.get()).error, true);
  // 백오프가 지나면 새로 갱신한다
  hang = false;
  t = T0 + 16 * 60e3;
  await a.get();
  for (let i = 0; i < 20; i++) await tick();
  assert.strictEqual((await a.get()).error, false);
});

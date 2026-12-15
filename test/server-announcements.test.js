const test = require('node:test');
const assert = require('node:assert');
const { createApp } = require('../server');

async function withServer(opts, fn) {
  const app = createApp(opts);
  const s = await new Promise((resolve) => { const srv = app.listen(0, '127.0.0.1', () => resolve(srv)); });
  try {
    return await fn(`http://127.0.0.1:${s.address().port}`);
  } finally {
    s.close();
  }
}

const PAYLOAD = {
  updatedAt: '2026-12-15T03:00:00.000Z', stale: false, error: false, source: 'IRIS',
  sourceUrl: 'https://www.iris.go.kr/contents/retrieveBsnsAncmBtinSituListView.do',
  open: [{ id: '1', title: '공고 하나입니다', ministry: '부처', agency: '기관', postedAt: '2026-12-01', type: '자유공모', startDate: '2026-12-01', endDate: '2026-12-20', url: 'https://www.iris.go.kr/contents/retrieveBsnsAncmView.do?ancmId=1&ancmPrg=ancmIng' }],
  upcoming: [],
};

test('GET /api/announcements: 주입된 announcements의 결과를 그대로, 5분 캐시 헤더', async () => {
  await withServer({ orchestrator: {}, announcements: { get: async () => PAYLOAD } }, async (base) => {
    const r = await fetch(`${base}/api/announcements`);
    assert.strictEqual(r.status, 200);
    assert.match(r.headers.get('cache-control') || '', /max-age=300/);
    assert.deepStrictEqual(await r.json(), PAYLOAD);
  });
});

test('GET /api/announcements: get이 throw하면 200 + error 페이로드', async () => {
  await withServer({ orchestrator: {}, announcements: { get: async () => { throw new Error('x'); } } }, async (base) => {
    const r = await fetch(`${base}/api/announcements`);
    assert.strictEqual(r.status, 200);
    const j = await r.json();
    assert.deepStrictEqual(
      { error: j.error, stale: j.stale, open: j.open, upcoming: j.upcoming, updatedAt: j.updatedAt, source: j.source },
      { error: true, stale: true, open: [], upcoming: [], updatedAt: null, source: 'IRIS' },
    );
  });
});

test('createApp: 기본 announcements는 생성만으로 IRIS에 요청하지 않는다', async () => {
  const orig = global.fetch;
  let n = 0;
  global.fetch = async (...a) => { n++; return orig(...a); };
  try {
    createApp({ orchestrator: {} });
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(n, 0);
  } finally {
    global.fetch = orig;
  }
});

test('GET /api/announcements: pending·error 응답은 브라우저가 캐시하지 않는다(no-store)', async () => {
  for (const extra of [{ pending: true, error: true }, { error: true, pending: false }]) {
    await withServer({ orchestrator: {}, announcements: { get: async () => ({ ...PAYLOAD, open: [], updatedAt: null, stale: true, ...extra }) } }, async (base) => {
      const r = await fetch(`${base}/api/announcements`);
      assert.match(r.headers.get('cache-control') || '', /no-store/);
    });
  }
});

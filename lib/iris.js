// lib/iris.js — IRIS(범부처통합연구지원시스템) 공개 사업공고 목록에서 공모 공고를 읽는다.
// 읽는 것: 공고명·부처·전문기관·공고일자·공모유형·접수기간. 공고 본문·담당자·연락처는 읽지 않는다.
// 의존성 없음: 정규식/문자열 파싱.

const IRIS_ORIGIN = 'https://www.iris.go.kr';
const PRG = new Set(['ancmIng', 'ancmPre']);
const ID_RE = /^\d{1,10}$/;

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    const k = e.toLowerCase();
    if (k[0] === '#') {
      const code = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
      if (!Number.isFinite(code) || code < 1 || code > 0x10ffff) return m;
      return code === 0xa0 ? ' ' : String.fromCodePoint(code);
    }
    return Object.prototype.hasOwnProperty.call(NAMED, k) ? NAMED[k] : m;
  });
}

const stripTags = (s) => String(s).replace(/<[^>]*>/g, ' ');
const clean = (s) => decodeEntities(stripTags(s)).replace(/\s+/g, ' ').trim();

function detailUrl(id, prg) {
  if (!ID_RE.test(String(id)) || !PRG.has(prg)) return null;
  return `${IRIS_ORIGIN}/contents/retrieveBsnsAncmView.do?ancmId=${id}&ancmPrg=${prg}`;
}

function parseCount(html) {
  const m = clean(html).match(/전체\s*([\d,]+)\s*건\s*현재\s*페이지\s*(\d+)\s*\/\s*(\d+)/);
  if (!m) return { total: null, page: null, pages: null };
  return { total: Number(m[1].replace(/,/g, '')), page: Number(m[2]), pages: Number(m[3]) };
}

// 행은 inst_title 스팬에서 시작해 다음 inst_title(또는 끝)까지.
function parseList(html) {
  const src = String(html);
  const items = [];
  const starts = [];
  const re = /<span[^>]*class="inst_title"[^>]*>/g;
  let m;
  while ((m = re.exec(src))) starts.push(m.index);
  for (let i = 0; i < starts.length; i++) {
    const block = src.slice(starts[i], i + 1 < starts.length ? starts[i + 1] : src.length);
    const a = block.match(/<strong[^>]*class="title"[^>]*>\s*<a\b([^>]*)>([\s\S]*?)<\/a>/);
    if (!a) continue;
    const oc = a[1].match(/onclick="[^"]*?_view\('([^']*)'/);
    if (!oc || !ID_RE.test(oc[1])) continue;
    const inst = clean((block.match(/<span[^>]*class="inst_title"[^>]*>([\s\S]*?)<\/span>/) || [])[1] || '');
    const gt = inst.indexOf('>');
    const posted = clean((block.match(/<span[^>]*class="ancmDe"[^>]*>([\s\S]*?)<\/span>/) || [])[1] || '').match(/\d{4}-\d{2}-\d{2}/);
    const type = clean((block.match(/<span[^>]*class="pbofrTpSeNmLst"[^>]*>([\s\S]*?)<\/span>/) || [])[1] || '')
      .replace(/^공모유형\s*:\s*/, '');
    items.push({
      id: oc[1],
      title: clean(a[2]),
      ministry: gt < 0 ? inst : inst.slice(0, gt).trim(),
      agency: gt < 0 ? '' : inst.slice(gt + 1).trim(),
      postedAt: posted ? posted[0] : null,
      type,
    });
  }
  return { ...parseCount(src), items };
}

function parsePeriod(html) {
  const m = String(html).match(/<strong>\s*접수기간\s*<\/strong>\s*<span[^>]*>\s*(\d{4}-\d{2}-\d{2})\s*~\s*(\d{4}-\d{2}-\d{2})/);
  return m ? { startDate: m[1], endDate: m[2] } : null;
}


// ---------- 수집·캐시 ----------

const SOURCE_URL = `${IRIS_ORIGIN}/contents/retrieveBsnsAncmBtinSituListView.do`;
const USER_AGENT = 'ntis-research-helper/1.0';

function todayKst(now) {
  return new Date(now + 9 * 3600e3).toISOString().slice(0, 10);
}

const isJunkTitle = (t) => String(t).trim().length < 4 || /^test$/i.test(String(t).trim());

function byDate(key) {
  return (a, b) => {
    if (!a[key] && !b[key]) return 0;
    if (!a[key]) return 1;
    if (!b[key]) return -1;
    return a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0;
  };
}

// 목록 두 개 + 상세 기간 → 화면용 open/upcoming
function selectItems({ ing, pre }) {
  const ingIds = new Set(ing.map((x) => x.id));
  const seen = new Set();
  const keep = (x) => !isJunkTitle(x.title) && !seen.has(x.id) && seen.add(x.id);
  return {
    ing: ing.filter(keep),
    pre: pre.filter((x) => !ingIds.has(x.id)).filter(keep),
  };
}

function buildPayload({ ing, pre, periods, today }) {
  const sel = selectItems({ ing, pre });
  const withDates = (x, prg) => {
    const p = periods.get(x.id) || null;
    return { ...x, startDate: p ? p.startDate : null, endDate: p ? p.endDate : null, url: detailUrl(x.id, prg) };
  };
  const open = sel.ing.map((x) => withDates(x, 'ancmIng')).filter((x) => !x.endDate || x.endDate >= today);
  const upcoming = sel.pre.map((x) => withDates(x, 'ancmPre'));
  return { open: open.sort(byDate('endDate')), upcoming: upcoming.sort(byDate('startDate')) };
}

class IrisError extends Error {
  constructor(code) { super(code); this.code = code; }
}

async function defaultFetchText(url) {
  let res;
  try {
    res = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' }, signal: AbortSignal.timeout(10000), redirect: 'follow' });
  } catch (e) {
    throw new IrisError(e && (e.name === 'TimeoutError' || e.name === 'AbortError') ? 'IRIS_TIMEOUT' : 'IRIS_NETWORK');
  }
  // 리다이렉트로 IRIS 밖(다른 호스트)으로 나가면 쓰지 않는다
  if (res.url && new URL(res.url).origin !== new URL(url).origin) throw new IrisError('IRIS_REDIRECT');
  if (!res.ok) throw new IrisError(`IRIS_HTTP_${res.status}`);
  return readCapped(res);
}

// 응답 본문은 최대 2MB까지만 읽는다(고장 난 서버가 큰 본문을 보내도 메모리를 지킨다)
const MAX_BYTES = 2 * 1024 * 1024;
async function readCapped(res) {
  if (Number(res.headers && res.headers.get('content-length')) > MAX_BYTES) throw new IrisError('IRIS_TOO_LARGE');
  if (!res.body || !res.body.getReader) {
    const t = await res.text();
    if (Buffer.byteLength(t) > MAX_BYTES) throw new IrisError('IRIS_TOO_LARGE');
    return t;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > MAX_BYTES) {
      await reader.cancel().catch(() => {});
      throw new IrisError('IRIS_TOO_LARGE');
    }
    chunks.push(value);
  }
  return new TextDecoder('utf-8').decode(Buffer.concat(chunks));
}

function createAnnouncements({
  fetchText = defaultFetchText,
  now = Date.now,
  ttlMs = 3 * 3600e3,
  failBackoffMs = 15 * 60e3,
  coldWaitMs = 8000,
  delayMs = 500,
  maxPages = 5,
  maxDetails = 40,
  log = console.warn,
  base = process.env.IRIS_BASE || IRIS_ORIGIN,
  refreshDeadlineMs = 120000, // 갱신 한 번의 전체 시간 상한
} = {}) {
  let generation = 0; // 상한을 넘겨 버린 갱신이 늦게 끝나도 캐시를 덮어쓰지 않게 한다
  let cache = null; // { at, open, upcoming, periods }
  let nextRefreshAt = 0;
  let stale = false;
  let lastFailAt = null;
  let inflight = null;

  const pause = () => (delayMs > 0 ? new Promise((r) => setTimeout(r, delayMs)) : Promise.resolve());
  let first = true;
  const get1 = async (url) => {
    if (!first) await pause();
    first = false;
    return fetchText(url);
  };

  async function readList(prg) {
    const items = [];
    let pages = 1;
    for (let n = 1; n <= Math.min(pages, maxPages); n++) {
      const r = parseList(await get1(`${base}/contents/retrieveBsnsAncmBtinSituListView.do?ancmPrg=${prg}&pageIndex=${n}`));
      if (r.total > 0 && r.items.length === 0) throw new IrisError('IRIS_STRUCTURE');
      // 카운트 문구도 행도 없으면: 빈 목록일 수도, 구조 변경일 수도 있다 → 의심으로 표시하고 빈 목록 처리
      if (r.total === null && r.items.length === 0) return { items: [], suspect: true };
      if (n === 1) pages = r.pages || 1;
      items.push(...r.items);
    }
    return { items, suspect: false };
  }

  async function refresh(gen) {
    first = true;
    const ingL = await readList('ancmIng');
    const preL = await readList('ancmPre');
    if (ingL.suspect && preL.suspect) throw new IrisError('IRIS_STRUCTURE');
    const sel = selectItems({ ing: ingL.items, pre: preL.items });
    const prev = (cache && cache.periods) || new Map();
    const periods = new Map();
    const targets = [...sel.ing.map((x) => [x.id, 'ancmIng']), ...sel.pre.map((x) => [x.id, 'ancmPre'])];
    let fetchErrors = 0;
    let streak = 0;
    for (const [i, [id, prg]] of targets.entries()) {
      let p = null;
      if (i < maxDetails && streak < 3) { // 상세가 연속 3번 실패하면 IRIS가 내려간 것으로 보고 멈춘다
        try {
          p = parsePeriod(await get1(`${base}/contents/retrieveBsnsAncmView.do?ancmId=${id}&ancmPrg=${prg}`));
          streak = 0;
        } catch (e) {
          fetchErrors++;
          streak++;
        }
      }
      periods.set(id, p || prev.get(id) || null); // 못 읽었으면 이전에 읽은 기간을 다시 쓴다
    }
    const nulls = targets.filter(([id]) => !periods.get(id)).length;
    const degraded = fetchErrors > 0 || (targets.length > 0 && nulls > targets.length / 2);
    if (gen !== generation) return; // 이미 버려진 갱신
    const t = now();
    const { open, upcoming } = buildPayload({ ing: sel.ing, pre: sel.pre, periods, today: todayKst(t) });
    cache = { at: t, open, upcoming, periods };
    lastFailAt = null;
    stale = degraded;
    nextRefreshAt = t + (degraded ? failBackoffMs : ttlMs);
    if (degraded) log('[iris] refresh degraded: IRIS_DETAIL');
  }

  function start() {
    if (inflight) return inflight;
    if (lastFailAt !== null && now() - lastFailAt < failBackoffMs) return null;
    const gen = ++generation;
    let timer;
    const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(new IrisError('IRIS_DEADLINE')), refreshDeadlineMs); if (timer.unref) timer.unref(); });
    inflight = Promise.race([refresh(gen), deadline])
      .catch((e) => {
        if (e && e.code === 'IRIS_DEADLINE') generation++; // 멈춘 갱신의 결과는 버린다
        stale = true;
        lastFailAt = now();
        log(`[iris] refresh failed: ${(e && e.code) || 'IRIS_NETWORK'}`);
      })
      .finally(() => { clearTimeout(timer); inflight = null; });
    return inflight;
  }

  function payload() {
    const base0 = { source: 'IRIS', sourceUrl: SOURCE_URL };
    // pending: 아직 첫 갱신이 진행 중(실패 아님) → 화면은 로딩을 유지하고 잠시 뒤 다시 요청
    if (!cache) return { updatedAt: null, stale: true, error: true, pending: inflight !== null, ...base0, open: [], upcoming: [] };
    const today = todayKst(now());
    return {
      updatedAt: new Date(cache.at).toISOString(),
      stale,
      error: false,
      ...base0,
      open: cache.open.filter((x) => !x.endDate || x.endDate >= today),
      upcoming: cache.upcoming,
    };
  }

  async function get() {
    if (cache) {
      if (now() >= nextRefreshAt) start();
      return payload();
    }
    const p = start();
    if (p) {
      let timer;
      await Promise.race([p, new Promise((r) => { timer = setTimeout(r, coldWaitMs); })]);
      clearTimeout(timer);
    }
    return payload();
  }

  return { get };
}

module.exports = { IRIS_ORIGIN, SOURCE_URL, defaultFetchText, decodeEntities, detailUrl, parseList, parsePeriod, todayKst, buildPayload, createAnnouncements };


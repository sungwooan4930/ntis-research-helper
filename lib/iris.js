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

module.exports = { IRIS_ORIGIN, decodeEntities, detailUrl, parseList, parsePeriod };

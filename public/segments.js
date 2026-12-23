// segments.js - 신청서를 문단·구간으로 나누고, 고친 문단을 끼워 다시 잇는 순수 함수(브라우저와 Node 테스트 공용).
// 불변 조건: join(split(text)) === text. 글자 수는 서버와 같이 코드포인트로 센다.
(function (root) {
  'use strict';

  const LIMITS = Object.freeze({ total: 20000, paragraph: 600, section: 5000, perSection: 100, parts: 10 });
  const MAX_PARAGRAPHS = 500; // 넘으면(DOCX 표의 칸 등) 이웃한 짧은 문단을 합쳐 구간 수를 10개 이하로 유지한다
  const MERGE_CHARS = 300;
  const MIN_KEEP_RATIO = 0.6;
  const MIN_OVERLAP = 0.3; // 합성 문서에서 서로 다른 문단의 99%가 이 값 아래다
  const MIN_CLAUSE_GRAMS = 8;
  const MIN_CLAUSE_OVERLAP = 0.5;

  const LIST_ITEM = /[\r\n]+(?=[ \t]*(?:[-–•·○◦●▪■□※*▶①-⑳]|\(?(?:\d{1,2}|[가나다라마바사아자차카타파하])[.)]))/g;

  const count = (s) => { let n = 0; for (const _ of String(s)) n++; return n; };

  const LIST_NUMBER = /(?:^|[\s(])(?:\d{1,4}|[가나다라마바사아자차카타파하A-Za-z])$/; // '1.' '가.' 앞부분

  // 600자 창 안에서 자를 위치(코드 유닛): 마지막 문장 끝 → 마지막 줄 끝 → 창 끝.
  // 줄 끝을 먼저 쓰면 줄마다 끊긴 PDF 글이 문장 중간에서 잘린다.
  function cutAt(win) {
    let end = 0;
    for (const m of win.matchAll(/[.!?。]["'”’)\]]*\s+/g)) if (!LIST_NUMBER.test(win.slice(0, m.index))) end = m.index + m[0].length;
    if (end) return end;
    const nl = Math.max(win.lastIndexOf('\n'), win.lastIndexOf('\r'));
    return nl > 0 && win.slice(0, nl).trim() ? nl + 1 : win.length;
  }

  function cutLong(block) {
    const out = [];
    let rest = block;
    while (count(rest) > LIMITS.paragraph) {
      const win = Array.from(rest.slice(0, LIMITS.paragraph * 2)).slice(0, LIMITS.paragraph).join('');
      const at = cutAt(win);
      out.push(rest.slice(0, at));
      rest = rest.slice(at);
    }
    if (rest) out.push(rest);
    return out;
  }

  // 원문을 이어 붙이면 그대로인 조각들로 나눈다. 빈 줄이 문단의 경계다.
  function rawPieces(text) {
    const out = [];
    let block = '';
    for (const line of text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) || []) {
      if (line.trim()) { block += line; continue; }
      if (block) { out.push(...cutLong(block)); block = ''; }
      out.push(line);
    }
    if (block) out.push(...cutLong(block));
    return out;
  }

  function mergeShort(texts, seps) {
    const outT = [];
    const outS = [seps[0]];
    let size = 0;
    texts.forEach((t, i) => {
      const n = count(t);
      const gap = seps[i];
      const g = count(gap);
      if (outT.length && size + g + n <= MERGE_CHARS) {
        outT[outT.length - 1] += gap + t;
        outS[outS.length - 1] = seps[i + 1];
        size += g + n;
      } else {
        outT.push(t);
        outS.push(seps[i + 1]);
        size = n;
      }
    });
    return [outT, outS];
  }

  function split(text) {
    let texts = [];
    let seps = [''];
    for (const raw of rawPieces(String(text == null ? '' : text))) {
      const body = raw.trim();
      if (!body) { seps[seps.length - 1] += raw; continue; }
      const lead = raw.length - raw.trimStart().length;
      seps[seps.length - 1] += raw.slice(0, lead);
      texts.push(body);
      seps.push(raw.slice(lead + body.length));
    }
    if (texts.length > MAX_PARAGRAPHS) [texts, seps] = mergeShort(texts, seps);
    return { paragraphs: texts.map((t, i) => ({ id: i + 1, text: t })), seps };
  }

  function join(doc, revisedById = {}) {
    let out = doc.seps[0];
    doc.paragraphs.forEach((p, i) => {
      out += (Object.prototype.hasOwnProperty.call(revisedById, p.id) ? revisedById[p.id] : p.text) + doc.seps[i + 1];
    });
    return out;
  }

  function pack(paragraphs) {
    const groups = [];
    let size = 0;
    for (const p of paragraphs) {
      const n = count(p.text);
      const cur = groups[groups.length - 1];
      if (cur && size + n <= LIMITS.section && cur.length < LIMITS.perSection) { cur.push(p); size += n; } else { groups.push([p]); size = n; }
    }
    return groups.map((g, i) => ({ part: i + 1, parts: groups.length, paragraphs: g }));
  }

  // 숫자 + 바로 뒤의 자릿수 단위(조·억·만·천·백·십), %, %p, 기간(년·개월)을 한 값으로 본다. 쉼표, 전각, 단위 앞 공백 차이는 없앤다.
  // 연도(2025년)는 '2025.'처럼도 쓰므로 단위를 붙이지 않는다.
  function numbers(s) {
    const t = String(s).normalize('NFKC').replace(/(\d),(?=\d{3}(?!\d))/g, '$1');
    return Array.from(t.matchAll(/(\d+(?:\.\d+)?)(?: ?([조억만천백십]+|(?:%|퍼센트) ?(?:p|포인트)|%|퍼센트|년|개월))?/g), ([, n, u = '']) => {
      if (/^(%|퍼센트)./.test(u) && u !== '퍼센트') return `${n}%p`;
      if (u === '퍼센트') return `${n}%`;
      return u === '년' && Number(n) >= 1000 ? n : n + u;
    });
  }

  // 두 글자 조각의 집합(띄어쓰기와 문장부호는 뺀다)
  function grams(s) {
    const c = Array.from(String(s).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''));
    return new Set(c.slice(1).map((x, i) => c[i] + x));
  }

  // 원문의 두 글자 조각이 제안에 남은 비율. 낮으면 다른 문단을 고쳤거나 글을 갈아 쓴 것이다.
  function overlap(original, revised) {
    const a = grams(original);
    const b = grams(revised);
    return a.size ? Array.from(a).filter((g) => b.has(g)).length / a.size : 1;
  }

  // 제안에서 빠진 듯한 원문의 절. 문장 끝, 쉼표, 목록 항목 앞에서 나누고, 너무 짧은 절('또한,')은 우연히 걸리므로 보지 않는다.
  function droppedClauses(original, revised) {
    return String(original).replace(/([.!?。]["'”’)\]]*|,)\s+/g, '$1\u0000').replace(LIST_ITEM, '\u0000').split('\u0000')
      .map((s) => s.trim().replace(/,$/, ''))
      .filter((s) => grams(s).size >= MIN_CLAUSE_GRAMS && overlap(s, revised) < MIN_CLAUSE_OVERLAP);
  }

  const uniq = (a) => Array.from(new Set(a));

  // 문서에 없던 영어 낱말('이상을publication한다'). 소문자가 셋 이상 이어진 것만 보아 약어(SCI, IoT)와 단위(mm)는 막지 않는다.
  // 빈칸 [ … ] 안과 한글 용어 바로 뒤의 영문 병기 '감도(sensitivity)'도 정상 표기라 보지 않는다.
  function newEnglish(revised, fullText) {
    const find = (s) => (String(s).normalize('NFKC').match(/[A-Za-z]+/g) || []).filter((w) => /[a-z]{3}/.test(w));
    const seen = new Set(find(fullText).map((w) => w.toLowerCase()));
    return find(String(revised).replace(/\[[^[\]\r\n]{1,40}\]|([가-힣] ?)\([A-Za-z][A-Za-z0-9 ,.&/'-]*\)/g, '$1 ')).filter((w) => {
      const key = w.toLowerCase();
      return !seen.has(key) && seen.add(key);
    });
  }

  // 새로 생긴 대괄호 빈칸 수. [1] 같은 인용 번호와 원문에 있던 표기는 세지 않는다.
  function countBlanks(text, fullText) {
    const find = (s) => (String(s).match(/\[[^[\]\r\n]{1,40}\]/g) || []).filter((b) => /\p{L}/u.test(b));
    const known = new Set(find(fullText));
    return find(text).filter((b) => !known.has(b)).length;
  }

  function checkEdit(original, revised, fullText) {
    const warnings = [];
    const left = numbers(revised);
    const lost = [];
    for (const n of numbers(original)) {
      const i = left.indexOf(n);
      if (i < 0) lost.push(n); else left.splice(i, 1);
    }
    if (lost.length) warnings.push({ type: 'lost', values: uniq(lost) });
    const known = new Set(numbers(fullText));
    const invented = numbers(revised).filter((n) => !known.has(n));
    if (invented.length) warnings.push({ type: 'invented', values: uniq(invented) });
    const english = newEnglish(revised, fullText);
    if (english.length) warnings.push({ type: 'english', values: english });
    if (count(revised) < count(original) * MIN_KEEP_RATIO) warnings.push({ type: 'short' });
    const dropped = droppedClauses(original, revised);
    if (overlap(original, revised) < MIN_OVERLAP) warnings.push({ type: 'unrelated' });
    else if (dropped.length) warnings.push({ type: 'dropped', values: dropped });
    return { apply: warnings.length === 0, warnings, blanks: countBlanks(revised, fullText) };
  }

  // 종합 요청 본문을 한도에 맞춘다. 넘으면 모든 글을 같은 비율로 줄인다.
  function summarySections(sections, max = 6000) {
    const all = sections.flatMap((s) => [s.gist, ...s.strengths, ...s.weaknesses]);
    const total = all.reduce((n, s) => n + count(s), 0);
    if (total <= max) return sections;
    const ratio = (max - all.length) / total;
    const cut = (s) => Array.from(s).slice(0, Math.max(1, Math.floor(count(s) * ratio))).join('');
    return sections.map((s) => ({ gist: cut(s.gist), strengths: s.strengths.map(cut), weaknesses: s.weaknesses.map(cut) }));
  }

  const api = { LIMITS, count, split, join, pack, checkEdit, countBlanks, summarySections };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Segments = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

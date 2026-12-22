'use strict';

// 신청서 검토 요청(구간, 종합)의 검증, 모델 입력 만들기, 제안 정리. 상태와 로그가 없다.

const { LIMITS, count, split, pack } = require('../public/segments');

const SUMMARY_MAX_CHARS = 6000;
const RELOAD = '페이지를 새로고침한 뒤 다시 시도해 주세요.';
const MALFORMED = `요청 형식이 올바르지 않습니다. ${RELOAD}`;

class ReviewInputError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'ReviewInputError';
    this.status = status;
  }
}

const need = (ok) => { if (!ok) throw new ReviewInputError(400, MALFORMED); };
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isText = (v) => typeof v === 'string' && v.trim() !== '';
const inRange = (n, lo, hi) => Number.isInteger(n) && n >= lo && n <= hi;

function sectionText({ part, parts, paragraphs }) {
  return [`[전체 ${parts}구간 중 ${part}구간]`, ...paragraphs.map((p) => `[문단 ${p.id}] ${p.text}`)].join('\n\n');
}

function parseReviewBody(body) {
  const b = isObject(body) ? body : {};
  if (b.paragraphs === undefined) {
    // 배포 직후 옛 화면은 { content }를 보낸다
    throw new ReviewInputError(400, isText(b.content) ? RELOAD : '신청서 내용을 입력해주세요.');
  }
  need(Array.isArray(b.paragraphs) && inRange(b.paragraphs.length, 1, LIMITS.perSection));
  need(inRange(b.parts, 1, LIMITS.parts) && inRange(b.part, 1, b.parts));
  const seen = new Set();
  let total = 0;
  const paragraphs = b.paragraphs.map((p) => {
    need(isObject(p) && Number.isSafeInteger(p.id) && p.id > 0 && !seen.has(p.id) && isText(p.text));
    const n = count(p.text);
    need(n <= LIMITS.paragraph);
    seen.add(p.id);
    total += n;
    return { id: p.id, text: p.text };
  });
  if (total > LIMITS.section) throw new ReviewInputError(413, `한 번에 검토할 수 있는 분량(${LIMITS.section.toLocaleString('en-US')}자)을 넘었습니다.`);
  return { paragraphs, part: b.part, parts: b.parts, text: sectionText({ part: b.part, parts: b.parts, paragraphs }) };
}

function parseSummaryBody(body) {
  const list = isObject(body) ? body.sections : undefined;
  need(Array.isArray(list) && inRange(list.length, 1, LIMITS.parts));
  let total = 0;
  const strings = (v, max) => {
    need(Array.isArray(v) && v.length <= max && v.every(isText));
    for (const s of v) total += count(s);
    return v;
  };
  const sections = list.map((s) => {
    need(isObject(s));
    const [gist] = strings([s.gist], 1);
    return { gist, strengths: strings(s.strengths, 2), weaknesses: strings(s.weaknesses, 3) };
  });
  if (total > SUMMARY_MAX_CHARS) throw new ReviewInputError(413, '종합 의견을 만들 내용이 너무 깁니다.');
  const items = (title, a) => (a.length ? [`${title}:`, ...a.map((x) => `- ${x}`)] : []);
  const text = sections.map((s, i) => [
    `[구간 ${i + 1}]`, `요지: ${s.gist}`, ...items('강점', s.strengths), ...items('보완할 점', s.weaknesses),
  ].join('\n')).join('\n\n');
  return { sections, text };
}

const LABEL = /^\s*\[문단\s*\d+\]\s*/;
const squash = (s) => s.replace(/\s+/g, ' ').trim();

// 쓸 수 없는 제안(모르는 번호, 같은 번호의 두 번째, 원문과 같은 글)만 버린다
function cleanEdits(result, paragraphs) {
  const byId = new Map(paragraphs.map((p) => [p.id, p.text]));
  const edits = [];
  for (const e of result.edits) {
    const original = byId.get(e.id);
    if (original === undefined || edits.some((x) => x.id === e.id)) continue;
    const revised = (LABEL.test(original) ? e.revised : e.revised.replace(LABEL, '')).trim();
    if (!revised || squash(revised) === squash(original)) continue;
    edits.push({ id: e.id, reason: e.reason, revised });
  }
  return { ...result, edits };
}

// 시험 스크립트용: 글의 첫 구간을 실제 요청과 같은 모델 입력으로 만든다
function sampleReviewText(rawText) {
  return sectionText(pack(split(rawText).paragraphs)[0]);
}

module.exports = { parseReviewBody, parseSummaryBody, cleanEdits, sampleReviewText, ReviewInputError };

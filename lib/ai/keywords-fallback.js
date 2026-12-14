'use strict';

// AI를 쓸 수 없을 때의 키워드 추출(비AI 최종 대응). 단순한 한국어 인식 규칙만 사용한다.

// 긴 조사부터 비교한다.
const PARTICLES = ['에서', '으로', '하는', '하여', '한다', '하고',
  '은', '는', '이', '가', '을', '를', '의', '에', '로', '와', '과', '도', '만', '및'];
const STOPWORDS = new Set(['연구', '개발', '기술', '위한', '통한', '기반', '대한', '본', '이를', '및']);
const MIN_LEN = 2;
const MAX_LEN = 20;
const MAX_KEYWORDS = 5;

const len = (s) => [...s].length;

// 남는 부분이 2자 이상일 때만 조사를 떼어낸다(예: "평가"의 "가"는 유지). 최대 2회("연구에서도" → "연구").
function stripParticles(token) {
  let t = token;
  for (let i = 0; i < 2; i++) {
    const p = PARTICLES.find((x) => t.endsWith(x) && len(t) - len(x) >= MIN_LEN);
    if (!p) break;
    t = t.slice(0, t.length - p.length);
  }
  return t;
}

function extractKeywordsHeuristic(text) {
  if (typeof text !== 'string' || text.trim() === '') return [];
  const stats = new Map(); // token → { count, first }
  let order = 0;
  for (const raw of text.split(/[\s\p{P}\p{S}]+/u)) {
    if (!raw) continue;
    const t = stripParticles(raw);
    const n = len(t);
    if (n < MIN_LEN || n > MAX_LEN) continue;
    if (STOPWORDS.has(t) || /^\d+$/.test(t)) continue;
    const s = stats.get(t);
    if (s) s.count++;
    else stats.set(t, { count: 1, first: order++ });
  }
  return [...stats.entries()]
    .sort(([a, sa], [b, sb]) => sb.count - sa.count || len(b) - len(a) || sa.first - sb.first)
    .slice(0, MAX_KEYWORDS)
    .map(([t]) => t);
}

module.exports = { extractKeywordsHeuristic };

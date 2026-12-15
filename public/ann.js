// ann.js — 홈 공모 공고 띠의 날짜·표기 도우미 (DOM 없음, 의존성 없음). 날짜는 모두 한국 시각(KST) 기준.
'use strict';

(function (root) {
  const DAY = 864e5;

  function annToday(now) {
    return new Date(now + 9 * 3600e3).toISOString().slice(0, 10);
  }

  // 마감일 당일까지 접수 가능. 0 → 오늘 마감, 1–3 → 마감 임박. 지난 마감·날짜 없음 → null
  function annDeadline(endDate, today) {
    if (!endDate) return null;
    const n = Math.round((Date.parse(endDate + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / DAY);
    if (!Number.isFinite(n) || n < 0) return null;
    return { n, text: n === 0 ? '오늘 마감' : `D-${n}`, soon: n <= 3 };
  }

  const annMd = (d) => (d ? `${d.slice(5, 7)}.${d.slice(8, 10)}` : '');
  const annRange = (s, e) => (s && e ? `${annMd(s)} – ${annMd(e)}` : null);

  function annUpdated(iso, now) {
    const t = iso ? Date.parse(iso) : NaN;
    if (!Number.isFinite(t)) return null;
    const k = new Date(t + 9 * 3600e3);
    const hh = String(k.getUTCHours()).padStart(2, '0');
    const mm = String(k.getUTCMinutes()).padStart(2, '0');
    return { text: `${k.getUTCMonth() + 1}월 ${k.getUTCDate()}일 ${hh}:${mm} 갱신`, late: now - t > 6 * 3600e3 };
  }

  function safeIrisUrl(u) {
    return typeof u === 'string' && /^https:\/\/www\.iris\.go\.kr\//.test(u) ? u : '';
  }

  const api = { annToday, annDeadline, annMd, annRange, annUpdated, safeIrisUrl };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Ann = api;
})(typeof window !== 'undefined' ? window : globalThis);

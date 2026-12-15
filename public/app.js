// app.js - 프론트엔드 로직 (의존성 없음)
// API 계약은 그대로: GET /api/search, POST /api/search-assist {description}, POST /api/evaluate {content, allowCloud},
// POST /api/upload (multipart file), POST /api/review {content, allowCloud}. 응답 본문의 값은 모두 escape 후 표시한다.
'use strict';

const $ = (id) => document.getElementById(id);
const nf = new Intl.NumberFormat('ko-KR');

// ===== 유틸 =====
function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function safeNtisUrl(u) {
  return typeof u === 'string' && /^https:\/\/(www\.)?ntis\.go\.kr\//.test(u) ? u : '';
}
function fmtFund(v) {
  const n = Number(v);
  if (!v || !Number.isFinite(n) || n <= 0) return null;
  let short;
  if (n >= 1e8) short = `${(Math.round((n / 1e8) * 100) / 100).toLocaleString('ko-KR')}억 원`;
  else if (n >= 1e4) short = `${nf.format(Math.round(n / 1e4))}만 원`;
  else short = `${nf.format(n)}원`;
  return { short, full: `${nf.format(n)}원` };
}
function fmtPeriod(p) {
  if (!p) return '';
  const m = String(p).match(/(\d{4})-(\d{2})-\d{2}\s*~\s*(\d{4})-(\d{2})-\d{2}/);
  return m ? `${m[1]}.${m[2]} – ${m[3]}.${m[4]}` : String(p);
}
function startYear(p) { const m = String(p || '').match(/(\d{4})/); return m ? m[1] : ''; }

// fetch → { ok, status, data }. JSON이 아닌 응답(프록시 오류 등)과 네트워크 오류도 문구로 바꾼다.
async function requestJSON(url, opts = {}) {
  let res;
  try {
    res = await fetch(url, opts);
  } catch (e) {
    if (e && e.name === 'AbortError') throw e;
    return { ok: false, status: 0, data: { error: '서버에 연결하지 못했습니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.' } };
  }
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!data || typeof data !== 'object') {
    const msg = res.status === 413 ? '입력이 너무 깁니다. 내용을 줄여서 다시 시도해 주세요.'
      : res.status === 429 ? '요청이 많습니다. 잠시 후 다시 시도해 주세요.'
        : `요청을 처리하지 못했습니다 (오류 ${res.status}). 잠시 후 다시 시도해 주세요.`;
    data = { error: msg };
  }
  return { ok: res.ok, status: res.status, data };
}

// 진행 표시: 경과 시간, 오래 걸리면 안내, 취소 버튼. stop()으로 정리.
function waitPanel(container, { label, slowAfterSec, slowText, onCancel }) {
  const t0 = Date.now();
  container.setAttribute('aria-busy', 'true');
  container.innerHTML = `
    <div class="wait" role="status">
      <span class="spinner" aria-hidden="true"></span>
      <span class="wait__label">${escapeHtml(label)}</span>
      <span class="wait__time" aria-hidden="true">0초</span>
      <button type="button" class="btn btn--quiet btn--sm wait__cancel">취소</button>
    </div>
    <p class="field-hint wait__slow hidden">${escapeHtml(slowText || '')}</p>`;
  const $time = container.querySelector('.wait__time');
  const $slow = container.querySelector('.wait__slow');
  container.querySelector('.wait__cancel').addEventListener('click', onCancel);
  const iv = setInterval(() => {
    const s = Math.round((Date.now() - t0) / 1000);
    $time.textContent = `${s}초`;
    if (slowText && s >= slowAfterSec) $slow.classList.remove('hidden');
  }, 1000);
  return { stop() { clearInterval(iv); container.removeAttribute('aria-busy'); } };
}

function stateHtml({ kind = '', title, body = '', actions = '' }) {
  return `<div class="state ${kind ? `state--${kind}` : ''}" ${kind === 'error' ? 'role="alert"' : ''}>
    <p class="state__title">${escapeHtml(title)}</p>
    ${body ? `<div class="state__body">${body}</div>` : ''}
    ${actions ? `<div class="state__actions">${actions}</div>` : ''}
  </div>`;
}

let demoBannerShown = false;
function checkDemo(data) {
  if (data && data.demo && !demoBannerShown) { $('demoBanner').classList.remove('hidden'); demoBannerShown = true; }
}

function flashButton(btn, text) {
  if (!btn.dataset.label) btn.dataset.label = btn.textContent;
  btn.textContent = text;
  clearTimeout(btn._t);
  btn._t = setTimeout(() => { btn.textContent = btn.dataset.label; }, 1600);
}

// ===== 탭 =====
const tabs = Array.from(document.querySelectorAll('.tab'));
const TAB_NAMES = tabs.map((t) => t.dataset.tab);

function activateTab(name, { focusTab = false, updateHash = true } = {}) {
  if (!TAB_NAMES.includes(name)) name = 'search';
  tabs.forEach((t) => {
    const on = t.dataset.tab === name;
    t.classList.toggle('active', on);
    t.setAttribute('aria-selected', on ? 'true' : 'false');
    t.tabIndex = on ? 0 : -1;
    if (on && focusTab) t.focus();
  });
  document.querySelectorAll('.panel').forEach((p) => {
    const on = p.id === name;
    p.classList.toggle('active', on);
    p.hidden = !on;
  });
  if (updateHash) {
    const url = name === 'search' ? location.pathname + location.search : `${location.pathname}${location.search}#${name}`;
    history.replaceState(null, '', url);
  }
}
tabs.forEach((tab, i) => {
  tab.addEventListener('click', () => activateTab(tab.dataset.tab));
  tab.addEventListener('keydown', (e) => {
    let j = null;
    if (e.key === 'ArrowRight') j = (i + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') j = (i - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = tabs.length - 1;
    if (j !== null) { e.preventDefault(); activateTab(tabs[j].dataset.tab, { focusTab: true }); }
  });
});
activateTab((location.hash || '').slice(1) || 'search', { updateHash: false });
window.addEventListener('hashchange', () => activateTab((location.hash || '').slice(1) || 'search', { updateHash: false }));

// ===== 결과 복사/다운로드/인쇄 =====
function formatEvalText(d) {
  const cat = { clarity: '연구 목적의 명확성', originality: '독창성 및 차별성', feasibility: '실현 가능성', impact: '기대 효과' };
  let t = `[과제 평가 결과]\n종합 점수: ${d.totalScore ?? '-'} / 10\n요약: ${d.summary || ''}\n\n`;
  for (const k of Object.keys(cat)) t += `- ${cat[k]} (${d[k] && d[k].score != null ? d[k].score : '-'}/10): ${d[k] ? d[k].comment || '' : ''}\n`;
  t += '\n개선 제안:\n' + (d.suggestions || []).map((s, i) => `${i + 1}. ${s}`).join('\n');
  t += '\n\n※ AI 참고 결과이며 공식 NTIS 평가가 아닙니다.';
  return t;
}
function formatReviewText(d) {
  return `[신청서 검토 결과]\n강점:\n${(d.strengths || []).map((s) => `- ${s}`).join('\n')}\n약점:\n${(d.weaknesses || []).map((s) => `- ${s}`).join('\n')}\n\n종합: ${d.overallComment || ''}\n\n[수정 제안 전문]\n${d.revisedContent || ''}\n\n※ AI 참고 결과이며 공식 평가가 아닙니다.`;
}
function downloadText(filename, text) {
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; document.body.appendChild(a); a.click();
  document.body.removeChild(a); URL.revokeObjectURL(url);
}
function legacyCopy(text) {
  const ta = document.createElement('textarea');
  ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  document.body.removeChild(ta);
  return ok;
}
async function copyText(btn, text, okLabel) {
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch { ok = legacyCopy(text); }
  btn.focus({ preventScroll: true });
  flashButton(btn, ok ? (okLabel || '복사했습니다') : '복사 실패: 직접 선택해 주세요');
}
function wireResultActions(containerId, getText, filename, extra = {}) {
  $(containerId).addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    if (extra[act]) { extra[act](btn); return; }
    const text = getText();
    if (!text) return;
    if (act === 'copy') await copyText(btn, text);
    else if (act === 'download') downloadText(filename, text);
    else if (act === 'print') window.print();
  });
}
const resultActionsHtml = (extra = '') => `<div class="result-actions">${extra}<button type="button" class="btn btn--quiet btn--sm" data-act="copy">결과 복사</button><button type="button" class="btn btn--quiet btn--sm" data-act="download">텍스트로 저장</button><button type="button" class="btn btn--quiet btn--sm" data-act="print">인쇄</button></div>`;

let lastEval = null;
let lastReview = null;

// ===== 기능 1: 유사 과제 검색 =====
const SEARCH_PAGE_SIZE = 20;
let currentSearch = null;
let currentPage = 1;
let currentResults = [];
let currentTotal = 0;
let searchCtl = null;

function collectSearchOpts() {
  return {
    query: $('searchQuery').value.trim(),
    field: $('searchField').value,
    sort: $('searchSort').value,
    yearFrom: $('searchYearFrom').value.trim(),
    yearTo: $('searchYearTo').value.trim(),
    ministry: $('searchMinistry').value.trim(),
    agency: $('searchAgency').value.trim(),
  };
}
function activeFilterCount() {
  const o = collectSearchOpts();
  return ['field', 'yearFrom', 'yearTo', 'ministry', 'agency'].filter((k) => o[k] && !(k === 'field' && $('searchField').disabled)).length + (o.sort ? 1 : 0);
}
function syncFieldDisabled() {
  const hasFilter = !!($('searchMinistry').value.trim() || $('searchAgency').value.trim());
  $('searchField').disabled = hasFilter;
  $('searchFieldNote').classList.toggle('hidden', !hasFilter);
}
function syncFilterCount() {
  const n = activeFilterCount();
  $('filterCount').textContent = n ? ` · ${n}개 적용` : '';
}
['searchMinistry', 'searchAgency'].forEach((id) => $(id).addEventListener('input', syncFieldDisabled));
['searchField', 'searchSort', 'searchYearFrom', 'searchYearTo', 'searchMinistry', 'searchAgency'].forEach((id) => {
  $(id).addEventListener('input', syncFilterCount);
  $(id).addEventListener('change', syncFilterCount);
});
$('filtersReset').addEventListener('click', () => {
  ['searchField', 'searchSort'].forEach((id) => { $(id).value = ''; });
  ['searchYearFrom', 'searchYearTo', 'searchMinistry', 'searchAgency'].forEach((id) => { $(id).value = ''; });
  syncFieldDisabled(); syncFilterCount();
});
syncFieldDisabled();
syncFilterCount();

function metaCells(p) {
  const fund = fmtFund(p.govFund);
  const cell = (label, value, cls = '') => `<div class="${value ? '' : 'na-wrap'}"><dt>${label}</dt><dd class="${cls}${value ? '' : ' na'}">${value ? escapeHtml(value) : '—'}</dd></div>`;
  return [
    cell('수행기관', p.orgName),
    cell('연구책임자', p.piName),
    cell('부처', p.ministry),
    cell('기간', fmtPeriod(p.period), 'num'),
    fund
      ? `<div><dt>정부연구비</dt><dd class="num" title="${escapeHtml(fund.full)}">${escapeHtml(fund.short)}</dd></div>`
      : cell('정부연구비', '', 'num'),
  ].join('');
}
function titleHtml(p, tag = 'h3', cls = 'rrow__title') {
  const name = p.pjtName ? escapeHtml(p.pjtName) : '(과제명 없음)';
  const url = safeNtisUrl(p.detailUrl);
  return `<${tag} class="${cls}">${url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener">${name}<span class="sr-only"> (NTIS 상세, 새 창)</span></a>` : name}</${tag}>`;
}

// 검색 결과: 학술 검색 목록형(제목 우선, 메타데이터 고정 위치)
function renderListA(projects) {
  const rows = projects.map((p, i) => `
    <article class="rrow" aria-labelledby="r-title-${i}">
      ${titleHtml(p).replace('class="rrow__title"', `class="rrow__title" id="r-title-${i}"`)}
      <dl class="rrow__meta">${metaCells(p)}</dl>
      ${p.abstract ? `<p class="rrow__abstract is-clamped" id="r-abs-${i}">${escapeHtml(p.abstract)}</p>` : ''}
      <div class="rrow__foot">
        ${p.abstract ? `<button type="button" class="rrow__more" data-more="${i}" aria-expanded="false" aria-controls="r-abs-${i}">요약 전체 보기</button>` : '<span class="field-hint">요약 정보 없음</span>'}
        <span class="spacer"></span>
        ${safeNtisUrl(p.detailUrl) ? `<a class="ext" href="${escapeHtml(safeNtisUrl(p.detailUrl))}" target="_blank" rel="noopener">NTIS 상세<span class="sr-only"> (새 창)</span></a>` : ''}
        <button type="button" class="btn btn--secondary btn--sm eval-from-search" data-idx="${i}">평가로 보내기</button>
      </div>
    </article>`).join('');
  return `<div class="rlist" role="list"><div class="rlist__head" aria-hidden="true"><span>수행기관</span><span>연구책임자</span><span>부처</span><span>기간</span><span>정부연구비</span></div>${rows}</div>`;
}

function renderSearchResults(projects) {
  currentResults = projects || [];
  const $result = $('searchResult');
  if (!currentResults.length) {
    const hasFilters = activeFilterCount() > 0;
    $('searchStatus').innerHTML = '';
    $result.innerHTML = stateHtml({
      title: `‘${currentSearch.query}’에 맞는 과제가 없습니다`,
      body: `<ul><li>검색어를 더 짧고 일반적인 낱말로 바꿔 보세요.</li><li>동의어나 영문 표기도 시도해 보세요.</li>${hasFilters ? '<li>적용한 검색 조건이 결과를 좁혔을 수 있습니다.</li>' : ''}</ul>`,
      actions: `${hasFilters ? '<button type="button" class="btn btn--secondary btn--sm" data-empty="reset">조건 없이 다시 검색</button>' : ''}<button type="button" class="btn btn--quiet btn--sm" data-empty="assist">연구 내용으로 검색어 추천받기</button>`,
    });
    return;
  }
  const from = (currentPage - 1) * SEARCH_PAGE_SIZE + 1;
  const to = from + currentResults.length - 1;
  $('searchStatus').innerHTML = `
    <div class="results__summary">
      <p class="results__count">‘${escapeHtml(currentSearch.query)}’ 검색 결과 <strong>${nf.format(currentTotal)}건</strong> 중 ${nf.format(from)}–${nf.format(to)}</p>
      <label class="results__sort">정렬
        <select id="resultsSort"><option value="">관련도순</option><option value="latest">최신순</option></select>
      </label>
    </div>`;
  $('resultsSort').value = currentSearch.sort || '';
  $result.innerHTML = renderListA(currentResults);
}

function renderPagination(total, page) {
  const $pager = $('searchPagination');
  const totalPages = Math.ceil((total || 0) / SEARCH_PAGE_SIZE);
  if (totalPages <= 1) { $pager.innerHTML = ''; return; }
  const windowSize = 7;
  let start = Math.max(1, page - 3);
  const end = Math.min(totalPages, start + windowSize - 1);
  start = Math.max(1, end - windowSize + 1);
  let html = `<button type="button" class="page-btn" data-page="${page - 1}" ${page === 1 ? 'disabled' : ''} aria-label="이전 페이지">‹ 이전</button>`;
  const num = (i) => `<button type="button" class="page-btn ${i === page ? 'active' : ''}" data-page="${i}" ${i === page ? 'aria-current="page" disabled' : ''} aria-label="${i}페이지">${i}</button>`;
  const gap = '<span class="page-gap" aria-hidden="true">…</span>';
  if (start > 1) html += num(1) + (start > 2 ? gap : '');
  for (let i = start; i <= end; i++) html += num(i);
  if (end < totalPages) html += (end < totalPages - 1 ? gap : '') + num(totalPages);
  html += `<button type="button" class="page-btn" data-page="${page + 1}" ${page === totalPages ? 'disabled' : ''} aria-label="다음 페이지">다음 ›</button>`;
  $pager.innerHTML = html;
}

async function runSearch(page) {
  const $result = $('searchResult');
  const $pager = $('searchPagination');
  const $status = $('searchStatus');
  if (!currentSearch || !currentSearch.query) {
    $status.innerHTML = '';
    $result.innerHTML = stateHtml({ kind: 'error', title: '검색어를 입력해 주세요', body: '연구 키워드나 과제명을 넣고 검색을 누르세요.' });
    $pager.innerHTML = '';
    $('searchQuery').focus();
    return;
  }
  if (searchCtl) searchCtl.abort();
  const ctl = new AbortController();
  searchCtl = ctl;

  const start = (page - 1) * SEARCH_PAGE_SIZE + 1;
  const params = new URLSearchParams({ query: currentSearch.query, start: String(start) });
  ['field', 'sort', 'yearFrom', 'yearTo', 'ministry', 'agency'].forEach((k) => { if (currentSearch[k]) params.set(k, currentSearch[k]); });

  $pager.innerHTML = '';
  $result.setAttribute('aria-busy', 'true');
  $result.innerHTML = '<div class="skeleton" aria-hidden="true"><span></span><span></span><span></span></div>'.repeat(3);
  $status.innerHTML = '<div class="wait" role="status"><span class="spinner" aria-hidden="true"></span><span>NTIS에서 검색하고 있습니다…</span></div>';
  const slow = setTimeout(() => {
    if (searchCtl !== ctl) return;
    $status.innerHTML = '<div class="wait" role="status"><span class="spinner" aria-hidden="true"></span><span>NTIS 응답이 늦어지고 있습니다. 조금 더 기다리거나 취소할 수 있습니다.</span><button type="button" class="btn btn--quiet btn--sm" data-search-cancel>취소</button></div>';
  }, 5000);
  try {
    const { ok, data } = await requestJSON('/api/search?' + params.toString(), { signal: ctl.signal });
    if (!ok) throw new Error(data.error || '검색 중 오류가 발생했습니다.');
    checkDemo(data);
    currentPage = page;
    currentTotal = Number(data.total) || (data.projects || []).length;
    renderSearchResults(data.projects);
    renderPagination(currentTotal, currentPage);
    $('resultsRegion').scrollIntoView({ block: 'start', behavior: page > 1 || REDUCED_MOTION.matches ? 'auto' : 'smooth' });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      if (searchCtl === ctl) { $status.innerHTML = ''; $result.innerHTML = stateHtml({ title: '검색을 취소했습니다', actions: '<button type="button" class="btn btn--secondary btn--sm" data-retry-search>다시 검색</button>' }); }
      return;
    }
    $status.innerHTML = '';
    $result.innerHTML = stateHtml({
      kind: 'error', title: '검색하지 못했습니다',
      body: `<p>${escapeHtml(err.message || '검색 중 오류가 발생했습니다.')}</p><p>입력한 검색어와 조건은 그대로 남아 있습니다.</p>`,
      actions: '<button type="button" class="btn btn--secondary btn--sm" data-retry-search>다시 시도</button>',
    });
  } finally {
    clearTimeout(slow);
    if (searchCtl === ctl) { searchCtl = null; $result.removeAttribute('aria-busy'); }
  }
}

function startNewSearch() {
  currentSearch = collectSearchOpts();
  currentPage = 1;
  runSearch(1);
}
$('searchForm').addEventListener('submit', (e) => { e.preventDefault(); startNewSearch(); });

$('searchPagination').addEventListener('click', (e) => {
  const btn = e.target.closest('.page-btn');
  if (!btn || btn.disabled) return;
  const page = parseInt(btn.dataset.page, 10);
  if (page >= 1) runSearch(page);
});

$('resultsRegion').addEventListener('change', (e) => {
  if (e.target.id !== 'resultsSort') return;
  $('searchSort').value = e.target.value;
  syncFilterCount();
  if (currentSearch) { currentSearch.sort = e.target.value; runSearch(1); }
});

$('resultsRegion').addEventListener('click', (e) => {
  const t = e.target;
  if (t.closest('[data-search-cancel]')) { if (searchCtl) searchCtl.abort(); return; }
  if (t.closest('[data-retry-search]')) { if (currentSearch) runSearch(currentPage || 1); return; }
  const empty = t.closest('[data-empty]');
  if (empty) {
    if (empty.dataset.empty === 'reset') { $('filtersReset').click(); startNewSearch(); }
    else { $('assistBox').open = true; $('assistInput').focus(); }
    return;
  }
  const more = t.closest('[data-more]');
  if (more) {
    const abs = $(`r-abs-${more.dataset.more}`);
    const open = abs.classList.toggle('is-clamped') === false;
    more.setAttribute('aria-expanded', open ? 'true' : 'false');
    more.textContent = open ? '요약 접기' : '요약 전체 보기';
    return;
  }
  const ev = t.closest('.eval-from-search');
  if (ev) { const p = currentResults[parseInt(ev.dataset.idx, 10)]; if (p) sendToEvaluate(`「${p.pjtName || ''}」\n\n${p.abstract || ''}`.trim(), `검색 결과 「${p.pjtName || '과제'}」`); }
});

// 평가로 보내기: 내용을 채우고 평가 탭으로 이동. 자동으로 요청하지 않는다(확인 후 요청). 기존 입력은 되돌리기로 복구.
let evalUndo = null;
function sendToEvaluate(text, sourceLabel) {
  const ta = $('evalContent');
  const prev = ta.value;
  evalUndo = prev.trim() && prev !== text ? prev : null;
  ta.value = text;
  ta.dispatchEvent(new Event('input'));
  const note = $('evalImportNote');
  note.innerHTML = `${escapeHtml(sourceLabel)} 내용을 가져왔습니다. 확인한 뒤 <strong>평가 요청</strong>을 누르세요.${evalUndo ? ' <button type="button" class="link-btn" id="evalUndo">이전 입력으로 되돌리기</button>' : ''}`;
  note.classList.remove('hidden');
  activateTab('evaluate');
  window.scrollTo(0, 0);
  $('evalBtn').focus({ preventScroll: true });
}
$('evalImportNote').addEventListener('click', (e) => {
  if (e.target.id !== 'evalUndo' || evalUndo == null) return;
  $('evalContent').value = evalUndo; $('evalContent').dispatchEvent(new Event('input'));
  evalUndo = null;
  $('evalImportNote').classList.add('hidden');
  $('evalContent').focus();
});

// ===== AI 키워드 추천 =====
$('assistBtn').addEventListener('click', async () => {
  const description = $('assistInput').value.trim();
  const $chips = $('assistChips');
  if (!description) { $chips.innerHTML = '<p class="field-hint" style="color:var(--bad)">연구 내용을 한두 문장 적어 주세요.</p>'; $('assistInput').focus(); return; }
  const btn = $('assistBtn');
  btn.disabled = true; btn.setAttribute('aria-busy', 'true');
  $chips.innerHTML = '<p class="field-hint"><span class="spinner" aria-hidden="true"></span> 키워드를 고르고 있습니다…</p>';
  try {
    const { ok, data } = await requestJSON('/api/search-assist', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ description }) });
    if (!ok) throw new Error(data.error || '키워드 추천 중 오류가 발생했습니다.');
    const kws = data.keywords || [];
    $chips.innerHTML = kws.length
      ? kws.map((k) => `<button type="button" class="chip" data-kw="${escapeHtml(k)}">${escapeHtml(k)}</button>`).join('')
      : '<p class="field-hint">추천할 키워드를 찾지 못했습니다. 문장을 조금 더 구체적으로 적어 보세요.</p>';
  } catch (err) {
    $chips.innerHTML = `<p class="field-hint" style="color:var(--bad)">${escapeHtml(err.message || '키워드 추천 중 오류가 발생했습니다.')}</p>`;
  } finally { btn.disabled = false; btn.removeAttribute('aria-busy'); }
});
$('assistInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('assistBtn').click(); } });
$('assistChips').addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  $('searchQuery').value = chip.dataset.kw;
  startNewSearch();
});

// ===== 글자 수 =====
function bindCounter(textareaId, countId) {
  const ta = $(textareaId), c = $(countId);
  const max = Number(c.dataset.max) || 0;
  const upd = () => {
    const n = ta.value.length;
    c.textContent = `${nf.format(n)} / ${nf.format(max)}자`;
    c.classList.toggle('is-near', n >= max * 0.9 && n < max);
    c.classList.toggle('is-over', n >= max);
    if (n > 0) ta.removeAttribute('aria-invalid');
  };
  ta.addEventListener('input', upd); upd();
}
bindCounter('evalContent', 'evalCount');
bindCounter('reviewContent', 'reviewCount');

// ===== 예시 채우기 =====
const EVAL_SAMPLE = '본 연구는 딥러닝 기반으로 단백질-리간드 결합 친화도를 예측하여 신약 후보물질을 발굴하고, 강화학습으로 분자 구조를 최적화한다. 3년간 임상 전 단계 후보물질 5종 도출을 목표로 한다.';
const REVIEW_SAMPLE = '본 연구는 인공지능을 활용하여 의료 영상을 분석하는 시스템을 개발한다. 딥러닝으로 CT·MRI에서 병변을 자동 검출하여 진단 정확도를 높인다. 연구비 5억원, 기간 2년.';
$('evalExample').addEventListener('click', () => { const ta = $('evalContent'); ta.value = EVAL_SAMPLE; ta.dispatchEvent(new Event('input')); $('evalImportNote').classList.add('hidden'); });
$('reviewExample').addEventListener('click', () => { const ta = $('reviewContent'); ta.value = REVIEW_SAMPLE; ta.dispatchEvent(new Event('input')); });

// ===== AI 요청 공통 =====
function aiErrorHtml(data, status, retryAct) {
  const consent = data && data.code === 'LOCAL_OFF_CLOUD_CONSENT';
  const title = consent ? '운영자 AI 서버가 지금 응답하지 않습니다'
    : status === 429 ? '요청이 많아 잠시 기다려야 합니다'
      : status === 413 ? '입력이 너무 깁니다'
        : status === 504 ? '응답 시간이 초과되었습니다'
          : '요청을 처리하지 못했습니다';
  const actions = consent
    ? `<button type="button" class="btn btn--primary btn--sm" data-act="${retryAct}" data-cloud="1">외부 무료 AI 허용하고 다시 시도</button><button type="button" class="btn btn--quiet btn--sm" data-act="${retryAct}">외부 AI 없이 다시 시도</button>`
    : `<button type="button" class="btn btn--secondary btn--sm" data-act="${retryAct}">다시 시도</button>`;
  return stateHtml({ kind: 'error', title, body: `<p>${escapeHtml((data && data.error) || '잠시 후 다시 시도해 주세요.')}</p><p>입력한 내용은 그대로 남아 있습니다.</p>`, actions });
}

function setBusy(btn, busy, busyLabel) {
  if (!btn.dataset.label) btn.dataset.label = btn.textContent;
  btn.disabled = busy;
  if (busy) { btn.setAttribute('aria-busy', 'true'); btn.textContent = busyLabel; } else { btn.removeAttribute('aria-busy'); btn.textContent = btn.dataset.label; }
}

async function runAI({ url, content, allowCloud, btn, busyLabel, $result, waitLabel, slowText }) {
  const ctl = new AbortController();
  setBusy(btn, true, busyLabel);
  const w = waitPanel($result, { label: waitLabel, slowAfterSec: 25, slowText, onCancel: () => ctl.abort() });
  try {
    const { ok, status, data } = await requestJSON(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content, allowCloud }), signal: ctl.signal });
    return { ok, status, data };
  } catch (e) {
    if (e && e.name === 'AbortError') return { cancelled: true };
    return { ok: false, status: 0, data: { error: '요청 중 오류가 발생했습니다.' } };
  } finally {
    w.stop();
    setBusy(btn, false);
  }
}

function requireText(ta, $result, msg) {
  if (ta.value.trim()) return true;
  ta.setAttribute('aria-invalid', 'true');
  $result.innerHTML = stateHtml({ kind: 'error', title: msg });
  ta.focus();
  return false;
}

// ===== 기능 2: 과제 평가 =====
const CRITERIA = [
  { key: 'clarity', label: '연구 목적의 명확성' },
  { key: 'originality', label: '독창성 및 차별성' },
  { key: 'feasibility', label: '실현 가능성' },
  { key: 'impact', label: '기대 효과' },
];
function scoreOf(x) { const n = Number(x && x.score); return Number.isFinite(n) ? Math.max(0, Math.min(10, n)) : null; }

function renderEval(d) {
  const total = Number(d.totalScore);
  return `
    <div class="rhead"><h3 id="evalResultTitle" tabindex="-1">평가 결과</h3>${resultActionsHtml()}</div>
    <div class="score-summary">
      <p class="score-total"><span class="score-total__label">종합 점수</span>${Number.isFinite(total) ? escapeHtml(total) : '–'}<small>/ 10</small></p>
      <p class="prose">${escapeHtml(d.summary || '')}</p>
    </div>
    <section class="rsec" aria-labelledby="critTitle">
      <h4 class="rsec__title" id="critTitle">기준별 점수와 근거</h4>
      <div class="criteria">
        ${CRITERIA.map((c) => {
    const s = scoreOf(d[c.key]);
    return `<div class="criteria__row">
            <div class="criteria__name">${c.label}</div>
            <div class="criteria__score"><b>${s == null ? '–' : s}</b><span> / 10</span>${s == null ? '' : `<span class="meter" aria-hidden="true"><i style="width:${s * 10}%"></i></span>`}</div>
            <p class="criteria__comment">${escapeHtml((d[c.key] && d[c.key].comment) || '')}</p>
          </div>`;
  }).join('')}
      </div>
    </section>
    ${(d.suggestions || []).length ? `<section class="rsec" aria-labelledby="sugTitle"><h4 class="rsec__title" id="sugTitle">개선 제안</h4><ol class="steps">${d.suggestions.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ol></section>` : ''}
    <p class="field-hint">AI 참고 결과이며 공식 NTIS 평가가 아닙니다.</p>`;
}

async function submitEval({ forceCloud = false } = {}) {
  const ta = $('evalContent');
  const $result = $('evalResult');
  if (!requireText(ta, $result, '평가할 연구과제 내용을 입력해 주세요')) return;
  if (forceCloud) $('evalAllowCloud').checked = true;
  const r = await runAI({
    url: '/api/evaluate', content: ta.value.trim(), allowCloud: $('evalAllowCloud').checked, btn: $('evalBtn'), busyLabel: '평가 중…',
    $result, waitLabel: '연구계획서를 분석하고 있습니다…', slowText: '평소보다 오래 걸리고 있습니다. 운영자 AI 서버가 바쁘면 1분 가까이 걸릴 수 있습니다.',
  });
  if (r.cancelled) { $result.innerHTML = stateHtml({ title: '평가 요청을 취소했습니다', body: '입력한 내용은 그대로 남아 있습니다.' }); return; }
  if (!r.ok) { $result.innerHTML = aiErrorHtml(r.data, r.status, 'eval-retry'); return; }
  checkDemo(r.data);
  lastEval = r.data;
  $result.innerHTML = renderEval(r.data);
  $('evalResultTitle').focus({ preventScroll: true });
  $result.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
$('evalForm').addEventListener('submit', (e) => { e.preventDefault(); submitEval(); });
wireResultActions('evalResult', () => (lastEval ? formatEvalText(lastEval) : ''), '과제평가.txt', {
  'eval-retry': (btn) => submitEval({ forceCloud: btn.dataset.cloud === '1' }),
});

// ===== 파일 업로드 =====
const uploadArea = $('uploadArea');
const fileInput = $('fileInput');
const uploadPlaceholder = $('uploadPlaceholder');
const uploadFileInfo = $('uploadFileInfo');
const uploadFileName = $('uploadFileName');
const uploadLoading = $('uploadLoading');
let uploadedText = null;

function showUploadState(which) {
  uploadPlaceholder.classList.toggle('hidden', which !== 'idle');
  uploadFileInfo.classList.toggle('hidden', which !== 'done');
  uploadLoading.classList.toggle('hidden', which !== 'loading');
}
function uploadError(msg) {
  $('reviewResult').innerHTML = stateHtml({ kind: 'error', title: '파일을 읽지 못했습니다', body: `<p>${escapeHtml(msg)}</p>`, actions: '<button type="button" class="btn btn--secondary btn--sm" data-act="pick-file">다른 파일 선택</button>' });
}
$('uploadTrigger').addEventListener('click', () => fileInput.click());
uploadArea.addEventListener('click', (e) => { if (e.target === uploadArea) fileInput.click(); });
uploadArea.addEventListener('dragover', (e) => { e.preventDefault(); uploadArea.classList.add('dragover'); });
uploadArea.addEventListener('dragleave', () => uploadArea.classList.remove('dragover'));
uploadArea.addEventListener('drop', (e) => {
  e.preventDefault();
  uploadArea.classList.remove('dragover');
  const file = e.dataTransfer.files[0];
  if (file) handleFileUpload(file);
});
fileInput.addEventListener('change', () => { if (fileInput.files[0]) handleFileUpload(fileInput.files[0]); });
$('uploadRemove').addEventListener('click', () => {
  fileInput.value = '';
  // 업로드로 채운 내용을 그대로 두었을 때만 비운다(사용자가 고친 내용은 보존)
  if (uploadedText != null && $('reviewContent').value === uploadedText) { $('reviewContent').value = ''; $('reviewContent').dispatchEvent(new Event('input')); }
  uploadedText = null;
  showUploadState('idle');
  $('uploadTrigger').focus();
});

async function handleFileUpload(file) {
  const allowedExt = ['.pdf', '.docx', '.doc', '.txt'];
  const ext = '.' + file.name.split('.').pop().toLowerCase();
  if (!allowedExt.includes(ext)) {
    uploadError(ext === '.hwp' ? '한컴(HWP) 파일은 직접 읽을 수 없습니다. PDF나 DOCX로 바꿔서 올려 주세요.' : '지원하지 않는 형식입니다. PDF, DOCX, TXT 파일을 올려 주세요.');
    fileInput.value = '';
    return;
  }
  if (file.size > 10 * 1024 * 1024) { uploadError('파일이 10 MB보다 큽니다. 내용을 나누거나 용량을 줄여서 올려 주세요.'); fileInput.value = ''; return; }
  showUploadState('loading');
  const formData = new FormData();
  formData.append('file', file);
  const { ok, data } = await requestJSON('/api/upload', { method: 'POST', body: formData });
  if (!ok) {
    showUploadState('idle');
    uploadError(data.error || '파일 처리 중 오류가 발생했습니다.');
    fileInput.value = '';
    return;
  }
  $('reviewContent').value = data.text;
  $('reviewContent').dispatchEvent(new Event('input'));
  uploadedText = data.text;
  uploadFileName.textContent = `${file.name} · ${nf.format(data.length)}자 읽음`;
  showUploadState('done');
  if ($('reviewResult').querySelector('.state--error')) $('reviewResult').innerHTML = '';
}

// ===== 기능 3: 신청서 평가·수정 =====
function renderReview(d, original) {
  const revised = d.revisedContent || '';
  const ops = typeof diffWords === 'function' ? diffWords(original, revised) : null;
  // 화면마다 보이는 조각만 남기고, 공백만 사이에 둔 같은 종류의 변경은 하나로 묶는다(스크린리더 표시가 단어마다 끊기지 않게)
  const view = (keep) => {
    const vis = (ops || []).filter((o) => o.type === 'eq' || keep[o.type]);
    const out = [];
    for (let k = 0; k < vis.length; k++) {
      const o = vis[k];
      const last = out[out.length - 1];
      if (o.type === 'eq' && !o.text.trim() && last && last.type !== 'eq' && vis[k + 1] && vis[k + 1].type === last.type) { last.text += o.text; continue; }
      if (last && last.type === o.type) last.text += o.text; else out.push({ type: o.type, text: o.text });
    }
    return out;
  };
  const side = (o, keep) => {
    const t = escapeHtml(o.text);
    if (o.type === 'eq') return t;
    if (o.type === 'del' && keep.del) return `<del class="diff-del"><span class="sr-only">[삭제 시작]</span>${t}<span class="sr-only">[삭제 끝]</span></del>`;
    if (o.type === 'add' && keep.add) return `<ins class="diff-add"><span class="sr-only">[추가 시작]</span>${t}<span class="sr-only">[추가 끝]</span></ins>`;
    return '';
  };
  const render = (keep, fallback) => (ops ? view(keep).map((o) => side(o, keep)).join('') : escapeHtml(fallback));
  const origHtml = render({ del: true }, original);
  const revHtml = render({ add: true }, revised);
  const mergedHtml = render({ del: true, add: true }, revised);
  // 바뀐 곳 = 공백만 사이에 둔 연속 변경을 하나로 묶은 덩어리 수
  let hunks = 0, adds = 0, dels = 0, cur = null;
  for (const o of ops || []) {
    if (o.type === 'eq') { if (o.text.trim()) cur = null; continue; }
    if (!o.text.trim()) continue;
    if (!cur) { cur = { add: false, del: false }; hunks++; }
    if (o.type === 'add' && !cur.add) { cur.add = true; adds++; }
    if (o.type === 'del' && !cur.del) { cur.del = true; dels++; }
  }
  return `
    <div class="rhead"><h3 id="reviewResultTitle" tabindex="-1">검토 결과</h3>${resultActionsHtml()}</div>
    <section class="rsec sw" aria-label="강점과 약점">
      <div class="sw__col sw__col--good"><h4>강점</h4><ul>${(d.strengths || []).map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ul></div>
      <div class="sw__col sw__col--bad"><h4>보완할 점</h4><ul>${(d.weaknesses || []).map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ul></div>
    </section>
    ${d.overallComment ? `<section class="rsec"><h4 class="rsec__title">종합 의견</h4><p class="prose">${escapeHtml(d.overallComment)}</p></section>` : ''}
    <section class="rsec compare" aria-labelledby="cmpTitle">
      <div class="compare__bar">
        <div>
          <h4 class="rsec__title" id="cmpTitle" style="margin-bottom:var(--s1)">원문과 수정 제안 비교</h4>
          <p class="compare__legend"><span>바뀐 곳 ${hunks}곳</span><span><ins>추가</ins> ${adds}곳</span><span><del>삭제</del> ${dels}곳</span></p>
        </div>
        <div class="result-actions">
          <button type="button" class="btn btn--primary btn--sm" data-act="copy-revised">수정본 전체 복사</button>
          <button type="button" class="btn btn--secondary btn--sm" data-act="reeval">수정본으로 평가하기</button>
        </div>
      </div>
      <div class="compare__views" role="group" aria-label="보기 방식">
        <button type="button" data-view="merged" aria-pressed="true">변경 표시</button>
        <button type="button" data-view="rev" aria-pressed="false">수정본</button>
        <button type="button" data-view="orig" aria-pressed="false">원문</button>
      </div>
      <div class="compare__cols" data-view="merged" style="margin-top:var(--s3)">
        <div class="compare__col compare__col--orig"><header><h4>원문</h4></header><pre class="diff-pre">${origHtml}</pre></div>
        <div class="compare__col compare__col--rev"><header><h4>수정 제안</h4><span class="field-hint">복사하면 표시 없이 수정본만 복사됩니다</span></header><pre class="diff-pre">${revHtml}</pre></div>
        <div class="compare__col compare__col--merged"><header><h4>변경 표시</h4></header><pre class="diff-pre">${mergedHtml}</pre></div>
      </div>
    </section>
    <p class="field-hint">AI 참고 결과이며 공식 평가가 아닙니다. 제출 전에 사실관계와 수치를 직접 확인하세요.</p>`;
}

let lastReviewOriginal = '';
async function submitReview({ forceCloud = false } = {}) {
  const ta = $('reviewContent');
  const $result = $('reviewResult');
  if (!requireText(ta, $result, '신청서 내용을 입력하거나 파일을 올려 주세요')) return;
  if (forceCloud) $('reviewAllowCloud').checked = true;
  const content = ta.value.trim();
  const r = await runAI({
    url: '/api/review', content, allowCloud: $('reviewAllowCloud').checked, btn: $('reviewBtn'), busyLabel: '검토 중…',
    $result, waitLabel: '신청서를 검토하고 수정안을 쓰고 있습니다…', slowText: '수정본까지 작성하느라 시간이 걸립니다. 운영자 AI 서버가 바쁘면 1분 가까이 걸릴 수 있습니다.',
  });
  if (r.cancelled) { $result.innerHTML = stateHtml({ title: '검토 요청을 취소했습니다', body: '입력한 내용은 그대로 남아 있습니다.' }); return; }
  if (!r.ok) { $result.innerHTML = aiErrorHtml(r.data, r.status, 'review-retry'); return; }
  checkDemo(r.data);
  lastReview = r.data;
  lastReviewOriginal = content;
  $result.innerHTML = renderReview(r.data, content);
  $('reviewResultTitle').focus({ preventScroll: true });
  $result.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
$('reviewForm').addEventListener('submit', (e) => { e.preventDefault(); submitReview(); });
wireResultActions('reviewResult', () => (lastReview ? formatReviewText(lastReview) : ''), '신청서검토.txt', {
  'review-retry': (btn) => submitReview({ forceCloud: btn.dataset.cloud === '1' }),
  'copy-revised': (btn) => { if (lastReview) copyText(btn, lastReview.revisedContent || '', '수정본을 복사했습니다'); },
  reeval: () => { if (lastReview) sendToEvaluate(lastReview.revisedContent || '', '신청서 수정본'); },
  'pick-file': () => fileInput.click(),
});
$('reviewResult').addEventListener('click', (e) => {
  const v = e.target.closest('.compare__views button');
  if (!v) return;
  const cols = $('reviewResult').querySelector('.compare__cols');
  cols.dataset.view = v.dataset.view;
  $('reviewResult').querySelectorAll('.compare__views button').forEach((b) => b.setAttribute('aria-pressed', b === v ? 'true' : 'false'));
});

// ===== 홈: 공모 공고 띠 (GET /api/announcements, 데이터는 IRIS 공개 목록) =====
const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)');
let MOTION = !REDUCED_MOTION.matches && 'IntersectionObserver' in window;
if (MOTION) document.documentElement.classList.add('js-motion');
// 보는 도중 "동작 줄이기"를 켜면 남은 등장 효과와 숫자 세기를 바로 멈추고 모두 최종 상태로 보여 준다
REDUCED_MOTION.addEventListener('change', (e) => {
  if (!e.matches || !MOTION) return;
  MOTION = false;
  if (revealIO) revealIO.disconnect();
  document.querySelectorAll('.reveal').forEach((el) => el.classList.add('is-in'));
  document.querySelectorAll('[data-count]').forEach((el) => { el.textContent = 'D-' + el.dataset.count; });
  document.documentElement.classList.remove('js-motion');
});

let revealIO = null;
function observeReveal(els) {
  if (!MOTION) return;
  if (!revealIO) {
    revealIO = new IntersectionObserver((entries) => {
      entries.forEach((en) => {
        if (!en.isIntersecting && en.boundingClientRect.bottom > 0) return; // 이미 지나간(위쪽) 요소는 바로 보이게
        en.target.classList.add('is-in');
        revealIO.unobserve(en.target);
        en.target.querySelectorAll('[data-count]').forEach(countUp);
      });
    }, { rootMargin: '0px 0px -8% 0px' });
  }
  els.forEach((el) => revealIO.observe(el));
}
function countUp(el) {
  const to = Number(el.dataset.count);
  if (!MOTION || !(to > 0)) return;
  const dur = Math.min(600, 200 + to * 20);
  const t0 = performance.now();
  const step = (t) => {
    const p = Math.min(1, (t - t0) / dur);
    if (!MOTION) { el.textContent = 'D-' + to; return; }
    el.textContent = 'D-' + Math.round(to * (1 - Math.pow(1 - p, 3)));
    if (p < 1) requestAnimationFrame(step);
  };
  el.textContent = 'D-0';
  requestAnimationFrame(step);
}
observeReveal(Array.from(document.querySelectorAll('.hero .reveal')));

const ann = { data: null, view: 'open' };
const $annTrack = $('annTrack');
const annTabs = [$('annTabOpen'), $('annTabUpcoming')];

function annCard(x, kind, today, i) {
  const url = Ann.safeIrisUrl(x.url);
  if (!url) return '';
  const org = [x.ministry, x.agency].filter(Boolean).map(escapeHtml).join(' · ');
  const range = Ann.annRange(x.startDate, x.endDate);
  let when = '';
  if (kind === 'open') {
    const d = Ann.annDeadline(x.endDate, today);
    if (d) {
      when = d.n === 0
        ? '<span class="ann-card__big ann-card__big--sm">오늘 마감</span>'
        : `<span class="ann-card__big" data-count="${d.n}">${d.text}</span>`;
      if (d.soon) when += '<span class="ann-card__soon">마감 임박</span>';
    } else {
      when = '<span class="ann-card__big ann-card__big--sm">접수 중</span>';
    }
  } else {
    when = x.startDate
      ? `<span class="ann-card__big ann-card__big--sm">${escapeHtml(Ann.annMd(x.startDate))} 시작</span>`
      : '<span class="ann-card__big ann-card__big--sm">일정 미정</span>';
  }
  const dates = range
    ? `<span>접수 ${escapeHtml(range)}</span>`
    : `<span>${x.postedAt ? '공고 ' + escapeHtml(Ann.annMd(x.postedAt)) : '접수기간은 원문 확인'}</span>`;
  return `<li class="ann-card reveal" style="--i:${Math.min(i, 6)}">
    <a class="ann-card__link" href="${escapeHtml(url)}" target="_blank" rel="noopener">
      <span class="ann-card__top"><span class="ann-tag ${kind === 'open' ? 'ann-tag--open' : 'ann-tag--pre'}">${kind === 'open' ? '접수 중' : '접수 예정'}</span><span class="ann-card__type">${escapeHtml(x.type || '')}</span></span>
      <span class="ann-card__when">${when}</span>
      <span class="ann-card__title">${escapeHtml(x.title)}</span>
      <span class="ann-card__org">${org}</span>
      <span class="ann-card__dates">${dates}<span aria-hidden="true">IRIS ↗</span></span>
      <span class="sr-only">(IRIS 원문, 새 창)</span>
    </a>
  </li>`;
}

function annIrisLink(text) {
  const src = (ann.data && Ann.safeIrisUrl(ann.data.sourceUrl)) || 'https://www.iris.go.kr/contents/retrieveBsnsAncmBtinSituListView.do';
  return `<a href="${escapeHtml(src)}" target="_blank" rel="noopener">${text}<span class="sr-only"> (새 창)</span></a>`;
}

function renderAnn() {
  const d = ann.data;
  const $panel = $('annPanel');
  $panel.setAttribute('aria-busy', 'false');
  $panel.setAttribute('aria-labelledby', ann.view === 'open' ? 'annTabOpen' : 'annTabUpcoming');
  const usable = (arr) => (Array.isArray(arr) ? arr : []).filter((x) => x && Ann.safeIrisUrl(x.url));
  const open = usable(d && d.open);
  const upcoming = usable(d && d.upcoming);
  const failed = !d || d.error;
  $('annCountOpen').textContent = failed ? '' : String(open.length);
  $('annCountUpcoming').textContent = failed ? '' : String(upcoming.length);

  const upd = d && Ann.annUpdated(d.updatedAt, Date.now());
  $('annMeta').innerHTML = failed
    ? annIrisLink('IRIS에서 전체 공고 보기 ↗')
    : `IRIS 기준 · ${escapeHtml(upd ? upd.text : '')}${upd && upd.late ? ' · <span class="ann__late">갱신 지연</span>' : ''} · ${annIrisLink('전체 보기 ↗')}`;

  const today = Ann.annToday(Date.now());
  const list = ann.view === 'open' ? open : upcoming;
  let html;
  if (failed) {
    html = `<li class="ann__state"><strong>공고를 불러오지 못했습니다</strong>IRIS 응답을 받지 못했습니다. ${annIrisLink('IRIS에서 직접 확인하기 ↗')}</li>`;
  } else if (!list.length) {
    html = `<li class="ann__state"><strong>${ann.view === 'open' ? '지금 접수 중인 공모가 없습니다' : '접수 예정인 공모가 없습니다'}</strong>${annIrisLink('IRIS 사업공고 바로가기 ↗')}</li>`;
  } else {
    html = list.map((x, i) => annCard(x, ann.view, today, i)).join('');
  }
  $annTrack.innerHTML = html;
  $annTrack.scrollLeft = 0;
  if (!MOTION) $annTrack.querySelectorAll('.reveal').forEach((el) => el.classList.add('is-in'));
  else observeReveal(Array.from($annTrack.querySelectorAll('.reveal')));
  updateAnnArrows();
}

function selectAnnTab(view, focus) {
  ann.view = view;
  annTabs.forEach((t) => {
    const on = t.dataset.ann === view;
    t.setAttribute('aria-selected', on ? 'true' : 'false');
    t.tabIndex = on ? 0 : -1;
    if (on && focus) t.focus();
  });
  if (ann.data !== null) renderAnn();
}
annTabs.forEach((t, i) => {
  t.addEventListener('click', () => selectAnnTab(t.dataset.ann));
  t.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const j = e.key === 'Home' ? 0 : e.key === 'End' ? 1 : 1 - i;
    selectAnnTab(annTabs[j].dataset.ann, true);
  });
});

// 띠 이동: 좌우 버튼, 마우스 끌기, 세로 휠 → 가로 (끝에 닿으면 페이지 스크롤로 넘김)
function updateAnnArrows() {
  const max = $annTrack.scrollWidth - $annTrack.clientWidth;
  $('annPrev').disabled = $annTrack.scrollLeft <= 2;
  $('annNext').disabled = $annTrack.scrollLeft >= max - 2;
}
function scrollAnn(dir) {
  $annTrack.scrollBy({ left: dir * Math.max(240, $annTrack.clientWidth * 0.85), behavior: REDUCED_MOTION.matches ? 'auto' : 'smooth' });
}
$('annPrev').addEventListener('click', () => scrollAnn(-1));
$('annNext').addEventListener('click', () => scrollAnn(1));
$annTrack.addEventListener('scroll', updateAnnArrows, { passive: true });
window.addEventListener('resize', updateAnnArrows);
$annTrack.addEventListener('wheel', (e) => {
  if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || e.ctrlKey) return;
  const max = $annTrack.scrollWidth - $annTrack.clientWidth;
  if (max <= 0) return;
  if ((e.deltaY < 0 && $annTrack.scrollLeft <= 0) || (e.deltaY > 0 && $annTrack.scrollLeft >= max - 1)) return;
  e.preventDefault();
  $annTrack.scrollLeft += e.deltaY;
}, { passive: false });
(function enableDrag() {
  let down = null;
  let moved = false;
  $annTrack.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    down = { x: e.clientX, left: $annTrack.scrollLeft, id: e.pointerId };
    moved = false;
  });
  $annTrack.addEventListener('pointermove', (e) => {
    if (!down || e.pointerId !== down.id) return;
    const dx = e.clientX - down.x;
    if (!moved && Math.abs(dx) > 6) {
      moved = true;
      $annTrack.classList.add('is-dragging');
      $annTrack.setPointerCapture(e.pointerId);
    }
    if (moved) $annTrack.scrollLeft = down.left - dx;
  });
  const end = () => {
    if (!down) return;
    down = null;
    if (moved) requestAnimationFrame(() => $annTrack.classList.remove('is-dragging'));
  };
  $annTrack.addEventListener('pointerup', end);
  $annTrack.addEventListener('pointercancel', end);
  $annTrack.addEventListener('click', (e) => { if (moved) { e.preventDefault(); moved = false; } }, true);
})();

// 서버가 잠에서 깬 직후에는 첫 갱신이 끝나지 않아 pending이 온다 → 로딩 카드를 유지하고 4초 간격으로 최대 6번 다시 묻는다
async function loadAnnouncements(attempt = 0) {
  let data = null;
  try {
    const r = await requestJSON('/api/announcements', attempt > 0 ? { cache: 'no-store' } : {});
    data = r.ok && r.data && Array.isArray(r.data.open) ? r.data : null;
  } catch (e) {
    data = null;
  }
  if (data && data.pending && attempt < 6) {
    setTimeout(() => loadAnnouncements(attempt + 1), 4000);
    return;
  }
  ann.data = data || { error: true, open: [], upcoming: [] };
  renderAnn();
}
loadAnnouncements();

// 노드 테스트용 (브라우저에서는 무시)
if (typeof module !== 'undefined' && module.exports) module.exports = { escapeHtml, fmtFund, fmtPeriod, safeNtisUrl };

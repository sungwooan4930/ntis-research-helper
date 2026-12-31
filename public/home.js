// home.js - 홈: 유사 과제 검색, 검색어 추천, 공모 공고. 공통 도구는 common.js에 있다.
// API: GET /api/search, POST /api/search-assist {description}, GET /api/announcements
// 이 페이지에는 광고 스크립트가 있다. 신청서나 연구과제 본문을 입력받는 화면은 proposal.html에 둔다.
'use strict';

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
  if (ev) { const p = currentResults[parseInt(ev.dataset.idx, 10)]; if (p) openEvaluate(`「${p.pjtName || ''}」\n\n${p.abstract || ''}`.trim(), `검색 결과 「${p.pjtName || '과제'}」`); }
});

// 평가로 보내기: 광고가 없는 평가 화면으로 옮긴다. 공개된 NTIS 과제 정보만 이렇게 넘긴다(받는 쪽은 proposal.js).
function openEvaluate(text, label) {
  try { sessionStorage.setItem('ntis:eval-import', JSON.stringify({ text, label })); } catch { /* 저장소를 못 쓰면 빈 화면으로 연다 */ }
  location.href = '/proposal.html#evaluate';
}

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

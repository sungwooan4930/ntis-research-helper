// review.js - 신청서 평가·수정 화면. 진행은 review-run.js, 문단 계산은 segments.js, 공통 도구는 common.js와 proposal.js에 있다.
// 모델이 만든 글은 모두 escapeHtml을 거쳐 표시한다.
'use strict';

const REVIEW_ERROR_TITLES = { failures: '두 구간이 연달아 실패해 멈췄습니다', rate: '무료 AI의 요청 한도에 도달해 멈췄습니다', cancelled: '검토를 멈췄습니다' };
const PENDING_TITLE = '아직 검토하지 않은 구간이 있습니다';

let reviewRun = null; // 화면에 보이는 검토 한 건
let reviewCtl = null; // 진행 중이면 AbortController
let reviewView = 'edits'; // edits | full

// ===== 글 조각 =====
// 받침이 있으면 '이', 없으면 '가' (숫자와 %는 읽는 소리 기준)
function subjectJosa(s) {
  const c = String(s).slice(-1);
  if (/[가-힣]/.test(c)) return (c.charCodeAt(0) - 0xac00) % 28 ? '이' : '가';
  return /[013678]/.test(c) ? '이' : '가';
}
function warningText(w) {
  if (w.type === 'short') return '내용이 줄었습니다.';
  if (w.type === 'unrelated') return '원문과 내용이 많이 다릅니다.';
  if (w.type === 'dropped') {
    const shown = w.values.slice(0, 2).map((v) => { const c = Array.from(v.replace(/[.。]$/, '')); return `"${c.length > 40 ? c.slice(0, 40).join('') + '…' : c.join('')}"`; });
    return `원문의 내용이 빠진 것 같습니다: ${shown.join(', ')}${w.values.length > 2 ? ` 외 ${w.values.length - 2}곳` : ''}.`;
  }
  if (w.type === 'english') return `원문에 없는 영어 낱말이 섞였습니다: ${w.values.map((v) => `"${v}"`).join(', ')}.`;
  const list = w.values.map((v) => `"${v}"`).join(', ') + subjectJosa(w.values[w.values.length - 1]);
  return w.type === 'lost' ? `원문의 ${list} 빠졌습니다.` : `원문에 없는 수치 ${list} 있습니다.`;
}

// 원문(삭제 표시) 또는 제안(추가 표시)의 HTML. 공백만 사이에 둔 같은 변경은 하나로 묶는다(스크린리더가 단어마다 끊기지 않게).
function diffSideHtml(ops, changed) {
  const vis = ops.filter((o) => o.type === 'eq' || o.type === changed);
  const out = [];
  vis.forEach((o, k) => {
    const last = out[out.length - 1];
    const next = vis[k + 1];
    if (last && (last.type === o.type || (o.type === 'eq' && !o.text.trim() && next && next.type === changed && last.type === changed))) last.text += o.text;
    else out.push({ ...o });
  });
  const tag = changed === 'del' ? ['del', 'diff-del', '삭제'] : ['ins', 'diff-add', '추가'];
  return out.map((o) => (o.type === 'eq' ? escapeHtml(o.text)
    : `<${tag[0]} class="${tag[1]}"><span class="sr-only">[${tag[2]} 시작]</span>${escapeHtml(o.text)}<span class="sr-only">[${tag[2]} 끝]</span></${tag[0]}>`)).join('');
}

function editCardHtml(e) {
  const ops = diffWords(e.original, e.revised);
  const warns = e.check.warnings.map(warningText).join(' ');
  return `
    <article class="edit ${e.applied ? '' : 'edit--off'}" aria-label="문단 ${e.id} 수정 제안">
      <header class="edit__head">
        <p><strong>문단 ${e.id}</strong> · 이유: ${escapeHtml(e.reason)}</p>
        ${e.check.blanks ? `<span class="edit__tag">채울 빈칸 ${e.check.blanks}곳</span>` : ''}
      </header>
      ${warns ? `<p class="notice notice--warn edit__warn"><span aria-hidden="true">⚠ </span>${escapeHtml(warns)}${e.applied ? '' : ' 자동으로 적용하지 않았습니다.'}</p>` : ''}
      <div class="edit__cols">
        <div><h5>원문</h5><p class="diff-pre">${diffSideHtml(ops, 'del')}</p></div>
        <div><h5>제안</h5><p class="diff-pre">${diffSideHtml(ops, 'add')}</p></div>
      </div>
      <button type="button" class="btn ${e.applied ? 'btn--quiet' : 'btn--secondary'} btn--sm" data-act="toggle-edit" data-id="${e.id}" aria-pressed="${e.applied}">${e.applied ? '✓ 적용됨 · 원문으로 되돌리기' : '이 제안 적용하기'}</button>
    </article>`;
}

function fullTextHtml(run) {
  const applied = new Map(run.edits.filter((e) => e.applied).map((e) => [e.id, e]));
  let html = escapeHtml(run.doc.seps[0]);
  run.doc.paragraphs.forEach((p, i) => {
    const e = applied.get(p.id);
    html += (e ? diffSideHtml(diffWords(e.original, e.revised), 'add') : escapeHtml(p.text)) + escapeHtml(run.doc.seps[i + 1]);
  });
  return `<div class="edit"><pre class="diff-pre">${html}</pre></div>`;
}

// ===== 결과 =====
function opinionHtml(run, busy) {
  const done = run.sections.filter((s) => s.status === 'done').length;
  const d = run.summary || ReviewRun.localSummary(run);
  const col = (cls, title, list) => (list.length ? `<div class="sw__col sw__col--${cls}"><h4>${title}</h4><ul>${list.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ul></div>` : '');
  const cols = col('good', '강점', d.strengths) + col('bad', '보완할 점', d.weaknesses);
  const redo = busy ? '' : ' <button type="button" class="link-btn" data-act="summary">종합 의견 다시 만들기</button>';
  let note = '';
  if (run.summaryStatus === 'failed') note = `종합 의견을 만들지 못해 구간별 의견을 모아 보여 드립니다.${redo}`;
  else if (run.summaryStatus === 'stale') note = `새 구간이 반영되지 않았습니다.${redo}`;
  else if (run.summary && run.summaryParts < run.sections.length) note = `${run.sections.length}구간 중 ${run.summaryParts}구간만 반영한 의견입니다.`;
  else if (!run.summary && done && !busy) note = '구간별 의견을 모은 것입니다. 종합 의견은 아직 만들지 않았습니다.';
  return `
    ${cols ? `<section class="rsec sw" aria-label="강점과 보완할 점">${cols}</section>` : ''}
    ${run.summary || note ? `<section class="rsec"><h4 class="rsec__title">종합 의견</h4>${run.summary ? `<p class="prose">${escapeHtml(run.summary.overallComment)}</p>` : ''}${run.summaryError ? `<p class="field-hint">${escapeHtml(run.summaryError)}</p>` : ''}${note ? `<p class="field-hint">${note}</p>` : ''}</section>` : ''}`;
}

function failedHtml(run, busy) {
  const failed = run.sections.filter((s) => s.status === 'failed');
  if (!failed.length) return '';
  return `<div class="notice notice--warn"><p>${failed.map((s) => s.part).join(', ')}구간은 검토하지 못해 원문을 그대로 두었습니다.</p>
    ${busy ? '' : `<div class="notice__actions">${failed.map((s) => `<button type="button" class="btn btn--secondary btn--sm" data-act="retry-part" data-part="${s.part}">${failed.length > 1 ? `${s.part}구간` : '이 구간'} 다시 시도</button>`).join('')}</div>`}</div>`;
}

function stopHtml(run) {
  const p = ReviewRun.progress(run);
  if (run.stop === 'consent') return aiErrorHtml(run.stopData, 503, 'resume');
  if (!run.stop && !p.canResume && !p.needsSummary) return '';
  const actions = [
    p.canResume ? '<button type="button" class="btn btn--primary btn--sm" data-act="resume">남은 구간 이어서 검토</button>' : '',
    p.needsSummary ? `<button type="button" class="btn btn--secondary btn--sm" data-act="summary">${p.complete ? '' : '지금까지 결과로 '}종합 의견 만들기</button>` : '',
  ].join('');
  const why = run.stop && run.stop !== 'cancelled' && run.stopData && run.stopData.error ? `<p>${escapeHtml(run.stopData.error)}</p>` : '';
  const title = run.stop ? REVIEW_ERROR_TITLES[run.stop] : p.pending ? PENDING_TITLE : '종합 의견을 아직 만들지 않았습니다';
  return stateHtml({ title, body: `${why}<p>끝난 구간의 결과는 남아 있고, 나머지는 원문 그대로입니다.</p>`, actions });
}

function reviewBodyHtml(run, busy) {
  const done = run.sections.filter((s) => s.status === 'done');
  if (!done.length) {
    if (busy) return '';
    if (run.stop === 'cancelled') return stateHtml({ title: '검토 요청을 취소했습니다', body: '입력한 내용은 그대로 남아 있습니다.' });
    const failed = run.sections.find((s) => s.status === 'failed');
    return aiErrorHtml(run.stopData || { error: failed && failed.error }, run.stop === 'consent' ? 503 : run.stop === 'rate' ? 429 : 0, 'resume');
  }
  const applied = run.edits.filter((e) => e.applied).length;
  const revised = ReviewRun.revisedText(run);
  const blanks = Segments.countBlanks(revised, run.text);
  const tooLong = Segments.count(revised) > EVAL_MAX_CHARS;
  const viewBtn = (v, label) => `<button type="button" data-act="view" data-view="${v}" aria-pressed="${reviewView === v}">${label}</button>`;
  return `
    <div class="rhead"><h3 id="reviewResultTitle" tabindex="-1">검토 결과</h3>${busy ? '' : resultActionsHtml()}</div>
    ${busy ? '' : stopHtml(run)}
    ${opinionHtml(run, busy)}
    <section class="rsec edits" aria-labelledby="editsTitle">
      <h4 class="rsec__title" id="editsTitle">${run.edits.length ? `수정 제안 ${run.edits.length}곳 · 적용 ${applied}곳 · 나머지 문단은 원문 그대로` : busy ? '아직 수정 제안이 없습니다' : ReviewRun.progress(run).complete ? '고칠 문단을 찾지 못했습니다' : '끝난 구간에서는 고칠 문단을 찾지 못했습니다'}</h4>
      ${failedHtml(run, busy)}
      ${busy ? '' : `<div class="edits__bar">
        <button type="button" class="btn btn--primary btn--sm" data-act="copy-revised">수정본 전체 복사</button>
        <button type="button" class="btn btn--secondary btn--sm" data-act="reeval" ${tooLong ? 'disabled aria-describedby="reevalHint"' : ''}>수정본으로 평가하기</button>
        <span class="views" role="group" aria-label="보기 방식">${viewBtn('edits', '제안만')}${viewBtn('full', '수정본 전체')}</span>
      </div>
      ${run.edits.length ? `<p class="field-hint">${blanks ? `채울 빈칸이 ${blanks}곳 있습니다. ` : ''}AI가 추가한 내용이 사실인지 확인하세요.</p>` : ''}
      ${tooLong ? `<p class="field-hint" id="reevalHint">수정본이 과제 평가 한도(${nf.format(EVAL_MAX_CHARS)}자)를 넘어 평가로 보낼 수 없습니다.</p>` : ''}`}
      <div class="edits__list">${!busy && reviewView === 'full' ? fullTextHtml(run) : run.edits.map(editCardHtml).join('')}</div>
    </section>
    <p class="field-hint">AI 참고 결과이며 공식 평가가 아닙니다. 제출 전에 사실관계와 수치를 직접 확인하세요.</p>`;
}

function reviewText(run) {
  const d = run.summary || ReviewRun.localSummary(run);
  const list = (a) => a.map((s) => `- ${s}`).join('\n') || '- (없음)';
  const edits = run.edits.map((e) => `- 문단 ${e.id} (${e.applied ? '적용' : '적용 안 함'}): ${e.reason}`).join('\n') || '- (없음)';
  return `[신청서 검토 결과]\n강점:\n${list(d.strengths)}\n보완할 점:\n${list(d.weaknesses)}\n\n종합: ${run.summary ? run.summary.overallComment : '(없음)'}\n\n수정 제안:\n${edits}\n\n[수정본 전체]\n${ReviewRun.revisedText(run)}\n\n※ AI 참고 결과이며 공식 평가가 아닙니다.`;
}

// 다시 그려도 키보드 위치를 잃지 않게 같은 버튼으로 초점을 돌려준다
function renderReviewBody() {
  let $body = $('reviewBody');
  if (!$body) {
    $('reviewResult').innerHTML = '<div id="reviewProgress"></div><p id="reviewSay" class="sr-only" role="status"></p><div id="reviewBody"></div>';
    $body = $('reviewBody');
  }
  const f = document.activeElement;
  const key = f && $body.contains(f) && f.dataset.act ? `[data-act="${f.dataset.act}"]${['id', 'part', 'view'].map((k) => (f.dataset[k] ? `[data-${k}="${f.dataset[k]}"]` : '')).join('')}` : null;
  $body.innerHTML = reviewBodyHtml(reviewRun, !!reviewCtl);
  if (key) ($body.querySelector(key) || $body.querySelector('#reviewResultTitle') || document.body).focus({ preventScroll: true });
}

function progressLabel(run, waitLeft) {
  if (waitLeft != null) return `요청 한도 때문에 잠시 기다립니다 · ${waitLeft}초 뒤에 이어서 진행합니다`;
  if (run.active === 'summary') return '종합 의견을 정리하고 있습니다';
  return `신청서를 검토하고 있습니다 · ${run.active || run.sections.length}/${run.sections.length} 구간`;
}

// 화면 낭독기에 알릴 한 줄
function doneMessage(run) {
  if (run.stop) return REVIEW_ERROR_TITLES[run.stop] || '';
  const p = ReviewRun.progress(run);
  if (!p.done) return '';
  if (p.pending) return `${PENDING_TITLE}.`;
  return `검토를 마쳤습니다. 수정 제안 ${run.edits.length}곳.${p.failed ? ` ${p.failed}개 구간은 검토하지 못했습니다.` : ''}`;
}

// ===== 실행 =====
async function driveReview(step) {
  const run = reviewRun;
  const ctl = new AbortController();
  reviewCtl = ctl;
  const current = () => reviewRun === run && reviewCtl === ctl;
  let waitUntil = null;
  let said = '';
  setBusy($('reviewBtn'), true, '검토 중…');
  renderReviewBody();
  const panel = waitPanel($('reviewProgress'), { label: progressLabel(run), onCancel: () => ctl.abort() });
  const label = () => {
    const $l = $('reviewProgress').querySelector('.wait__label');
    if ($l) $l.textContent = progressLabel(run, waitUntil == null ? null : Math.max(0, Math.ceil((waitUntil - Date.now()) / 1000)));
  };
  const tick = setInterval(() => { if (current() && waitUntil != null) label(); }, 500);
  const deps = {
    isCancelled: () => ctl.signal.aborted,
    // 동의는 요청할 때마다 체크박스에서 읽는다(도중에 끄면 바로 따른다)
    post: async (path, body) => {
      try {
        return await requestJSON(path, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ctl.signal,
          body: JSON.stringify({ ...body, allowCloud: ReviewRun.cloudAllowed(run, { checked: $('reviewAllowCloud').checked, text: $('reviewContent').value }) }),
        });
      } catch { return { cancelled: true }; }
    },
    sleep: (sec) => new Promise((resolve) => {
      waitUntil = Date.now() + sec * 1000;
      const end = () => { clearTimeout(t); ctl.signal.removeEventListener('abort', end); waitUntil = null; resolve(); };
      const t = setTimeout(end, sec * 1000);
      ctl.signal.addEventListener('abort', end);
    }),
    onChange: () => {
      if (!current()) return;
      label();
      const state = run.sections.map((s) => s.status).join();
      if (state !== said) { said = state; renderReviewBody(); }
    },
  };
  try {
    await step(run, deps);
  } finally {
    clearInterval(tick);
    panel.stop();
    if (current()) {
      reviewCtl = null;
      $('reviewProgress').innerHTML = '';
      setBusy($('reviewBtn'), false);
      renderReviewBody();
      $('reviewSay').textContent = doneMessage(run);
    }
  }
}

function submitReview() {
  const ta = $('reviewContent');
  const $result = $('reviewResult');
  if (reviewCtl) { reviewCtl.abort(); reviewCtl = null; setBusy($('reviewBtn'), false); }
  if (!requireText(ta, $result, '신청서 내용을 입력하거나 파일을 올려 주세요')) return;
  if (Segments.count(ta.value) > Segments.LIMITS.total) {
    $result.innerHTML = aiErrorHtml({ error: `신청서는 한 번에 ${nf.format(Segments.LIMITS.total)}자까지 검토할 수 있습니다. 나누어 검토해 주세요.` }, 413, 'review-new');
    return;
  }
  reviewRun = ReviewRun.create(ta.value, { cloud: $('reviewAllowCloud').checked });
  reviewView = 'edits';
  $result.innerHTML = '';
  driveReview(ReviewRun.advance);
  $result.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
$('reviewForm').addEventListener('submit', (e) => { e.preventDefault(); submitReview(); });

// 입력란의 글이 검토한 글과 다르면 어느 글을 보낼지 먼저 정한다. 고치기 전 글을 말없이 다시 보내지 않는다.
const sendOld = (step) => (btn) => {
  if (!reviewRun || reviewCtl) return;
  const cloud = btn.dataset.cloud === '1';
  const same = $('reviewContent').value === reviewRun.text;
  if (!same && !btn.dataset.old) {
    if (!ReviewRun.progress(reviewRun).done) {
      if (cloud) $('reviewAllowCloud').checked = true;
      submitReview();
      return;
    }
    askWhichText(btn);
    return;
  }
  if (cloud) $('reviewAllowCloud').checked = true;
  if (btn.dataset.old) reviewRun.cloudOk = true;
  driveReview(step(btn));
};
function askWhichText(btn) {
  const { act, part, cloud } = btn.dataset;
  const attrs = `${part ? ` data-part="${part}"` : ''}${cloud ? ` data-cloud="${cloud}"` : ''}`;
  $('reviewProgress').innerHTML = stateHtml({
    title: '입력한 글이 검토를 시작한 때와 다릅니다',
    body: `<p>이어서 하면 고치기 전 글을 보냅니다.${cloud || $('reviewAllowCloud').checked ? ' 외부 무료 AI로 갈 수 있습니다.' : ''} 새로 검토하면 지금 결과는 사라집니다.</p>`,
    actions: `<button type="button" class="btn btn--primary btn--sm" data-act="review-new"${attrs}>고친 글로 새로 검토</button><button type="button" class="btn btn--secondary btn--sm" data-act="${act}" data-old="1"${attrs}>고치기 전 글로 이어서 하기</button>`,
  });
  $('reviewProgress').querySelector('button').focus();
}
wireResultActions('reviewResult', () => (reviewRun ? reviewText(reviewRun) : ''), '신청서검토.txt', {
  'review-new': (btn) => { if (btn.dataset.cloud === '1') $('reviewAllowCloud').checked = true; submitReview(); },
  resume: sendOld(() => ReviewRun.advance),
  summary: sendOld(() => ReviewRun.summarize),
  'retry-part': sendOld((btn) => (run, deps) => ReviewRun.advance(run, { ...deps, only: Number(btn.dataset.part) })),
  'toggle-edit': (btn) => { ReviewRun.toggle(reviewRun, Number(btn.dataset.id)); renderReviewBody(); },
  view: (btn) => { reviewView = btn.dataset.view; renderReviewBody(); },
  'copy-revised': (btn) => copyText(btn, ReviewRun.revisedText(reviewRun), '수정본을 복사했습니다'),
  reeval: () => sendToEvaluate(ReviewRun.revisedText(reviewRun), '신청서 수정본'),
});

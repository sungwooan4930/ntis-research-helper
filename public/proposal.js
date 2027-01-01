// proposal.js - 과제 평가와 신청서 화면의 공통 부분(화면 전환, 입력, 파일 업로드). 광고가 없는 proposal.html에서만 쓴다.
// API: POST /api/evaluate {content, allowCloud}, POST /api/upload (multipart file).
// 신청서 검토(/api/review, /api/review/summary)는 review.js, 공통 도구는 common.js에 있다.
'use strict';

const EVAL_MAX_CHARS = 15000; // lib/ai/tasks.js의 evaluation 한도. 글자 수는 서버와 같이 코드포인트로 센다(Segments.count)

// ===== 화면 전환 (과제 평가 / 신청서 평가·수정) =====
// 같은 페이지 안에서 바꾸므로 두 화면의 입력과 진행 중인 검토가 그대로 남는다.
const tabs = Array.from(document.querySelectorAll('.tab[data-tab]'));

function activateTab(name, { updateHash = true } = {}) {
  if (name !== 'review') name = 'evaluate';
  delete document.documentElement.dataset.start; // start-tab.js가 첫 화면용으로 남긴 표시
  tabs.forEach((t) => {
    const on = t.dataset.tab === name;
    t.classList.toggle('active', on);
    if (on) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current');
  });
  document.querySelectorAll('.panel').forEach((p) => {
    const on = p.id === name;
    p.classList.toggle('active', on);
    p.hidden = !on;
  });
  document.title = `${name === 'review' ? '신청서 평가·수정' : '과제 평가'} · NTIS 과제 도우미`;
  if (updateHash) history.replaceState(null, '', `${location.pathname}${location.search}#${name}`);
}
tabs.forEach((tab) => tab.addEventListener('click', (e) => {
  if (e.ctrlKey || e.metaKey || e.shiftKey) return; // 새 탭으로 열기
  e.preventDefault();
  activateTab(tab.dataset.tab);
}));
activateTab((location.hash || '').slice(1), { updateHash: false });
window.addEventListener('hashchange', () => activateTab((location.hash || '').slice(1), { updateHash: false }));

// ===== 결과 복사/다운로드/인쇄 =====
function formatEvalText(d) {
  const cat = { clarity: '연구 목적의 명확성', originality: '독창성 및 차별성', feasibility: '실현 가능성', impact: '기대 효과' };
  let t = `[과제 평가 결과]\n종합 점수: ${d.totalScore ?? '-'} / 10\n요약: ${d.summary || ''}\n\n`;
  for (const k of Object.keys(cat)) t += `- ${cat[k]} (${d[k] && d[k].score != null ? d[k].score : '-'}/10): ${d[k] ? d[k].comment || '' : ''}\n`;
  t += '\n개선 제안:\n' + (d.suggestions || []).map((s, i) => `${i + 1}. ${s}`).join('\n');
  t += '\n\n※ AI 참고 결과이며 공식 NTIS 평가가 아닙니다.';
  return t;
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

// 평가로 보내기: 내용을 채우고 평가 화면으로 바꾼다. 자동으로 요청하지 않는다(확인 후 요청). 기존 입력은 되돌리기로 복구.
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

// ===== 글자 수 =====
function bindCounter(textareaId, countId) {
  const ta = $(textareaId), c = $(countId);
  const max = Number(c.dataset.max) || 0;
  const upd = () => {
    const n = Segments.count(ta.value);
    c.textContent = `${nf.format(n)} / ${nf.format(max)}자`;
    c.classList.toggle('is-near', n >= max * 0.9 && n <= max);
    c.classList.toggle('is-over', n > max);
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
  const content = ta.value.trim();
  const n = Segments.count(content);
  if (n > EVAL_MAX_CHARS) {
    $result.innerHTML = aiErrorHtml({ error: `과제 평가는 한 번에 ${nf.format(EVAL_MAX_CHARS)}자까지 할 수 있습니다(현재 ${nf.format(n)}자). 내용을 줄여 주세요.` }, 413, 'eval-retry');
    return;
  }
  if (forceCloud) $('evalAllowCloud').checked = true;
  const r = await runAI({
    url: '/api/evaluate', content, allowCloud: $('evalAllowCloud').checked, btn: $('evalBtn'), busyLabel: '평가 중…',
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
// 업로드 안내는 검토 결과와 따로 둔다(진행 중인 결과를 덮지 않게)
function uploadNote(kind, html) {
  const $n = $('uploadNote');
  $n.className = `notice notice--${kind}`;
  $n.innerHTML = html;
}
function uploadError(msg) {
  uploadNote('error', `<p><strong>파일을 읽지 못했습니다.</strong> ${escapeHtml(msg)}</p><div class="notice__actions"><button type="button" class="btn btn--secondary btn--sm" id="uploadPick">다른 파일 선택</button></div>`);
}
$('uploadNote').addEventListener('click', (e) => { if (e.target.id === 'uploadPick') fileInput.click(); });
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
  $('uploadNote').classList.add('hidden');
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
  $('uploadNote').classList.add('hidden');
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
  typed.add('reviewContent');
  uploadedText = $('reviewContent').value; // 입력창은 줄바꿈을 \n으로 바꾼다
  uploadFileName.textContent = `${file.name} · ${nf.format(data.length)}자 읽음`;
  showUploadState('done');
  if (data.truncated) uploadNote('warn', `전체 ${nf.format(data.totalLength)}자 중 앞 ${nf.format(data.length)}자만 읽었습니다. 나머지는 따로 나누어 검토해 주세요.`);
}

// ===== 홈 검색 결과에서 넘어온 과제 =====
(function importFromSearch() {
  try {
    const raw = sessionStorage.getItem('ntis:eval-import');
    if (!raw) return;
    sessionStorage.removeItem('ntis:eval-import');
    const { text, label } = JSON.parse(raw);
    if (typeof text === 'string' && text) sendToEvaluate(text, String(label || '검색 결과'));
  } catch { /* 값이 깨졌거나 저장소를 못 쓰면 빈 화면으로 둔다 */ }
})();

// ===== 떠나기 전 경고 =====
// 다른 페이지로 가면 입력과 결과가 사라진다. 홈의 광고 스크립트가 읽을 수 있어 브라우저 저장소에는 두지 않는다.
const typed = new Set(); // 직접 쓰거나 파일로 올린 입력란(예시·검색 결과는 제외)
['evalContent', 'reviewContent'].forEach((id) => $(id).addEventListener('input', (e) => {
  if (!$(id).value.trim()) typed.delete(id);
  else if (e.isTrusted) typed.add(id);
}));
window.addEventListener('beforeunload', (e) => {
  if (!typed.size) return;
  e.preventDefault();
  e.returnValue = ''; // 옛 브라우저용
});

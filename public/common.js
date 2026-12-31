// common.js - 홈(home.js)과 제안서 화면(proposal.js, review.js)이 함께 쓰는 도구 (의존성 없음)
// 응답 본문의 값은 모두 escape 후 표시한다.
'use strict';

const $ = (id) => document.getElementById(id);
const nf = new Intl.NumberFormat('ko-KR');

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// fetch → { ok, status, data, retryAfterSec }. JSON이 아닌 응답(프록시 오류 등)과 네트워크 오류도 문구로 바꾼다.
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
  return { ok: res.ok, status: res.status, data, retryAfterSec: Number(res.headers.get('Retry-After')) || undefined };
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

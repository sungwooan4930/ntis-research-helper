'use strict';

// Provider 상태 점검: 모델 존재·무료 가격·OpenRouter 무료 ZDR 엔드포인트·로컬 준비 상태.
// 모든 점검은 throw하지 않는다. 네트워크/HTTP 오류는 CHECK_FAILED이며 monitor는 이때 아무것도 바꾸지 않는다.

const GROQ_MODELS_URL = 'https://api.groq.com/openai/v1/models';
const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';
const OPENROUTER_ZDR_URL = 'https://openrouter.ai/api/v1/endpoints/zdr';
const TIMEOUT_MS = 10000;
const DEFAULT_INTERVAL_MS = 21600000; // 6시간

const isZero = (v) => v === '0' || v === 0;
const isFree = (pricing) => !!pricing && isZero(pricing.prompt) && isZero(pricing.completion);

async function getJson(fetchImpl, url, apiKey) {
  const headers = { Accept: 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const res = await fetchImpl(url, { method: 'GET', headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = await res.json();
  if (!body || !Array.isArray(body.data)) throw new Error('unexpected body');
  return body.data;
}

async function checkGroq({ apiKey, model, fetchImpl = globalThis.fetch } = {}) {
  try {
    const data = await getJson(fetchImpl, GROQ_MODELS_URL, apiKey);
    const found = data.find((m) => m && m.id === model);
    if (!found || found.active === false) return { ok: false, reason: 'MODEL_NOT_FOUND' };
    return { ok: true };
  } catch (_) {
    return { ok: false, reason: 'CHECK_FAILED' };
  }
}

async function checkOpenRouter({ apiKey, model, fetchImpl = globalThis.fetch } = {}) {
  let models;
  try {
    models = await getJson(fetchImpl, OPENROUTER_MODELS_URL, apiKey);
  } catch (_) {
    return { ok: false, free: false, zdrFree: false, reason: 'CHECK_FAILED' };
  }
  const found = models.find((m) => m && m.id === model);
  if (!found) return { ok: false, free: false, zdrFree: false, reason: 'MODEL_NOT_FOUND' };
  if (!isFree(found.pricing)) return { ok: false, free: false, zdrFree: false, reason: 'PAID_MODEL' };

  const base = String(model).replace(/:free$/, '');
  try {
    const endpoints = await getJson(fetchImpl, OPENROUTER_ZDR_URL, apiKey);
    const zdrFree = endpoints.some((e) => e && e.model_id === base && isFree(e.pricing));
    return { ok: true, free: true, zdrFree };
  } catch (_) {
    return { ok: true, free: true, zdrFree: false, zdrReason: 'CHECK_FAILED' };
  }
}

async function checkLocal(provider) {
  try {
    if (!provider || typeof provider.checkReady !== 'function') return { ok: false, reason: 'NOT_READY' };
    return (await provider.checkReady()) ? { ok: true } : { ok: false, reason: 'NOT_READY' };
  } catch (_) {
    return { ok: false, reason: 'NOT_READY' };
  }
}

/**
 * 주기 점검. 시작 즉시 1회 실행 후 intervalMs마다 반복.
 * - enabled:true descriptor만 대상. 확정 실패(MODEL_NOT_FOUND/PAID_MODEL)만 disable, CHECK_FAILED는 무시.
 * - 자신이 disable한 id만 회복 시 enable.
 * - OpenRouter zdrFree:false 또는 ZDR 점검 실패(CHECK_FAILED) → privacyVerified 강등(fail closed). 원래 값을 기억해 성공한 점검이 zdrFree:true일 때만 복원.
 * - local은 보고만 한다(차단기가 요청 실패로 따로 처리).
 * config: { groq:{apiKey,model}, openrouter:{apiKey,model} } (loadConfig 결과). model은 없으면 provider.model 사용.
 */
function startHealthMonitor({ descriptors, breaker, config = {}, intervalMs = DEFAULT_INTERVAL_MS, fetchImpl = globalThis.fetch }) {
  const results = {};
  const disabledByMonitor = new Set();
  const originalPrivacy = new Map();
  let running = null;

  function settle(id, r) {
    if (r.reason === 'MODEL_NOT_FOUND' || r.reason === 'PAID_MODEL') {
      breaker.disable(id, r.reason);
      disabledByMonitor.add(id);
    } else if (r.ok && disabledByMonitor.has(id)) {
      breaker.enable(id);
      disabledByMonitor.delete(id);
    }
  }

  async function checkOne(d) {
    const cfg = config[d.id] || {};
    const model = cfg.model || (d.provider && d.provider.model);
    if (d.id === 'groq') return checkGroq({ apiKey: cfg.apiKey, model, fetchImpl });
    if (d.id === 'openrouter') return checkOpenRouter({ apiKey: cfg.apiKey, model, fetchImpl });
    if (d.id === 'local') return checkLocal(d.provider);
    return null;
  }

  async function round() {
    for (const d of descriptors) {
      if (!d || !d.enabled) continue;
      let r;
      try {
        r = await checkOne(d);
      } catch (_) {
        r = { ok: false, reason: 'CHECK_FAILED' };
      }
      if (!r) continue;
      results[d.id] = { ...r, checkedAt: new Date().toISOString() };
      if (d.id === 'local') continue;
      settle(d.id, r);
      if (d.id === 'openrouter' && r.ok) { // ZDR 점검 실패(zdrFree:false)도 fail closed로 강등
        if (!originalPrivacy.has(d.id)) originalPrivacy.set(d.id, d.privacyVerified);
        d.privacyVerified = r.zdrFree ? originalPrivacy.get(d.id) : false;
      }
    }
  }

  function runOnce() {
    if (!running) running = round().catch(() => {}).finally(() => { running = null; });
    return running;
  }

  const firstRun = runOnce();
  const timer = setInterval(runOnce, intervalMs);
  timer.unref();

  return {
    firstRun,
    runOnce,
    stop() { clearInterval(timer); },
    lastResults() { return { ...results }; },
  };
}

module.exports = { checkGroq, checkOpenRouter, checkLocal, startHealthMonitor };

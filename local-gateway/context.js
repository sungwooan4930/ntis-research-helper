'use strict';

// 컨텍스트 기반 입력 한도: llama /props의 슬롯당 n_ctx(60초 캐시)와 /tokenize 실측으로
// "프롬프트 + 최대 출력 + 여유" 가 컨텍스트를 넘는 입력을 추론 전에 거절한다.
// /props 또는 /tokenize 실패 시에는 null을 돌려 호출자가 정적 한도만 적용하게 한다(예산 때문에 413 내지 않음).

const { TASKS } = require('../lib/ai/tasks');

const MARGIN_TOKENS = 64; // chat template 오버헤드 등 여유
const PROPS_TTL_MS = 60000;
const PROPS_FAIL_TTL_MS = 5000; // 로딩 중 실패는 짧게만 기억
const FETCH_TIMEOUT_MS = 3000;
const DEFAULT_CHARS_PER_TOKEN = 1; // 실측 전 보수적 가정(한국어 최악에 가깝게)

const countChars = (s) => [...s].length;

// 메시지 전체를 chat template 없이 system+user 결합 문자열로 근사
function joinMessages(task, text) {
  return TASKS[task].buildMessages(text).map((m) => m.content).join('\n');
}

// tokenize(content) -> Promise<number>(토큰 수). 실패 시 throw.
async function checkContextBudget({ task, text, nCtx, tokenize }) {
  const spec = TASKS[task];
  const [promptTokens, textTokens] = await Promise.all([tokenize(joinMessages(task, text)), tokenize(text)]);
  const chars = countChars(text);
  const charsPerToken = textTokens > 0 ? chars / textTokens : DEFAULT_CHARS_PER_TOKEN;
  const systemTokens = Math.max(0, promptTokens - textTokens);
  const reserve = spec.maxOutputTokens + MARGIN_TOKENS;
  const limitChars = Math.max(0, Math.floor((nCtx - reserve - systemTokens) * charsPerToken));
  return { ok: promptTokens + reserve <= nCtx, promptTokens, limitChars, charsPerToken };
}

function createContextProbe({ config, fetchImpl = fetch, now = Date.now }) {
  const origin = new URL(config.llamaBaseUrl).origin;
  const headers = { 'Content-Type': 'application/json' };
  if (config.llamaApiKey) headers.Authorization = `Bearer ${config.llamaApiKey}`;

  let cache = { value: null, at: -Infinity, ttl: 0 };
  let inflight = null;
  const ratio = {}; // 작업별 최근 실측 chars/token
  const systemTokensCache = {};

  async function fetchNCtx() {
    try {
      const res = await fetchImpl(`${origin}/props`, { method: 'GET', headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!res.ok) {
        if (res.body && typeof res.body.cancel === 'function') res.body.cancel().catch(() => {});
        return null;
      }
      const j = await res.json();
      // default_generation_settings.n_ctx 는 슬롯(요청)당 컨텍스트다(live 확인).
      const n = j && j.default_generation_settings && j.default_generation_settings.n_ctx;
      if (!(Number.isInteger(n) && n > 0)) return null;
      // 통합 KV 풀(kv_unified): 슬롯들이 n_ctx 하나를 공유하므로 동시 요청 수만큼 나눠 요청당 예산으로 삼는다.
      // total_slots 누락 시 maxConcurrent로 간주. 비통합이면 n_ctx가 이미 슬롯당 값이다.
      if (!config.kvUnified) return n;
      const slots = Number.isInteger(j.total_slots) && j.total_slots > 0 ? j.total_slots : config.maxConcurrent;
      return Math.floor(n / Math.max(1, Math.min(slots, config.maxConcurrent)));
    } catch (_) {
      return null;
    }
  }

  // 요청당 사용 가능 컨텍스트(토큰). 통합 KV면 풀을 동시 요청 수로 나눈 값.
  async function getNCtx() {
    if (now() - cache.at < cache.ttl) return cache.value;
    if (!inflight) {
      inflight = fetchNCtx().then((v) => {
        cache = { value: v, at: now(), ttl: v ? PROPS_TTL_MS : PROPS_FAIL_TTL_MS };
        return v;
      }).finally(() => { inflight = null; });
    }
    return inflight;
  }

  // 토큰 수. 어떤 이유로든 실패하면 throw.
  async function tokenize(content, signal) {
    const sig = signal ? AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS * 3)]) : AbortSignal.timeout(FETCH_TIMEOUT_MS * 3);
    const res = await fetchImpl(`${origin}/tokenize`, { method: 'POST', headers, body: JSON.stringify({ content }), signal: sig });
    if (!res.ok) {
      if (res.body && typeof res.body.cancel === 'function') res.body.cancel().catch(() => {});
      throw new Error('tokenize failed');
    }
    const j = await res.json();
    if (!j || !Array.isArray(j.tokens)) throw new Error('tokenize bad shape');
    return j.tokens.length;
  }

  // 요청 검사. 예산 판단 불가(/props·/tokenize 실패)면 null, 아니면 checkContextBudget 결과.
  async function check({ task, text, signal }) {
    const nCtx = await getNCtx();
    if (!nCtx) return null;
    try {
      const r = await checkContextBudget({ task, text, nCtx, tokenize: (c) => tokenize(c, signal) });
      ratio[task] = r.charsPerToken;
      return r;
    } catch (_) {
      return null;
    }
  }

  // /health용: 작업별 정적 한도와 컨텍스트 추정 중 작은 값.
  async function effectiveMaxChars() {
    const nCtx = await getNCtx();
    const out = {};
    for (const [name, spec] of Object.entries(TASKS)) {
      let est = Infinity;
      if (nCtx) {
        if (systemTokensCache[name] === undefined) {
          try {
            systemTokensCache[name] = await tokenize(joinMessages(name, ''));
          } catch (_) { systemTokensCache[name] = null; }
        }
        const sys = systemTokensCache[name];
        if (sys !== null) {
          est = Math.max(0, Math.floor((nCtx - spec.maxOutputTokens - MARGIN_TOKENS - sys) * (ratio[name] || DEFAULT_CHARS_PER_TOKEN)));
        }
      }
      out[name] = Math.min(config.maxInputChars[name], est);
    }
    return { nCtx, effectiveMaxChars: out };
  }

  return { getNCtx, check, effectiveMaxChars, tokenize };
}

module.exports = { checkContextBudget, createContextProbe, MARGIN_TOKENS };

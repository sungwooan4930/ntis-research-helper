'use strict';

// 환경변수 → AI 설정. env는 인자로 받는다(process.env를 직접 읽지 않음).

const PROVIDER_IDS = ['local', 'groq', 'openrouter'];
const flag = (v) => v === 'true';

function parseOrder(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return [...PROVIDER_IDS];
  const out = [];
  for (const id of String(raw).split(',').map((s) => s.trim())) {
    if (PROVIDER_IDS.includes(id) && !out.includes(id)) out.push(id);
  }
  return out;
}

function loadConfig(env = {}) {
  return {
    aiEnabled: env.AI_ENABLED !== 'false',
    order: parseOrder(env.AI_PROVIDER_ORDER),
    defaultPrivacyMode: env.AI_DEFAULT_PRIVACY_MODE || 'local_only',
    globalConcurrency: Number(env.AI_GLOBAL_CONCURRENCY) || 8,
    totalTimeoutMs: Number(env.AI_TOTAL_TIMEOUT_MS) || 90000,
    local: {
      enabled: flag(env.LOCAL_ENABLED),
      url: env.LOCAL_API_URL,
      apiKey: env.LOCAL_API_KEY,
      cfClientId: env.CF_ACCESS_CLIENT_ID,
      cfClientSecret: env.CF_ACCESS_CLIENT_SECRET,
    },
    groq: {
      enabled: flag(env.GROQ_ENABLED),
      apiKey: env.GROQ_API_KEY,
      model: env.GROQ_MODEL || 'qwen/qwen3.8-27b',
      privacyVerified: flag(env.GROQ_PRIVACY_VERIFIED),
    },
    openrouter: {
      enabled: flag(env.OPENROUTER_ENABLED),
      apiKey: env.OPENROUTER_API_KEY,
      model: env.OPENROUTER_MODEL || 'nvidia/nemotron-3.5-super-vl:free',
      privacyVerified: flag(env.OPENROUTER_PRIVACY_VERIFIED),
    },
  };
}

module.exports = { loadConfig, PROVIDER_IDS };

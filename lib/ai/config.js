'use strict';

// 환경변수 → AI 설정. env는 인자로 받는다(process.env를 직접 읽지 않음).

const PROVIDER_IDS = ['local', 'groq', 'openrouter'];
const flag = (v) => v === 'true';

// 3006c0a(main) 호환: 그 버전은 LLM_PROVIDERS(쉼표 목록, 예 'groq,openrouter')로 제공자를 켰다.
// <ID>_ENABLED가 비어 있을(미설정·빈 문자열) 때만 목록에 있는 제공자를 켠다. 명시 값('false' 등)은 그대로 따른다.
// privacyVerified는 여기서 건드리지 않는다: 평가·검토 클라우드는 여전히 allowCloud + *_PRIVACY_VERIFIED=true가 필요하다.
function legacyProviders(raw) {
  if (raw === undefined || raw === null) return [];
  return String(raw).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
}
function enabledFlag(value, id, legacy) {
  if (value === undefined || value === null || value === '') return legacy.includes(id);
  return flag(value);
}

function parseOrder(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return [...PROVIDER_IDS];
  const out = [];
  for (const id of String(raw).split(',').map((s) => s.trim())) {
    if (PROVIDER_IDS.includes(id) && !out.includes(id)) out.push(id);
  }
  return out;
}

function loadConfig(env = {}) {
  const legacy = legacyProviders(env.LLM_PROVIDERS);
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
      enabled: enabledFlag(env.GROQ_ENABLED, 'groq', legacy),
      apiKey: env.GROQ_API_KEY,
      model: env.GROQ_MODEL || 'qwen/qwen3.8-27b',
      privacyVerified: flag(env.GROQ_PRIVACY_VERIFIED),
    },
    openrouter: {
      enabled: enabledFlag(env.OPENROUTER_ENABLED, 'openrouter', legacy),
      apiKey: env.OPENROUTER_API_KEY,
      model: env.OPENROUTER_MODEL || 'nvidia/nemotron-3.5-super-vl:free',
      privacyVerified: flag(env.OPENROUTER_PRIVACY_VERIFIED),
    },
  };
}

module.exports = { loadConfig, PROVIDER_IDS };

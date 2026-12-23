'use strict';

// Provider 등록부: 무료 전용. 모든 id의 descriptor를 반환하고 선택은 routing이 한다.

const { createChatProvider } = require('./providers/chat');
const { createLocalGatewayProvider } = require('./providers/local-gateway');
const { PROVIDER_IDS } = require('./config');

const ALLOW_PAID_MODELS = false; // 환경변수로 읽지 않는다.

const GROQ_BASE_URL = 'https://api.groq.com/openai/v1';
const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
// Groq 무료 한도는 분당 입력 7,000토큰이라 15,000자 평가(7,787토큰)는 한도가 비어 있어도 거절된다.
// 10,000자는 5,311토큰이었다(실측 2026-12-23, qwen/qwen3.8-27b). 모델이나 요금제를 바꾸면 다시 잰다.
const GROQ_MAX_INPUT_CHARS = { evaluation: 10000 };
const CAPABILITIES = { evaluation: true, review: true, review_summary: true, keywords: true };

function isPaidModel(model) {
  const m = String(model || '');
  return m.startsWith('openrouter/auto') || !m.endsWith(':free');
}

function describe(id, { enabledFlag, configured, paid, privacyVerified, maxInputChars, make }) {
  let disabledReason = null;
  if (!enabledFlag) disabledReason = 'DISABLED';
  else if (!configured) disabledReason = 'NOT_CONFIGURED';
  else if (paid && !ALLOW_PAID_MODELS) disabledReason = 'PAID_MODEL';
  const enabled = disabledReason === null;
  return {
    id,
    provider: enabled ? make() : null,
    enabled,
    disabledReason,
    cost: 'free',
    privacyVerified,
    capabilities: { ...CAPABILITIES },
    ...(maxInputChars && { maxInputChars }),
  };
}

function buildRegistry(config) {
  const { local, groq, openrouter } = config;
  const byId = {
    local: describe('local', {
      enabledFlag: local.enabled,
      configured: !!(local.url && local.apiKey),
      paid: false,
      privacyVerified: true,
      make: () => createLocalGatewayProvider({
        baseUrl: local.url, apiKey: local.apiKey, cfClientId: local.cfClientId, cfClientSecret: local.cfClientSecret,
      }),
    }),
    groq: describe('groq', {
      enabledFlag: groq.enabled,
      configured: !!groq.apiKey,
      paid: false,
      privacyVerified: !!groq.privacyVerified,
      maxInputChars: GROQ_MAX_INPUT_CHARS,
      make: () => createChatProvider({
        id: 'groq', baseUrl: GROQ_BASE_URL, apiKey: groq.apiKey, model: groq.model, responseFormat: 'json_object',
      }),
    }),
    openrouter: describe('openrouter', {
      enabledFlag: openrouter.enabled,
      configured: !!openrouter.apiKey,
      paid: isPaidModel(openrouter.model),
      privacyVerified: !!openrouter.privacyVerified,
      make: () => createChatProvider({
        id: 'openrouter',
        baseUrl: OPENROUTER_BASE_URL,
        apiKey: openrouter.apiKey,
        model: openrouter.model,
        responseFormat: 'json_schema',
        // nemotron은 추론 토큰이 max_tokens를 소진해 content가 비는 문제가 있어 추론을 끈다(실측 2026-12-14).
        extraBody: { reasoning: { enabled: false } },
        providerBody: (req) => (req.privacyMode === 'cloud_allowed'
          ? { zdr: true, data_collection: 'deny', require_parameters: true }
          : { require_parameters: true }),
      }),
    }),
  };
  const ids = [...config.order, ...PROVIDER_IDS.filter((id) => !config.order.includes(id))];
  return ids.map((id) => byId[id]);
}

module.exports = { buildRegistry, ALLOW_PAID_MODELS };

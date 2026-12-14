'use strict';

// 운영자용 Provider 점검 리포트. API 키는 출력하지 않는다. 항상 종료 코드 0.
// 사용: node scripts/check-providers.js

require('dotenv').config();
const { loadConfig } = require('../lib/ai/config');
const { buildRegistry } = require('../lib/ai/registry');
const { TASKS } = require('../lib/ai/tasks');
const { validateOutput } = require('../lib/ai/validator');
const { checkGroq, checkOpenRouter, checkLocal } = require('../lib/ai/health');
const { createChatProvider } = require('../lib/ai/providers/chat');
const { createLocalGatewayProvider } = require('../lib/ai/providers/local-gateway');

const SYNTHETIC = '딥러닝 기반 의료영상 판독 보조 기술 연구';

async function synthetic(provider, timeoutMs) {
  const spec = TASKS.keywords;
  try {
    const res = await provider.generate({
      task: 'keywords', text: SYNTHETIC, messages: spec.buildMessages(SYNTHETIC), schema: spec.schema,
      maxTokens: spec.maxOutputTokens, timeoutMs, requestId: 'check-providers', privacyMode: 'local_only',
    });
    const v = validateOutput('keywords', res.output, { finishReason: res.finishReason });
    return `ok(${v.data.keywords.length} keywords)`;
  } catch (e) {
    return `error:${(e && e.code) || 'UNKNOWN'}`;
  }
}

const yn = (v) => (v === undefined || v === null ? '-' : v ? 'yes' : 'no');

async function main() {
  const config = loadConfig(process.env);
  const registry = buildRegistry(config);
  const flagOf = (id) => {
    const d = registry.find((r) => r.id === id);
    return d ? `${d.enabled}${d.disabledReason ? `(${d.disabledReason})` : ''}` : '-';
  };
  const rows = [];

  if (config.groq.apiKey) {
    const h = await checkGroq({ apiKey: config.groq.apiKey, model: config.groq.model });
    const p = createChatProvider({ id: 'groq', baseUrl: 'https://api.groq.com/openai/v1', apiKey: config.groq.apiKey, model: config.groq.model, responseFormat: 'json_object' });
    rows.push({ provider: 'groq', enabled: flagOf('groq'), model: config.groq.model, exists: yn(h.ok), free: '-', zdrFree: '-', health: h.reason || 'ok', call: await synthetic(p, 15000) });
  }
  if (config.openrouter.apiKey) {
    const h = await checkOpenRouter({ apiKey: config.openrouter.apiKey, model: config.openrouter.model });
    const exists = h.reason === 'MODEL_NOT_FOUND' ? false : h.reason === 'CHECK_FAILED' ? null : true;
    const p = createChatProvider({
      id: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', apiKey: config.openrouter.apiKey, model: config.openrouter.model, responseFormat: 'json_schema',
      providerBody: () => ({ require_parameters: true }),
      extraBody: { reasoning: { enabled: false } }, // registry.js와 동일
    });
    rows.push({ provider: 'openrouter', enabled: flagOf('openrouter'), model: config.openrouter.model, exists: yn(exists), free: yn(h.reason === 'CHECK_FAILED' ? null : h.free), zdrFree: yn(h.reason ? null : h.zdrFree), health: h.reason || h.zdrReason || 'ok', call: await synthetic(p, 30000) });
  }
  if (config.local.url) {
    const p = createLocalGatewayProvider({ baseUrl: config.local.url, apiKey: config.local.apiKey, cfClientId: config.local.cfClientId, cfClientSecret: config.local.cfClientSecret });
    const h = await checkLocal(p);
    rows.push({ provider: 'local', enabled: flagOf('local'), model: 'local', exists: '-', free: '-', zdrFree: '-', health: h.ok ? 'ready' : h.reason, call: h.ok ? await synthetic(p, 20000) : 'skipped' });
  }

  if (rows.length === 0) {
    console.log('점검할 Provider가 없습니다 (API 키 또는 LOCAL_API_URL 미설정).');
    return;
  }
  console.table(rows.map((r) => ({
    provider: r.provider, enabled: r.enabled, model: r.model, 'model exists': r.exists, free: r.free, zdrFree: r.zdrFree, health: r.health, 'synthetic call': r.call,
  })));
}

main().catch((e) => { console.log(`점검 중 오류: ${(e && e.code) || (e && e.name) || 'UNKNOWN'}`); }).finally(() => { process.exitCode = 0; });

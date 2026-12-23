'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { loadConfig } = require('../../lib/ai/config');
const { buildRegistry, ALLOW_PAID_MODELS } = require('../../lib/ai/registry');

const FULL = {
  LOCAL_ENABLED: 'true', LOCAL_API_URL: 'http://gw.local', LOCAL_API_KEY: 'k1',
  GROQ_ENABLED: 'true', GROQ_API_KEY: 'k2',
  OPENROUTER_ENABLED: 'true', OPENROUTER_API_KEY: 'k3',
};
const byId = (reg, id) => reg.find((d) => d.id === id);

test('빈 env: aiEnabled true, 모든 provider disabled', () => {
  const cfg = loadConfig({});
  assert.strictEqual(cfg.aiEnabled, true);
  assert.deepStrictEqual(cfg.order, ['local', 'groq', 'openrouter']);
  assert.strictEqual(cfg.defaultPrivacyMode, 'local_only');
  assert.strictEqual(cfg.globalConcurrency, 8);
  assert.strictEqual(cfg.totalTimeoutMs, 90000);
  assert.strictEqual(cfg.groq.model, 'qwen/qwen3.8-27b');
  assert.strictEqual(cfg.openrouter.model, 'nvidia/nemotron-3.5-super-vl:free');
  const reg = buildRegistry(cfg);
  assert.strictEqual(reg.length, 3);
  for (const d of reg) {
    assert.strictEqual(d.enabled, false);
    assert.strictEqual(d.disabledReason, 'DISABLED');
    assert.strictEqual(d.cost, 'free');
  }
});

test('AI_ENABLED=false, 불리언은 정확히 "true"만', () => {
  assert.strictEqual(loadConfig({ AI_ENABLED: 'false' }).aiEnabled, false);
  assert.strictEqual(loadConfig({ GROQ_ENABLED: 'TRUE' }).groq.enabled, false);
  assert.strictEqual(loadConfig({ GROQ_ENABLED: '1' }).groq.enabled, false);
});

test('모두 설정되면 enabled, 로컬 privacyVerified true', () => {
  const reg = buildRegistry(loadConfig(FULL));
  for (const d of reg) {
    assert.strictEqual(d.enabled, true);
    assert.strictEqual(d.disabledReason, null);
    assert.ok(d.provider && typeof d.provider.generate === 'function');
    assert.deepStrictEqual(d.capabilities, { evaluation: true, review: true, review_summary: true, keywords: true });
  }
  assert.strictEqual(byId(reg, 'local').privacyVerified, true);
  assert.strictEqual(byId(reg, 'groq').privacyVerified, false);
});

test('키 없으면 NOT_CONFIGURED', () => {
  const reg = buildRegistry(loadConfig({ LOCAL_ENABLED: 'true', GROQ_ENABLED: 'true', OPENROUTER_ENABLED: 'true' }));
  for (const d of reg) {
    assert.strictEqual(d.enabled, false);
    assert.strictEqual(d.disabledReason, 'NOT_CONFIGURED');
  }
  const r2 = buildRegistry(loadConfig({ LOCAL_ENABLED: 'true', LOCAL_API_URL: 'http://x' }));
  assert.strictEqual(byId(r2, 'local').disabledReason, 'NOT_CONFIGURED');
});

test('유료 모델은 PAID_MODEL', () => {
  assert.strictEqual(ALLOW_PAID_MODELS, false);
  for (const m of ['openai/gpt-x', 'openrouter/auto', 'openrouter/auto:free']) {
    const d = byId(buildRegistry(loadConfig({ ...FULL, OPENROUTER_MODEL: m })), 'openrouter');
    assert.strictEqual(d.enabled, false, m);
    assert.strictEqual(d.disabledReason, 'PAID_MODEL', m);
  }
});

test('우선순위: DISABLED > NOT_CONFIGURED > PAID_MODEL', () => {
  const base = { OPENROUTER_MODEL: 'openai/gpt-x' };
  assert.strictEqual(byId(buildRegistry(loadConfig(base)), 'openrouter').disabledReason, 'DISABLED');
  assert.strictEqual(byId(buildRegistry(loadConfig({ ...base, OPENROUTER_ENABLED: 'true' })), 'openrouter').disabledReason, 'NOT_CONFIGURED');
});

test('AI_PROVIDER_ORDER 반영, 미지 id 무시, 나머지는 뒤에', () => {
  const cfg = loadConfig({ AI_PROVIDER_ORDER: ' groq , gemini,local ' });
  assert.deepStrictEqual(cfg.order, ['groq', 'local']);
  assert.deepStrictEqual(buildRegistry(cfg).map((d) => d.id), ['groq', 'local', 'openrouter']);
});

test('OpenRouter providerBody: cloud_allowed는 zdr', async () => {
  const d = byId(buildRegistry(loadConfig(FULL)), 'openrouter');
  let sent;
  const orig = global.fetch;
  global.fetch = async (url, init) => {
    sent = JSON.parse(init.body);
    return { ok: true, json: async () => ({ choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] }), headers: { get: () => null } };
  };
  try {
    const mk = (privacyMode) => ({ task: 'evaluation', schema: {}, messages: [], maxTokens: 10, privacyMode });
    await d.provider.generate(mk('cloud_allowed'));
    assert.deepStrictEqual(sent.provider, { zdr: true, data_collection: 'deny', require_parameters: true });
    assert.strictEqual(sent.response_format.type, 'json_schema');
    assert.deepStrictEqual(sent.reasoning, { enabled: false }); // 최상위(provider 안이 아님)
    assert.strictEqual(sent.provider.reasoning, undefined);
    await d.provider.generate(mk('public_keywords'));
    assert.deepStrictEqual(sent.provider, { require_parameters: true });
    await byId(buildRegistry(loadConfig(FULL)), 'groq').provider.generate(mk('cloud_allowed'));
    assert.strictEqual(sent.response_format.type, 'json_object');
    assert.strictEqual(sent.provider, undefined);
    assert.strictEqual(sent.reasoning, undefined); // groq 본문에는 추가 최상위 파라미터 없음
  } finally { global.fetch = orig; }
});

// C2: 3006c0a(main)는 LLM_PROVIDERS='groq,openrouter'로 제공자를 켰다. 머지 직후 대시보드 변경 전에도 키워드가 동작해야 한다.
test('LLM_PROVIDERS 호환: *_ENABLED 미설정(undefined/빈 값) + 목록 포함 → enabled', () => {
  const env = { LLM_PROVIDERS: 'groq,openrouter', GROQ_API_KEY: 'k2', OPENROUTER_API_KEY: 'k3' };
  const cfg = loadConfig(env);
  assert.strictEqual(cfg.groq.enabled, true);
  assert.strictEqual(cfg.openrouter.enabled, true);
  assert.strictEqual(loadConfig({ ...env, GROQ_ENABLED: '' }).groq.enabled, true);
  assert.strictEqual(loadConfig({ LLM_PROVIDERS: ' Groq , OPENROUTER ' }).groq.enabled, true); // 공백·대소문자 무시
  assert.strictEqual(loadConfig({ LLM_PROVIDERS: ' Groq , OPENROUTER ' }).openrouter.enabled, true);
  assert.strictEqual(loadConfig({ LLM_PROVIDERS: 'groq' }).openrouter.enabled, false);
  assert.strictEqual(loadConfig({ LLM_PROVIDERS: 'ollama,gemini' }).groq.enabled, false);
  const reg = buildRegistry(cfg);
  assert.strictEqual(byId(reg, 'groq').enabled, true);
  assert.strictEqual(byId(reg, 'openrouter').enabled, true);
  // 개인정보 플래그는 호환 경로로 켜지지 않는다
  assert.strictEqual(byId(reg, 'groq').privacyVerified, false);
  assert.strictEqual(byId(reg, 'openrouter').privacyVerified, false);
  assert.strictEqual(byId(reg, 'local').enabled, false);
});

test('LLM_PROVIDERS 호환: 명시적 false(또는 true 아닌 값)는 목록보다 우선 → disabled', () => {
  const env = { LLM_PROVIDERS: 'groq,openrouter', GROQ_API_KEY: 'k2', OPENROUTER_API_KEY: 'k3' };
  assert.strictEqual(loadConfig({ ...env, GROQ_ENABLED: 'false' }).groq.enabled, false);
  assert.strictEqual(loadConfig({ ...env, OPENROUTER_ENABLED: 'false' }).openrouter.enabled, false);
  assert.strictEqual(loadConfig({ ...env, GROQ_ENABLED: 'TRUE' }).groq.enabled, false);
  assert.strictEqual(byId(buildRegistry(loadConfig({ ...env, GROQ_ENABLED: 'false' })), 'groq').disabledReason, 'DISABLED');
});

test('groq 평가 입력은 10,000자까지(무료 한도 분당 입력 7,000토큰, 실측 2026-12-23), 로컬은 작업 한도 그대로', () => {
  const reg = buildRegistry(loadConfig(FULL));
  assert.deepStrictEqual(byId(reg, 'groq').maxInputChars, { evaluation: 10000 });
  assert.strictEqual(byId(reg, 'local').maxInputChars, undefined);
});

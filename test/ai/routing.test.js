'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { loadConfig } = require('../../lib/ai/config');
const { buildRegistry } = require('../../lib/ai/registry');
const { privacyModeFor, selectProviders } = require('../../lib/ai/routing');

const FULL = {
  LOCAL_ENABLED: 'true', LOCAL_API_URL: 'http://gw.local', LOCAL_API_KEY: 'k1',
  GROQ_ENABLED: 'true', GROQ_API_KEY: 'k2',
  OPENROUTER_ENABLED: 'true', OPENROUTER_API_KEY: 'k3',
};
const ids = (l) => l.map((d) => d.id);

test('privacyModeFor', () => {
  assert.strictEqual(privacyModeFor('keywords', { allowCloud: false }), 'public_keywords');
  assert.strictEqual(privacyModeFor('keywords', { allowCloud: true }), 'public_keywords');
  assert.strictEqual(privacyModeFor('evaluation', { allowCloud: true }), 'cloud_allowed');
  assert.strictEqual(privacyModeFor('review', { allowCloud: false }), 'local_only');
  assert.strictEqual(privacyModeFor('review', {}), 'local_only');
  assert.strictEqual(privacyModeFor('review'), 'local_only');
});

test('local_only: 로컬만', () => {
  const reg = buildRegistry(loadConfig({ ...FULL, GROQ_PRIVACY_VERIFIED: 'true' }));
  assert.deepStrictEqual(ids(selectProviders(reg, { task: 'evaluation', privacyMode: 'local_only' })), ['local']);
});

test('cloud_allowed: 검증 안 된 클라우드 제외, 검증되면 포함', () => {
  const unv = buildRegistry(loadConfig(FULL));
  assert.deepStrictEqual(ids(selectProviders(unv, { task: 'evaluation', privacyMode: 'cloud_allowed' })), ['local']);
  const ver = buildRegistry(loadConfig({ ...FULL, GROQ_PRIVACY_VERIFIED: 'true' }));
  assert.deepStrictEqual(ids(selectProviders(ver, { task: 'evaluation', privacyMode: 'cloud_allowed' })), ['local', 'groq']);
});

test('public_keywords: enabled 전부', () => {
  const reg = buildRegistry(loadConfig(FULL));
  assert.deepStrictEqual(ids(selectProviders(reg, { task: 'keywords', privacyMode: 'public_keywords' })), ['local', 'groq', 'openrouter']);
});

test('AI_PROVIDER_ORDER 순서 반영', () => {
  const reg = buildRegistry(loadConfig({ ...FULL, AI_PROVIDER_ORDER: 'groq,local' }));
  assert.deepStrictEqual(ids(selectProviders(reg, { task: 'keywords', privacyMode: 'public_keywords' })), ['groq', 'local', 'openrouter']);
});

test('disabled 제외, privacyVerified 런타임 변경 즉시 반영', () => {
  const reg = buildRegistry(loadConfig({ ...FULL, GROQ_ENABLED: 'false', OPENROUTER_PRIVACY_VERIFIED: 'true' }));
  assert.deepStrictEqual(ids(selectProviders(reg, { task: 'evaluation', privacyMode: 'cloud_allowed' })), ['local', 'openrouter']);
  reg.find((d) => d.id === 'openrouter').privacyVerified = false;
  assert.deepStrictEqual(ids(selectProviders(reg, { task: 'evaluation', privacyMode: 'cloud_allowed' })), ['local']);
});

test('LLM_PROVIDERS 호환으로 켜진 클라우드도 개인정보 미검증이면 평가·검토 cloud_allowed에서 제외, 키워드만', () => {
  const reg = buildRegistry(loadConfig({ LLM_PROVIDERS: 'groq,openrouter', GROQ_API_KEY: 'k2', OPENROUTER_API_KEY: 'k3' }));
  for (const task of ['evaluation', 'review', 'review_summary']) {
    assert.deepStrictEqual(ids(selectProviders(reg, { task, privacyMode: 'cloud_allowed' })), [], task);
    assert.deepStrictEqual(ids(selectProviders(reg, { task, privacyMode: 'local_only' })), [], task);
  }
  assert.deepStrictEqual(ids(selectProviders(reg, { task: 'keywords', privacyMode: 'public_keywords' })), ['groq', 'openrouter']);
  // GROQ_PRIVACY_VERIFIED=true를 명시해야만 동의한 평가·검토에 groq가 들어간다
  const ver = buildRegistry(loadConfig({ LLM_PROVIDERS: 'groq,openrouter', GROQ_API_KEY: 'k2', OPENROUTER_API_KEY: 'k3', GROQ_PRIVACY_VERIFIED: 'true' }));
  assert.deepStrictEqual(ids(selectProviders(ver, { task: 'evaluation', privacyMode: 'cloud_allowed' })), ['groq']);
  assert.deepStrictEqual(ids(selectProviders(ver, { task: 'evaluation', privacyMode: 'local_only' })), []);
  assert.strictEqual(privacyModeFor('review_summary', {}), 'local_only');
  assert.strictEqual(privacyModeFor('review_summary', { allowCloud: true }), 'cloud_allowed');
  assert.deepStrictEqual(ids(selectProviders(ver, { task: 'review_summary', privacyMode: 'cloud_allowed' })), ['groq']);
  assert.deepStrictEqual(ids(selectProviders(ver, { task: 'review_summary', privacyMode: 'local_only' })), []);
});

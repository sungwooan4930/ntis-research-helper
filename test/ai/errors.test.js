const test = require('node:test');
const assert = require('node:assert');
const { AIError, POLICY, fromHttpStatus, fromFetchError } = require('../../lib/ai/errors');

const CODES = ['INPUT_INVALID', 'INPUT_TOO_LONG', 'AUTH', 'PAYMENT', 'FORBIDDEN', 'MODEL_NOT_FOUND', 'RATE_LIMITED',
  'PROVIDER_BAD_REQUEST', 'PROVIDER_ERROR', 'UNAVAILABLE', 'TIMEOUT', 'INVALID_OUTPUT', 'PRIVACY', 'OVERLOADED',
  'CANCELLED', 'ALL_FAILED', 'AI_DISABLED'];

test('AIError carries code and metadata', () => {
  const e = new AIError('AUTH', 'bad key', { status: 401, provider: 'gemini' });
  assert.ok(e instanceof Error);
  assert.strictEqual(e.code, 'AUTH');
  assert.strictEqual(e.status, 401);
  assert.strictEqual(e.provider, 'gemini');
  assert.strictEqual(e.message, 'bad key');
});

test('every code has a POLICY entry', () => {
  for (const c of CODES) {
    assert.ok(POLICY[c], c);
    assert.strictEqual(typeof POLICY[c].fallback, 'boolean');
    assert.ok(['none', 'failure', 'disable', 'cooldown'].includes(POLICY[c].breaker));
  }
});

test('HTTP status classification', () => {
  for (const [s, code] of [[401, 'AUTH'], [402, 'PAYMENT'], [403, 'FORBIDDEN'], [404, 'MODEL_NOT_FOUND']]) {
    const e = fromHttpStatus(s);
    assert.strictEqual(e.code, code);
    assert.deepStrictEqual(POLICY[code], { fallback: true, breaker: 'disable' });
    assert.strictEqual(e.status, s);
  }
  assert.strictEqual(fromHttpStatus(400).code, 'PROVIDER_BAD_REQUEST');
  assert.deepStrictEqual(POLICY.PROVIDER_BAD_REQUEST, { fallback: true, breaker: 'failure' });
  assert.strictEqual(fromHttpStatus(422).code, 'PROVIDER_BAD_REQUEST');
  assert.strictEqual(fromHttpStatus(500).code, 'PROVIDER_ERROR');
  assert.strictEqual(fromHttpStatus(501).code, 'PROVIDER_ERROR');
  assert.strictEqual(fromHttpStatus(502).code, 'UNAVAILABLE');
  assert.strictEqual(fromHttpStatus(503).code, 'UNAVAILABLE');
  assert.strictEqual(fromHttpStatus(504).code, 'TIMEOUT');
  for (const c of ['PROVIDER_ERROR', 'UNAVAILABLE', 'TIMEOUT']) {
    assert.deepStrictEqual(POLICY[c], { fallback: true, breaker: 'failure' });
  }
});

test('429 parses Retry-After', () => {
  const e = fromHttpStatus(429, { retryAfter: '7', provider: 'gemini' });
  assert.strictEqual(e.code, 'RATE_LIMITED');
  assert.strictEqual(e.retryAfterMs, 7000);
  assert.strictEqual(e.provider, 'gemini');
  assert.deepStrictEqual(POLICY.RATE_LIMITED, { fallback: true, breaker: 'cooldown' });
  assert.strictEqual(fromHttpStatus(429).retryAfterMs, undefined);
  assert.strictEqual(fromHttpStatus(429, { retryAfter: 'garbage' }).retryAfterMs, undefined);
});

test('policies for non-HTTP codes', () => {
  assert.strictEqual(POLICY.CANCELLED.fallback, false);
  assert.strictEqual(POLICY.INPUT_TOO_LONG.fallback, false);
  assert.strictEqual(POLICY.INPUT_TOO_LONG.breaker, 'none');
  assert.deepStrictEqual(POLICY.INVALID_OUTPUT, { fallback: true, breaker: 'failure' });
  assert.strictEqual(POLICY.PRIVACY.fallback, true);
  assert.strictEqual(POLICY.PRIVACY.breaker, 'none');
  assert.deepStrictEqual(POLICY.OVERLOADED, { fallback: true, breaker: 'none' });
  assert.strictEqual(POLICY.AI_DISABLED.fallback, false);
});

test('fromFetchError', () => {
  const named = (name) => Object.assign(new Error('x'), { name });
  assert.strictEqual(fromFetchError(named('TypeError')).code, 'UNAVAILABLE');
  assert.strictEqual(fromFetchError(named('AbortError')).code, 'TIMEOUT');
  assert.strictEqual(fromFetchError(named('TimeoutError'), { provider: 'p' }).provider, 'p');
  assert.strictEqual(fromFetchError(named('TimeoutError')).code, 'TIMEOUT');
  assert.strictEqual(fromFetchError(named('AbortError'), { cancelled: true }).code, 'CANCELLED');
});

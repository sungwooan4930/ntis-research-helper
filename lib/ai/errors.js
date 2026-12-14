'use strict';

// AI 호출 오류 코드, HTTP/fetch 오류 분류, 폴백·차단기 정책.

class AIError extends Error {
  constructor(code, message, { status, retryAfterMs, provider, limit } = {}) {
    super(message || code);
    this.name = 'AIError';
    this.code = code;
    if (status !== undefined) this.status = status;
    if (retryAfterMs !== undefined) this.retryAfterMs = retryAfterMs;
    if (provider !== undefined) this.provider = provider;
    if (limit !== undefined) this.limit = limit;
  }
}

// fallback: 다음 제공자로 넘어갈지 / breaker: 차단기 반응
const POLICY = {
  INPUT_INVALID: { fallback: false, breaker: 'none' },
  INPUT_TOO_LONG: { fallback: false, breaker: 'none' },
  AUTH: { fallback: true, breaker: 'disable' },
  PAYMENT: { fallback: true, breaker: 'disable' },
  FORBIDDEN: { fallback: true, breaker: 'disable' },
  MODEL_NOT_FOUND: { fallback: true, breaker: 'disable' },
  RATE_LIMITED: { fallback: true, breaker: 'cooldown' },
  PROVIDER_BAD_REQUEST: { fallback: true, breaker: 'failure' },
  PROVIDER_ERROR: { fallback: true, breaker: 'failure' },
  UNAVAILABLE: { fallback: true, breaker: 'failure' },
  TIMEOUT: { fallback: true, breaker: 'failure' },
  INVALID_OUTPUT: { fallback: true, breaker: 'failure' },
  PRIVACY: { fallback: true, breaker: 'none' },
  OVERLOADED: { fallback: true, breaker: 'none' },
  CANCELLED: { fallback: false, breaker: 'none' },
  ALL_FAILED: { fallback: false, breaker: 'none' },
  AI_DISABLED: { fallback: false, breaker: 'none' },
};

const STATUS_CODE = {
  400: 'PROVIDER_BAD_REQUEST',
  401: 'AUTH',
  402: 'PAYMENT',
  403: 'FORBIDDEN',
  404: 'MODEL_NOT_FOUND',
  429: 'RATE_LIMITED',
  500: 'PROVIDER_ERROR',
  502: 'UNAVAILABLE',
  503: 'UNAVAILABLE',
  504: 'TIMEOUT',
};

function parseRetryAfter(v) {
  if (v === undefined || v === null || v === '') return undefined;
  const s = String(v).trim();
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(parseFloat(s) * 1000);
  const t = Date.parse(s);
  if (Number.isNaN(t)) return undefined;
  return Math.max(0, t - Date.now());
}

function fromHttpStatus(status, { retryAfter, provider } = {}) {
  let code = STATUS_CODE[status];
  if (!code) code = status >= 500 ? 'PROVIDER_ERROR' : 'PROVIDER_BAD_REQUEST';
  const opts = { status, provider };
  if (code === 'RATE_LIMITED') opts.retryAfterMs = parseRetryAfter(retryAfter);
  return new AIError(code, `HTTP ${status}`, opts);
}

// cancelled: 사용자 취소로 인한 abort (호출자가 판단해 전달)
function fromFetchError(err, { provider, cancelled } = {}) {
  const name = err && err.name;
  const msg = (err && err.message) || String(err);
  if (name === 'AbortError' || name === 'TimeoutError') {
    return cancelled
      ? new AIError('CANCELLED', msg, { provider })
      : new AIError('TIMEOUT', msg, { provider });
  }
  return new AIError('UNAVAILABLE', msg, { provider });
}

module.exports = { AIError, POLICY, fromHttpStatus, fromFetchError };

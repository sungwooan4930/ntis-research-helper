'use strict';

// 로컬 Gateway(POST /v1/tasks) 클라이언트.

const { AIError, POLICY, fromHttpStatus, fromFetchError } = require('../errors');

const ID = 'local';

function createLocalGatewayProvider({ baseUrl, apiKey, cfClientId, cfClientSecret }) {
  const base = String(baseUrl).replace(/\/+$/, '');

  function authHeaders() {
    const h = { Authorization: `Bearer ${apiKey}` };
    if (cfClientId && cfClientSecret) {
      h['CF-Access-Client-Id'] = cfClientId;
      h['CF-Access-Client-Secret'] = cfClientSecret;
    }
    return h;
  }

  async function errorFromResponse(res) {
    let code;
    let limitChars;
    try {
      const j = await res.json();
      code = j && j.error && j.error.code;
      limitChars = j && j.error && j.error.limitChars;
    } catch (_) { /* 비JSON 본문 */ }
    const limit = Number.isFinite(limitChars) && limitChars >= 0 ? Math.floor(limitChars) : undefined;
    if (typeof code === 'string' && Object.prototype.hasOwnProperty.call(POLICY, code)) {
      return new AIError(code, `Gateway error ${code}`, { status: res.status, provider: ID, ...(code === 'INPUT_TOO_LONG' ? { limit } : {}) });
    }
    if (res.status === 429) return new AIError('OVERLOADED', 'HTTP 429', { status: 429, provider: ID });
    if (res.status === 413) return new AIError('INPUT_TOO_LONG', 'HTTP 413', { status: 413, provider: ID, limit });
    return fromHttpStatus(res.status, { retryAfter: res.headers.get('retry-after'), provider: ID });
  }

  async function generate(req) {
    if (req.signal && req.signal.aborted) throw new AIError('CANCELLED', 'aborted before request', { provider: ID });
    const signal = AbortSignal.any([req.signal, req.timeoutMs ? AbortSignal.timeout(req.timeoutMs) : null].filter(Boolean));
    let res;
    try {
      res = await fetch(`${base}/v1/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ requestId: req.requestId, task: req.task, input: { text: req.text }, schemaVersion: '1' }),
        signal,
      });
      if (!res.ok) throw await errorFromResponse(res);
      const data = await res.json();
      const meta = data.meta || {};
      return {
        output: data.result,
        finishReason: 'stop',
        usage: { inputTokens: meta.inputTokens, outputTokens: meta.outputTokens },
        model: meta.model,
      };
    } catch (err) {
      if (err instanceof AIError) throw err;
      throw fromFetchError(err, { provider: ID, cancelled: !!(req.signal && req.signal.aborted) });
    }
  }

  async function checkReady() {
    try {
      const res = await fetch(`${base}/ready`, { method: 'GET', headers: authHeaders(), signal: AbortSignal.timeout(3000) });
      return res.ok;
    } catch (_) {
      return false;
    }
  }

  return { id: ID, model: 'local', generate, checkReady };
}

module.exports = { createLocalGatewayProvider };

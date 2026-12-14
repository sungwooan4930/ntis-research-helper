'use strict';

// llama-server 준비 상태 확인: GET {LLAMA_BASE_URL 원점}/health (3초 타임아웃).

const READY_TIMEOUT_MS = 3000;

async function checkLlamaReady({ config, fetchImpl = fetch }) {
  try {
    const url = `${new URL(config.llamaBaseUrl).origin}/health`;
    const headers = {};
    if (config.llamaApiKey) headers.Authorization = `Bearer ${config.llamaApiKey}`;
    const res = await fetchImpl(url, { method: 'GET', headers, signal: AbortSignal.timeout(READY_TIMEOUT_MS) });
    if (res.body && typeof res.body.cancel === 'function') res.body.cancel().catch(() => {});
    return res.ok;
  } catch (_) {
    return false;
  }
}

const { createContextProbe } = require('./context');

module.exports = { createContextProbe, checkLlamaReady, READY_TIMEOUT_MS };

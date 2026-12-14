'use strict';

// AI 호출 메타데이터 로그. 화이트리스트 키의 원시값만 한 줄 JSON으로 기록한다.
// 원문·프롬프트·모델 응답·API 키·헤더는 절대 기록하지 않는다.

const LOG_KEYS = Object.freeze([
  'ts', 'requestId', 'task', 'provider', 'model', 'durationMs', 'queueMs', 'inputTokens',
  'outputTokens', 'schemaValid', 'fallback', 'status', 'errorCode', 'privacyMode',
]);

const isPrimitive = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v);

function logAIEvent(fields = {}) {
  const out = { ts: new Date().toISOString() };
  for (const k of LOG_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(fields, k)) continue;
    const v = fields[k];
    if (v === undefined || !isPrimitive(v)) continue;
    out[k] = v;
  }
  console.log(JSON.stringify(out));
}

module.exports = { logAIEvent, LOG_KEYS };

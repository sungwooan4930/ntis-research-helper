'use strict';

// llama-server 호출. 요청 본문의 어떤 필드도 전달하지 않고, 작업별 고정 파라미터만 사용한다.

const { TASKS } = require('../lib/ai/tasks');
const { AIError } = require('../lib/ai/errors');
const { validateOutput } = require('../lib/ai/validator');

// 오류 메시지는 고정 문자열만 사용한다(업스트림 본문·모델 출력 미포함).
const err = (code) => new AIError(code, code);

function buildRequestBody(task, text, config) {
  const spec = TASKS[task];
  return {
    model: config.modelAlias,
    messages: spec.buildMessages(text),
    max_tokens: spec.maxOutputTokens,
    temperature: 0.3,
    top_k: 20,
    min_p: 0.01,
    presence_penalty: 0,
    chat_template_kwargs: { enable_thinking: false },
    response_format: { type: 'json_schema', json_schema: { name: task, schema: spec.schema } },
  };
}

const finiteOrUndef = (v) => (Number.isFinite(v) ? v : undefined);

async function callLlama({ task, text, signal, config, fetchImpl = fetch }) {
  const spec = TASKS[task];
  const timeoutSignal = AbortSignal.timeout(config.taskTimeoutMs || spec.timeouts.local);
  const combined = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

  // 호출자 abort(클라이언트 연결 종료) → CANCELLED(응답 미작성), 타임아웃 → TIMEOUT, 그 외 → UNAVAILABLE
  const classify = (e) => {
    if (e instanceof AIError) return e;
    if (signal && signal.aborted) return err('CANCELLED');
    const name = e && e.name;
    if (timeoutSignal.aborted || name === 'TimeoutError' || name === 'AbortError') return err('TIMEOUT');
    return err('UNAVAILABLE');
  };

  const headers = { 'Content-Type': 'application/json' };
  if (config.llamaApiKey) headers.Authorization = `Bearer ${config.llamaApiKey}`;

  let res;
  try {
    res = await fetchImpl(`${config.llamaBaseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(buildRequestBody(task, text, config)),
      signal: combined,
    });
  } catch (e) {
    throw classify(e);
  }

  if (!res.ok) {
    if (res.body && typeof res.body.cancel === 'function') res.body.cancel().catch(() => {});
    throw err('UNAVAILABLE'); // 연결 거부·비2xx·503 로딩 중
  }

  let data;
  try {
    data = await res.json();
  } catch (e) {
    if ((signal && signal.aborted) || timeoutSignal.aborted) throw classify(e);
    throw e && e.name === 'SyntaxError' ? err('INVALID_OUTPUT') : err('UNAVAILABLE');
  }

  const choice = data && Array.isArray(data.choices) ? data.choices[0] : undefined;
  const content = choice && choice.message ? choice.message.content : undefined;
  if (typeof content !== 'string') throw err('INVALID_OUTPUT');

  const { data: result, warnings } = validateOutput(task, content, { finishReason: choice.finish_reason });
  const usage = (data && data.usage) || {};
  return {
    result,
    warnings,
    inputTokens: finiteOrUndef(usage.prompt_tokens),
    outputTokens: finiteOrUndef(usage.completion_tokens),
    model: config.modelAlias,
  };
}

const { checkContextBudget } = require('./context');

module.exports = { callLlama, buildRequestBody, checkContextBudget };

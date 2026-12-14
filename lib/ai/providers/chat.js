'use strict';

// OpenAI 호환 chat/completions 어댑터 (Groq, OpenRouter 등).

const { AIError, fromHttpStatus, fromFetchError } = require('../errors');

function createChatProvider({ id, baseUrl, apiKey, model, responseFormat, providerBody, extraBody }) {
  const base = String(baseUrl).replace(/\/+$/, '');

  async function generate(req) {
    if (req.signal && req.signal.aborted) throw new AIError('CANCELLED', 'aborted before request', { provider: id });

    const response_format = responseFormat === 'json_schema'
      ? { type: 'json_schema', json_schema: { name: req.task, strict: true, schema: req.schema } }
      : { type: 'json_object' };
    const body = {
      model,
      messages: req.messages,
      max_tokens: req.maxTokens,
      temperature: 0.3,
      response_format,
      ...(providerBody && { provider: providerBody(req) }),
      ...(extraBody && (typeof extraBody === 'function' ? extraBody(req) : extraBody)),
    };
    const signal = AbortSignal.any([req.signal, req.timeoutMs ? AbortSignal.timeout(req.timeoutMs) : null].filter(Boolean));

    let res;
    try {
      res = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(body),
        signal,
      });
    } catch (err) {
      throw fromFetchError(err, { provider: id, cancelled: !!(req.signal && req.signal.aborted) });
    }
    if (!res.ok) throw fromHttpStatus(res.status, { retryAfter: res.headers.get('retry-after'), provider: id });

    let data;
    try {
      data = await res.json();
    } catch (err) {
      if (req.signal && req.signal.aborted) throw fromFetchError(err, { provider: id, cancelled: true });
      throw new AIError('INVALID_OUTPUT', 'response is not JSON', { provider: id });
    }
    const choice = data && data.choices && data.choices[0];
    const content = choice && choice.message && choice.message.content;
    if (typeof content !== 'string' || content === '') throw new AIError('INVALID_OUTPUT', 'missing message content', { provider: id });
    const usage = (data && data.usage) || {};
    return {
      output: content,
      finishReason: choice.finish_reason,
      usage: { inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens },
      model,
    };
  }

  return { id, model, generate };
}

module.exports = { createChatProvider };

const { LlmUnavailableError, LlmTimeoutError } = require('../llm-errors');

// OpenAI Chat Completions 호환 제공자 팩토리 (Groq/OpenRouter/Cerebras, 로컬 llama.cpp 등).
// - baseUrlEnv: 기본 URL을 env에서 읽음(설정된 PC에서만 활성) — baseUrl보다 우선
// - requiresKey: false면 키 없이도 활성(로컬 서버), 키가 없으면 Authorization 헤더 생략
// - extraBody: 요청 본문에 병합할 객체 또는 ({ json }) => 객체
// - schemaMode: 'json_object'(기본) | 'json_schema'(서버가 스키마를 문법으로 강제)
function createOpenAICompatible({
  name, baseUrl, baseUrlEnv, apiKeyEnv, modelEnv, defaultModel,
  requiresKey = true, extraBody, schemaMode = 'json_object',
}) {
  const key = () => process.env[apiKeyEnv];
  const model = () => process.env[modelEnv] || defaultModel;
  const base = () => ((baseUrlEnv ? process.env[baseUrlEnv] : baseUrl) || '').replace(/\/+$/, '');
  const responseFormat = (jsonSchema) => (schemaMode === 'json_schema' && jsonSchema
    ? { type: 'json_schema', json_schema: { name: 'response', schema: jsonSchema } }
    : { type: 'json_object' });

  return {
    name,
    isConfigured: () => !!base() && (!requiresKey || !!key()),
    async complete({ prompt, system, temperature, maxTokens, json, jsonSchema }) {
      const messages = [];
      if (system) messages.push({ role: 'system', content: system });
      messages.push({ role: 'user', content: prompt });
      const headers = { 'Content-Type': 'application/json' };
      if (key()) headers.Authorization = `Bearer ${key()}`;
      const extra = typeof extraBody === 'function' ? extraBody({ json: !!json }) : (extraBody || {});
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Number(process.env.LLM_TIMEOUT_MS) || 60000);
      let res;
      try {
        res = await fetch(`${base()}/chat/completions`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: model(),
            messages,
            temperature: temperature ?? 0.3,
            ...(maxTokens ? { max_tokens: maxTokens } : {}),
            ...extra,
            ...(json ? { response_format: responseFormat(jsonSchema) } : {}),
          }),
          signal: controller.signal,
        });
      } catch (err) {
        if (err.name === 'AbortError') throw new LlmTimeoutError(`${name} 응답 시간 초과`);
        throw new LlmUnavailableError(`${name} 연결 실패: ${err.message}`);
      } finally {
        clearTimeout(timer);
      }
      if (!res.ok) {
        const b = await res.text().catch(() => '');
        throw new LlmUnavailableError(`${name} 오류 (${res.status}) ${b.slice(0, 200)}`);
      }
      let data;
      try { data = await res.json(); } catch { throw new LlmUnavailableError(`${name} 응답 JSON 파싱 실패`); }
      const text = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
      if (text == null) throw new LlmUnavailableError(`${name} 응답에 content 없음`);
      return text;
    },
  };
}

module.exports = { createOpenAICompatible };

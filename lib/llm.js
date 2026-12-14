// lib/llm.js — LLM 제공자 폴백 오케스트레이션
const { LlmUnavailableError, LlmTimeoutError, LlmParseError } = require('./llm-errors');
const ollama = require('./providers/ollama');
const gemini = require('./providers/gemini');
const { createOpenAICompatible } = require('./providers/openai-compatible');

const groq = createOpenAICompatible({ name: 'groq', baseUrl: 'https://api.groq.com/openai/v1', apiKeyEnv: 'GROQ_API_KEY', modelEnv: 'GROQ_MODEL', defaultModel: 'qwen/qwen3.8-27b' });
const openrouter = createOpenAICompatible({ name: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', apiKeyEnv: 'OPENROUTER_API_KEY', modelEnv: 'OPENROUTER_MODEL', defaultModel: 'nvidia/nemotron-3.5-super-vl:free' });
const cerebras = createOpenAICompatible({ name: 'cerebras', baseUrl: 'https://api.cerebras.ai/v1', apiKeyEnv: 'CEREBRAS_API_KEY', modelEnv: 'CEREBRAS_MODEL', defaultModel: 'llama-3.3-70b' });
// 로컬 llama.cpp 서버(llama-server, OpenAI 호환). LLAMACPP_BASE_URL이 설정된 PC에서만 활성.
// 사고모드 off(빠른 응답·깔끔한 JSON), JSON은 스키마를 문법으로 강제. 저비트 양자화 반복 방지 샘플링.
const llamacpp = createOpenAICompatible({
  name: 'llamacpp', baseUrlEnv: 'LLAMACPP_BASE_URL', apiKeyEnv: 'LLAMACPP_API_KEY', requiresKey: false,
  modelEnv: 'LLAMACPP_MODEL', defaultModel: 'qwen4-35b-a3b', schemaMode: 'json_schema',
  extraBody: ({ json }) => ({
    chat_template_kwargs: { enable_thinking: process.env.LLAMACPP_THINKING === 'on' },
    top_k: 20, min_p: 0.01, presence_penalty: json ? 0 : 1.5,
  }),
});

const REGISTRY = { ollama, gemini, groq, openrouter, cerebras, llamacpp };

// Gemini 무료 API는 약관상 기밀 정보 제출 금지 → 명시적으로 허용(GEMINI_ENABLED=true)할 때만 사용
const OPT_IN = { gemini: 'GEMINI_ENABLED' };

function activeProviders() {
  const names = (process.env.LLM_PROVIDERS || 'ollama').split(',').map((s) => s.trim()).filter(Boolean);
  return names
    .filter((n) => !OPT_IN[n] || process.env[OPT_IN[n]] === 'true')
    .map((n) => REGISTRY[n]).filter((p) => p && p.isConfigured());
}

async function generate(prompt, opts = {}) {
  const providers = activeProviders();
  if (!providers.length) throw new LlmUnavailableError('설정된 LLM 제공자가 없습니다');
  let lastErr;
  for (const p of providers) {
    try {
      return await p.complete({ prompt, system: opts.system, temperature: opts.temperature, maxTokens: opts.maxTokens, json: false });
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

async function generateJSON(prompt, schema, opts = {}) {
  const providers = activeProviders();
  if (!providers.length) throw new LlmUnavailableError('설정된 LLM 제공자가 없습니다');
  const sys = (opts.system ? opts.system + '\n\n' : '') + '아래 JSON 스키마에 정확히 맞는 JSON만 출력하세요(설명·마크다운 없이): ' + JSON.stringify(schema);
  let lastErr;
  for (const p of providers) {
    for (let attempt = 0; attempt < 2; attempt++) {
      let raw;
      try {
        raw = await p.complete({ prompt, system: sys, temperature: opts.temperature ?? 0.3, maxTokens: opts.maxTokens, json: true, jsonSchema: schema });
      } catch (err) {
        lastErr = err;
        break; // 전송 오류 → 다음 제공자
      }
      try {
        return JSON.parse(raw);
      } catch {
        lastErr = new LlmParseError(`${p.name} JSON 파싱 실패`); // 같은 제공자 1회 재시도
      }
    }
  }
  throw lastErr;
}

module.exports = {
  generate,
  generateJSON,
  activeProviders,
  LlmUnavailableError,
  LlmTimeoutError,
  LlmParseError,
  OLLAMA_HOST: ollama.OLLAMA_HOST,
  OLLAMA_MODEL: ollama.OLLAMA_MODEL,
};

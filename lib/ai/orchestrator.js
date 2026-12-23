'use strict';

// AI Orchestrator: 입력 검증 → 전역 동시성 제한 → 정책 재확인하며 Provider 순차 시도
// (마감·타임아웃·차단기·취소) → 출력 검증 → 메타데이터 로그 1줄.

const { randomUUID } = require('node:crypto');
const { AIError, POLICY } = require('./errors');
const { TASKS, isAllowedTask } = require('./tasks');
const { validateOutput } = require('./validator');
const { privacyModeFor, selectProviders } = require('./routing');
const { extractKeywordsHeuristic } = require('./keywords-fallback');
const { logAIEvent } = require('./log');

const LOCAL_QUEUE_WAIT_MS = 10000; // R1: Gateway 대기열 최대 대기
const MIN_REMAINING_MS = 2000;
const DEFAULT_COOLDOWN_MS = 60000;
const DEFAULT_TOTAL_TIMEOUT_MS = 90000;

// 한 문서가 여러 번 부르는 작업: 형식 오류를 차단기에 세면 문서 하나가 모든 사용자의 Provider를 막는다
const FORMAT_TOLERANT_TASKS = new Set(['review', 'review_summary']);

const cancelled = () => new AIError('CANCELLED', '요청이 취소되었습니다.');

function validateInput(task, text) {
  if (!isAllowedTask(task)) throw new AIError('INPUT_INVALID', '지원하지 않는 작업입니다.');
  if (typeof text !== 'string' || text.trim() === '') {
    throw new AIError('INPUT_INVALID', '분석할 내용을 입력해주세요.');
  }
  const limit = TASKS[task].maxInputChars;
  const n = [...text].length;
  if (n > limit) {
    throw new AIError(
      'INPUT_TOO_LONG',
      `입력은 최대 ${limit.toLocaleString('en-US')}자까지 분석할 수 있습니다. (현재 ${n.toLocaleString('en-US')}자)`,
      { limit },
    );
  }
}

function toAIError(err, providerId) {
  if (err instanceof AIError) {
    if (err.provider === undefined) err.provider = providerId;
    return err;
  }
  const e = new AIError('PROVIDER_ERROR', 'provider threw a non-AI error', { provider: providerId });
  e.cause = err;
  return e;
}

function createOrchestrator({ descriptors, breaker, limiter, config, log = logAIEvent, now = Date.now }) {
  function applyBreaker(id, err, task) {
    const policy = POLICY[err.code] || POLICY.PROVIDER_ERROR;
    if (err.code === 'INPUT_TOO_LONG' || (err.code === 'INVALID_OUTPUT' && FORMAT_TOLERANT_TASKS.has(task))) breaker.releaseProbe(id);
    else if (policy.breaker === 'failure') breaker.recordFailure(id);
    else if (policy.breaker === 'disable') breaker.disable(id, err.code);
    else if (policy.breaker === 'cooldown') breaker.cooldown(id, err.retryAfterMs ?? DEFAULT_COOLDOWN_MS);
    return policy;
  }

  // 사용자가 "외부 무료 AI 허용"에 체크했다면 후보가 되었을 클라우드(enabled + privacyVerified)가 있는가.
  function consentableClouds(task) {
    return selectProviders(descriptors, { task, privacyMode: 'cloud_allowed' }).filter((d) => d.id !== 'local');
  }

  // 이 Provider가 받는 최대 글자 수(없으면 작업 한도만 적용)
  const inputLimit = (d, task) => (d.maxInputChars && d.maxInputChars[task]) || Infinity;

  // Provider 순차 시도. trace에 로그용 메타데이터를 기록한다.
  async function attempt({ task, text, signal, requestId, privacyMode, deadline, trace }) {
    const spec = TASKS[task];
    const messages = spec.buildMessages(text);
    const candidates = selectProviders(descriptors, { task, privacyMode });
    // 요청 시작 시점의 첫 후보(주 Provider)가 아니면 fallback
    const primaryId = candidates.length > 0 ? candidates[0].id : null;
    const chars = [...text].length;
    let lastErr = null;
    let tooLong = null;

    for (const d of candidates) {
      if (signal && signal.aborted) throw cancelled();
      // 정책 재확인: 호출 직전 시점의 enabled/privacyVerified로 다시 선택
      if (!selectProviders(descriptors, { task, privacyMode }).includes(d)) continue;
      if (!d.provider || typeof d.provider.generate !== 'function') continue;
      if (chars > inputLimit(d, task)) {
        tooLong = new AIError('INPUT_TOO_LONG', 'over provider input limit', { provider: d.id, limit: inputLimit(d, task) });
        continue;
      }
      const remaining = deadline - now();
      if (remaining < MIN_REMAINING_MS) break;
      if (!breaker.canRequest(d.id)) continue;

      const base = d.id === 'local' ? spec.timeouts.local + LOCAL_QUEUE_WAIT_MS : spec.timeouts.cloud;
      const timeoutMs = Math.min(base, remaining);
      trace.provider = d.id;
      trace.model = undefined;
      trace.inputTokens = undefined;
      trace.outputTokens = undefined;
      trace.schemaValid = undefined;
      try {
        const res = await d.provider.generate({
          task, text, messages, schema: spec.schema, maxTokens: spec.maxOutputTokens,
          timeoutMs, signal, requestId, privacyMode,
        });
        if (signal && signal.aborted) throw cancelled();
        const usage = (res && res.usage) || {};
        trace.model = res && res.model;
        trace.inputTokens = usage.inputTokens;
        trace.outputTokens = usage.outputTokens;
        let validated;
        try {
          validated = validateOutput(task, res && res.output, { finishReason: res && res.finishReason });
        } catch (e) {
          trace.schemaValid = false;
          throw e;
        }
        trace.schemaValid = true;
        breaker.recordSuccess(d.id);
        return {
          result: validated.data,
          meta: {
            provider: d.id,
            model: (res && res.model) ?? null,
            fallback: d.id !== primaryId,
            warnings: validated.warnings,
          },
        };
      } catch (e) {
        // 사용자 취소: 차단기에 결과를 보고하지 않고 폴백 없이 중단
        if (signal && signal.aborted) { breaker.releaseProbe(d.id); throw cancelled(); }
        const err = toAIError(e, d.id);
        const policy = applyBreaker(d.id, err, task);
        if (!policy.fallback) throw err;
        lastErr = err;
      }
    }

    if (signal && signal.aborted) throw cancelled();

    if (task === 'keywords') {
      const keywords = extractKeywordsHeuristic(text);
      if (keywords.length > 0) {
        Object.assign(trace, {
          provider: 'heuristic', model: undefined, inputTokens: undefined, outputTokens: undefined, schemaValid: undefined,
        });
        return { result: { keywords }, meta: { provider: 'heuristic', model: null, fallback: true, warnings: [] } };
      }
    }
    // 글을 줄이면 처리할 수 있는 후보가 있으면 그 한도를 알린다
    if (tooLong) {
      trace.provider = tooLong.provider;
      throw tooLong;
    }
    const err = new AIError('ALL_FAILED', '사용 가능한 AI 분석 서버가 없거나 모두 실패했습니다.');
    if (lastErr) err.cause = lastErr;
    // 요청 한도 때문에 쉬는 후보가 있으면 기다렸다 다시 시도할 수 있다(이번에 호출하지 않은 후보 포함)
    const waits = candidates.map((d) => breaker.rateLimitWaitMs(d.id)).filter((ms) => ms !== null);
    if (waits.length > 0) err.retryAfterMs = Math.min(...waits);
    // I3: 동의 없이(local_only) 로컬이 실패했고, 동의하면 쓸 수 있는 개인정보 검증 클라우드가 지금 켜져 있으면 표시한다.
    // 요청을 클라우드로 보내지는 않는다(안내 문구용 표시만).
    // 로컬이 답은 했는데 형식만 틀렸다면 서버가 응답하지 않는 것이 아니므로 묻지 않는다.
    const malformed = lastErr !== null && lastErr.code === 'INVALID_OUTPUT';
    const clouds = privacyMode === 'local_only' && !malformed ? consentableClouds(task) : [];
    if (clouds.length > 0) {
      err.cloudConsentAvailable = true;
      const limit = Math.max(...clouds.map((d) => inputLimit(d, task)));
      if (chars > limit) err.cloudLimit = limit; // 동의해도 글을 줄여야 처리된다
    }
    throw err;
  }

  async function run({ task, text, allowCloud, signal, requestId } = {}) {
    const start = now();
    const rid = typeof requestId === 'string' && requestId ? requestId : randomUUID();
    const validTask = isAllowedTask(task);
    const privacyMode = validTask ? privacyModeFor(task, { allowCloud }) : undefined;
    const trace = {};
    const fields = { requestId: rid, task: validTask ? task : undefined, privacyMode };
    try {
      if (!config || config.aiEnabled === false) throw new AIError('AI_DISABLED', 'AI 기능이 비활성화되어 있습니다.');
      validateInput(task, text);
      if (signal && signal.aborted) throw cancelled();
      const deadline = start + (Number(config.totalTimeoutMs) || DEFAULT_TOTAL_TIMEOUT_MS);
      const { value, queueMs } = await limiter.run(
        () => attempt({ task, text, signal, requestId: rid, privacyMode, deadline, trace }),
        { signal },
      );
      const meta = { ...value.meta, durationMs: now() - start, queueMs };
      Object.assign(fields, trace, {
        provider: meta.provider, model: meta.model, durationMs: meta.durationMs, queueMs,
        fallback: meta.fallback, status: 'ok',
      });
      return { result: value.result, meta };
    } catch (err) {
      Object.assign(fields, trace, {
        durationMs: now() - start,
        status: 'error',
        errorCode: (err && err.code) || 'INTERNAL',
      });
      throw err;
    } finally {
      try { log(fields); } catch { /* 로그 실패가 요청을 깨뜨리지 않도록 */ }
    }
  }

  function status() {
    const providers = {};
    for (const d of descriptors) {
      providers[d.id] = { enabled: d.enabled, disabledReason: d.disabledReason, breaker: breaker.state(d.id) };
    }
    return { providers, limiter: limiter.stats() };
  }

  return { run, status };
}

module.exports = { createOrchestrator };

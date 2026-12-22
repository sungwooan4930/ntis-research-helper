'use strict';

// Local API Gateway: llama-server 앞단의 유일한 네트워크 진입점.
// 인증 · 허용 작업 4종 · 고정 파라미터 · 입력 길이 · 동시성/대기열 · 출력 검증 · 메타데이터 전용 로그.

const path = require('path');
const express = require('express');
const { TASKS, isAllowedTask } = require('../lib/ai/tasks');
const { Limiter } = require('../lib/ai/concurrency');
const { AIError } = require('../lib/ai/errors');
const { logAIEvent } = require('../lib/ai/log');
const { requireAuth } = require('./auth');
const { callLlama } = require('./inference');
const { checkLlamaReady } = require('./health');
const { createContextProbe } = require('./context');
const { isAuthorized } = require('./auth');

const DEFAULT_LLAMA_BASE_URL = 'http://127.0.0.1:9931/v1';
const DEFAULT_MODEL_ALIAS = 'ntis-local-qwen4';
const ALLOWED_HOSTS = ['127.0.0.1', '::1', 'localhost'];
const BODY_LIMIT = '256kb';

// Gateway가 내보낼 수 있는 오류 코드 전부(그 외 코드는 UNAVAILABLE로 변환).
// CANCELLED·AI_DISABLED·ALL_FAILED는 Render 측 폴백을 끊으므로 절대 내보내지 않는다.
const ERRORS = {
  AUTH: [401, '인증이 필요합니다.'],
  NOT_FOUND: [404, 'Not found'],
  INPUT_INVALID: [400, '요청 형식이 올바르지 않습니다.'],
  UNKNOWN_FIELD: [400, '허용되지 않은 필드가 포함되어 있습니다.'],
  INPUT_TOO_LONG: [413, '입력이 허용 길이를 초과했습니다.'],
  OVERLOADED: [429, '현재 요청이 많습니다. 잠시 후 다시 시도해 주세요.'],
  UNAVAILABLE: [503, '로컬 AI 서버를 이용할 수 없습니다.'],
  TIMEOUT: [504, '모델 응답 시간이 초과되었습니다.'],
  INVALID_OUTPUT: [502, '모델 출력이 올바르지 않습니다.'],
};

const TOP_KEYS = new Set(['requestId', 'task', 'input', 'schemaVersion']);
const INPUT_KEYS = new Set(['text']);
const INPUT_LIMIT_ENV = {
  evaluation: 'MAX_EVALUATION_INPUT_CHARS',
  review: 'MAX_REVIEW_INPUT_CHARS',
  review_summary: 'MAX_REVIEW_SUMMARY_INPUT_CHARS',
  keywords: 'MAX_KEYWORD_INPUT_CHARS',
};

function posInt(v, dflt) {
  if (v === undefined || v === null || String(v).trim() === '') return dflt;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : dflt;
}

function portNum(v, dflt) {
  if (v === undefined || v === null || String(v).trim() === '') return dflt;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= 65535 ? n : dflt;
}

const str = (v) => (typeof v === 'string' ? v.trim() : '');

// 순수 함수: 환경변수 → 설정 객체
function loadGatewayConfig(env = {}) {
  const maxInputChars = {};
  for (const name of Object.keys(TASKS)) {
    // 환경변수는 한도를 낮추기만 한다: 설치 때 만든 .env에 옛 한도가 남아 있어도 작업 한도를 넘지 않는다
    const max = TASKS[name].maxInputChars;
    maxInputChars[name] = Math.min(posInt(env[INPUT_LIMIT_ENV[name]], max), max);
  }
  return {
    host: str(env.HOST) || '127.0.0.1',
    port: portNum(env.PORT, 8081),
    llamaBaseUrl: (str(env.LLAMA_BASE_URL) || DEFAULT_LLAMA_BASE_URL).replace(/\/+$/, ''),
    llamaApiKey: str(env.LLAMA_API_KEY),
    modelAlias: str(env.LLAMA_MODEL_ALIAS) || DEFAULT_MODEL_ALIAS,
    gatewayApiKey: str(env.GATEWAY_API_KEY),
    maxConcurrent: posInt(env.MAX_CONCURRENT_REQUESTS, 2),
    kvUnified: str(env.LLAMA_KV_UNIFIED).toLowerCase() !== 'false', // 기본 true(보수적): 리터럴 false만 해제
    // Gateway-only override of the per-task llama timeout (03-optimize measures cold requests). null = per-task defaults.
    taskTimeoutMs: posInt(env.GATEWAY_TASK_TIMEOUT_MS, null),
    maxQueue: posInt(env.MAX_QUEUE_SIZE, 4),
    maxQueueWaitMs: posInt(env.MAX_QUEUE_WAIT_MS, 10000),
    maxInputChars,
  };
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function sanitizeRequestId(id) {
  if (typeof id !== 'string') return undefined;
  const s = id.replace(/[^A-Za-z0-9-]/g, '').slice(0, 64);
  return s || undefined;
}

function sendError(res, code, message, extra) {
  if (!Object.prototype.hasOwnProperty.call(ERRORS, code)) {
    code = 'UNAVAILABLE';
    message = undefined;
  }
  const ctx = res.locals && res.locals.ctx;
  if (ctx) ctx.errorCode = code;
  if (res.headersSent) {
    res.destroy();
    return;
  }
  if (res.writableEnded || res.destroyed) return;
  const [status, dflt] = ERRORS[code];
  res.status(status).json({ error: { code, message: message || dflt, ...extra } });
}

function createGatewayApp({ config, fetchImpl = fetch }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('etag', false);

  const limiter = new Limiter({
    maxConcurrent: config.maxConcurrent,
    maxQueue: config.maxQueue,
    maxWaitMs: config.maxQueueWaitMs,
  });
  app.locals.limiter = limiter;

  const auth = requireAuth(config.gatewayApiKey, (res) => sendError(res, 'AUTH'));

  // 컨텍스트 한도 프로브(/props n_ctx 60초 캐시). 시작 시 미리 조회(실패해도 무시).
  const probe = createContextProbe({ config, fetchImpl });
  probe.getNCtx().catch(() => {});

  // 무인증 응답은 최소('ok')로 유지(시작 스크립트·Watchdog 사용). 유효한 Gateway 키가 있으면 한도 정보 추가.
  app.get('/health', async (req, res) => {
    if (!isAuthorized(req.headers.authorization, config.gatewayApiKey)) return res.json({ status: 'ok' });
    try {
      // maxConcurrent: 동시에 llama로 보내는 요청 수(MAX_CONCURRENT_REQUESTS). 벤치마크가 이 값을 넘는 레벨을 건너뛴다.
      return res.json({ status: 'ok', maxConcurrent: config.maxConcurrent, ...(await probe.effectiveMaxChars()) /* nCtx = 요청당 컨텍스트(통합 KV면 풀/동시 요청 수) */ });
    } catch (_) {
      return res.json({ status: 'ok' });
    }
  });

  app.get('/ready', auth, async (req, res, next) => {
    try {
      if (await checkLlamaReady({ config, fetchImpl })) {
        res.json({ ready: true, ...limiter.stats() });
      } else {
        res.status(503).json({ ready: false });
      }
    } catch (e) {
      next(e);
    }
  });

  // 요청 1건당 로그 1줄 + 클라이언트 연결 종료 시 abort. (req 'close'는 본문 소비 후 발생하므로 res 'close' 사용)
  function beginTask(req, res, next) {
    const ctx = { startedAt: Date.now(), controller: new AbortController() };
    res.locals.ctx = ctx;
    res.on('close', () => {
      const cancelled = !res.writableEnded;
      if (cancelled) ctx.controller.abort();
      logAIEvent({
        requestId: ctx.requestId,
        task: ctx.task,
        provider: 'llama',
        model: config.modelAlias,
        durationMs: Date.now() - ctx.startedAt,
        queueMs: ctx.queueMs,
        inputTokens: ctx.inputTokens,
        outputTokens: ctx.outputTokens,
        schemaValid: ctx.schemaValid,
        status: cancelled ? 'cancelled' : (ctx.errorCode ? 'error' : 'ok'),
        errorCode: cancelled ? 'CANCELLED' : ctx.errorCode,
      });
    });
    next();
  }

  async function handleTask(req, res) {
    const ctx = res.locals.ctx;
    const body = req.body;
    if (!isPlainObject(body)) return sendError(res, 'INPUT_INVALID');
    ctx.requestId = sanitizeRequestId(body.requestId);
    for (const k of Object.keys(body)) if (!TOP_KEYS.has(k)) return sendError(res, 'UNKNOWN_FIELD');
    if (body.requestId !== undefined && typeof body.requestId !== 'string') return sendError(res, 'INPUT_INVALID');
    if (body.schemaVersion !== '1') return sendError(res, 'INPUT_INVALID');
    if (!isAllowedTask(body.task)) return sendError(res, 'INPUT_INVALID');
    const task = body.task;
    ctx.task = task;
    if (!isPlainObject(body.input)) return sendError(res, 'INPUT_INVALID');
    for (const k of Object.keys(body.input)) if (!INPUT_KEYS.has(k)) return sendError(res, 'UNKNOWN_FIELD');
    const text = body.input.text;
    if (typeof text !== 'string' || text.trim() === '') return sendError(res, 'INPUT_INVALID');
    const limit = config.maxInputChars[task];
    if ([...text].length > limit) {
      return sendError(res, 'INPUT_TOO_LONG', `입력은 최대 ${limit.toLocaleString('en-US')}자까지 가능합니다.`, { limitChars: limit });
    }

    const { signal } = ctx.controller;
    if (signal.aborted) return undefined;

    // 실제 컨텍스트 기준 예산(추론 전). /props·/tokenize 실패 시 null → 정적 한도만 적용.
    const budget = await probe.check({ task, text, signal });
    if (signal.aborted) return undefined;
    if (budget && !budget.ok) {
      return sendError(res, 'INPUT_TOO_LONG', `현재 AI 서버 기준 최대 약 ${budget.limitChars.toLocaleString('en-US')}자까지 분석할 수 있습니다.`, { limitChars: budget.limitChars });
    }
    try {
      const { value, queueMs } = await limiter.run(
        () => callLlama({ task, text, signal, config, fetchImpl }),
        { signal },
      );
      ctx.queueMs = queueMs;
      ctx.inputTokens = value.inputTokens;
      ctx.outputTokens = value.outputTokens;
      ctx.schemaValid = true;
      if (signal.aborted) return undefined;
      return res.json({
        result: value.result,
        meta: {
          model: value.model,
          inputTokens: value.inputTokens,
          outputTokens: value.outputTokens,
          queueMs,
          durationMs: Date.now() - ctx.startedAt,
          warnings: value.warnings,
        },
      });
    } catch (e) {
      if (signal.aborted) return undefined; // 클라이언트 연결 종료: 아무것도 쓰지 않음
      const code = e instanceof AIError ? e.code : 'UNAVAILABLE';
      if (code === 'INVALID_OUTPUT') ctx.schemaValid = false;
      return sendError(res, code);
    }
  }

  app.post(
    '/v1/tasks',
    beginTask,
    auth,
    express.json({ limit: BODY_LIMIT, inflate: false }),
    (req, res, next) => { handleTask(req, res).catch(next); },
  );

  // 그 외 경로·메서드는 전부 404
  app.use((req, res) => sendError(res, 'NOT_FOUND'));

  // 본문 파서 오류 및 예기치 않은 오류를 Gateway 오류 형식으로 변환(Express 기본 HTML·스택 출력 방지)
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err && err.type === 'entity.too.large') return sendError(res, 'INPUT_TOO_LONG', '요청 본문이 너무 큽니다.');
    if (err && Number.isInteger(err.status) && err.status >= 400 && err.status < 500) return sendError(res, 'INPUT_INVALID');
    return sendError(res, 'UNAVAILABLE');
  });

  return app;
}

function validateConfig(config) {
  if (!ALLOWED_HOSTS.includes(config.host)) {
    throw new Error(`HOST must be one of ${ALLOWED_HOSTS.join(', ')} (got "${config.host}")`);
  }
  if (!config.gatewayApiKey) throw new Error('GATEWAY_API_KEY must be set');
  let u;
  try {
    u = new URL(config.llamaBaseUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protocol');
  } catch (_) {
    throw new Error('LLAMA_BASE_URL is invalid');
  }
  // 요청 원문은 이 주소로만 간다: llama-server는 같은 PC의 루프백이어야 한다(.env 오타로 외부 전송 방지).
  const llamaHost = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!ALLOWED_HOSTS.includes(llamaHost)) {
    throw new Error(`LLAMA_BASE_URL host must be one of ${ALLOWED_HOSTS.join(', ')} (got "${u.hostname}")`);
  }
}

// 설정 검증(실패 시 throw) 후 listen. http.Server 반환.
function startGateway(env = process.env, { fetchImpl = fetch } = {}) {
  const config = loadGatewayConfig(env);
  validateConfig(config);
  const app = createGatewayApp({ config, fetchImpl });
  return app.listen(config.port, config.host);
}

module.exports = { createGatewayApp, loadGatewayConfig, startGateway, ALLOWED_HOSTS };

if (require.main === module) {
  require('dotenv').config({ path: path.join(__dirname, '.env') });
  let server;
  try {
    server = startGateway(process.env);
  } catch (e) {
    console.error(`[gateway] 시작 거부: ${e.message}`);
    process.exit(1);
  }
  server.on('listening', () => {
    const a = server.address();
    console.log(`[gateway] listening on ${a.address}:${a.port}`);
  });
  server.on('error', (e) => {
    console.error(`[gateway] 서버 오류: ${e.code || e.message}`);
    process.exit(1);
  });
}

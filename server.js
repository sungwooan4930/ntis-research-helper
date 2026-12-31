// server.js - NTIS 연구과제 도우미 백엔드 서버 (AI Orchestrator: lib/ai)
if (require.main === module) require('dotenv').config(); // 직접 실행할 때만 .env 로드 (테스트 import 시 제외)
const crypto = require('node:crypto');
const express = require('express');
const multer = require('multer');
const { PDFParse } = require('pdf-parse');
const mammoth = require('mammoth');
const path = require('path');
const ntis = require('./lib/ntis');
const rateLimit = require('./lib/ratelimit');
const iris = require('./lib/iris');
const { parseReviewBody, parseSummaryBody, cleanEdits, ReviewInputError } = require('./lib/review');

const MAX_UPLOAD_CHARS = 20000; // 신청서 입력 한도와 같다

// 파일 업로드 설정 (메모리 저장, 최대 10MB)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = ['.pdf', '.docx', '.doc', '.txt', '.hwp'];
    const ext = path.extname(file.originalname).toLowerCase();
    if (allowed.includes(ext)) cb(null, true);
    else cb(new Error('지원하지 않는 파일 형식입니다. (PDF, DOCX, TXT 지원)'));
  },
});

// 데모 모드: NTIS API 키가 없을 때만 더미 데이터
const NTIS_DEMO = !process.env.NTIS_API_KEY || process.env.NTIS_API_KEY === '여기에_NTIS_인증키';

// ─────────────────────────────────────────────
// 더미 데이터
// ─────────────────────────────────────────────
const DUMMY_PROJECTS = [
  {
    pjtId: '1711116691',
    pjtName: 'AI 기반 신약 후보물질 발굴 및 최적화 연구',
    piName: '김연구',
    orgName: '한국과학기술연구원',
    ministry: '과학기술정보통신부',
    period: '2023-03-01 ~ 2026-02-28',
    govFund: '850000000',
    abstract: '인공지능 딥러닝 모델을 활용하여 신약 후보물질을 빠르게 발굴하고 최적화하는 플랫폼을 개발한다.',
    detailUrl: 'https://www.ntis.go.kr/project/pjtInfo.do?pjtId=1711116691',
  },
  {
    pjtId: '1711116692',
    pjtName: '자연어처리 기반 의료 문서 자동 분류 시스템 개발',
    piName: '이의료',
    orgName: '서울대학교',
    ministry: '보건복지부',
    period: '2022-06-01 ~ 2025-05-31',
    govFund: '620000000',
    abstract: '병원 내 방대한 의료 문서를 NLP 기술로 자동 분류·요약하여 의료진의 업무 효율을 높이는 시스템을 개발한다.',
    detailUrl: 'https://www.ntis.go.kr/project/pjtInfo.do?pjtId=1711116692',
  },
  {
    pjtId: '1711116693',
    pjtName: '스마트팩토리 이상탐지를 위한 머신러닝 알고리즘 연구',
    piName: '박스마트',
    orgName: '한국전자통신연구원',
    ministry: '산업통상자원부',
    period: '2023-01-01 ~ 2025-12-31',
    govFund: '480000000',
    abstract: '제조 공정의 센서 데이터를 실시간으로 분석하여 이상 징후를 조기 탐지하는 머신러닝 기반 모니터링 시스템을 개발한다.',
    detailUrl: 'https://www.ntis.go.kr/project/pjtInfo.do?pjtId=1711116693',
  },
  {
    pjtId: '1711116694',
    pjtName: '딥러닝 기반 위성영상 분석 및 변화 탐지 기술 개발',
    piName: '최위성',
    orgName: '한국항공우주연구원',
    ministry: '과학기술정보통신부',
    period: '2021-09-01 ~ 2024-08-31',
    govFund: '750000000',
    abstract: '고해상도 위성 영상에서 딥러닝 모델을 적용해 지형 변화, 환경 모니터링 등을 자동으로 분석하는 기술을 개발한다.',
    detailUrl: 'https://www.ntis.go.kr/project/pjtInfo.do?pjtId=1711116694',
  },
  {
    pjtId: '1711116695',
    pjtName: '언어모델 기반 코드 자동 생성 및 버그 탐지 시스템',
    piName: '정코딩',
    orgName: '카이스트',
    ministry: '과학기술정보통신부',
    period: '2024-01-01 ~ 2026-12-31',
    govFund: '920000000',
    abstract: '대규모 언어모델(LLM)을 활용하여 소스 코드를 자동 생성하고, 보안 취약점 및 버그를 자동 탐지하는 시스템을 개발한다.',
    detailUrl: 'https://www.ntis.go.kr/project/pjtInfo.do?pjtId=1711116695',
  },
];

// ─────────────────────────────────────────────
// AI 오류 → HTTP 응답 매핑 (내부 메시지는 노출하지 않음, INPUT_TOO_LONG만 안내문 그대로)
// ─────────────────────────────────────────────
const UNAVAILABLE_MSG = '현재 AI 분석 서버를 이용할 수 없습니다. NTIS 유사과제 검색은 계속 이용할 수 있습니다.';
// 화면 체크박스 문구(public/proposal.html)와 글자 그대로 같아야 한다.
const CLOUD_CONSENT_LABEL = '운영자 AI 서버가 응답하지 않을 때 외부 무료 AI(Groq 등)로 처리하는 것을 허용합니다.';
// I3: 로컬(운영자 AI 서버)이 꺼져 있거나 바빠서 처리하지 못했고, 동의하면 처리 가능한 개인정보 검증 외부 무료 AI가 켜져 있을 때.
const CLOUD_CONSENT_MSG = `현재 운영자 AI 서버가 응답하지 않습니다(꺼져 있거나 요청이 몰린 상태). 입력란 아래의 '${CLOUD_CONSENT_LABEL}'에 체크하면 외부 무료 AI로 처리됩니다. 체크하지 않으면 NTIS 유사과제 검색만 이용할 수 있습니다.`;

// 모두 실패했을 때 마지막 원인이 이 중 하나면 그 원인으로 응답한다(화면이 다시 보낼지 기다릴지 정한다)
const RETRYABLE_CAUSES = new Set(['TIMEOUT', 'INVALID_OUTPUT', 'OVERLOADED']);

function errorCodeFor(err) {
  const code = err && err.code;
  if (code !== 'ALL_FAILED' || err.cloudConsentAvailable === true || Number.isFinite(err.retryAfterMs)) return code;
  return err.cause && RETRYABLE_CAUSES.has(err.cause.code) ? err.cause.code : code;
}

function sendAIError(res, err, { invalidMessage }) {
  const code = errorCodeFor(err);
  console.error('[AI 오류]', code || 'INTERNAL');
  if (res.headersSent) return;
  switch (code) {
    case 'CANCELLED': return undefined; // 클라이언트가 떠났으므로 응답하지 않음
    case 'INPUT_INVALID': return res.status(400).json({ error: invalidMessage });
    case 'INPUT_TOO_LONG':
      // provider가 알려 준 실제 한도(limit + provider)면 AI 서버 기준 문구, 정적 한도(오케스트레이터)는 기존 문구 유지
      if (Number.isFinite(err.limit) && err.provider) {
        return res.status(413).json({ error: `현재 AI 서버 기준 최대 약 ${err.limit.toLocaleString('en-US')}자까지 분석할 수 있습니다.` });
      }
      return res.status(413).json({ error: err.message });
    case 'OVERLOADED': return res.status(429).json({ error: '현재 요청이 많습니다. 잠시 후 다시 시도해 주세요.' });
    case 'ALL_FAILED':
      if (err.cloudConsentAvailable === true) {
        const tooLong = Number.isFinite(err.cloudLimit) ? ` 외부 무료 AI는 최대 약 ${err.cloudLimit.toLocaleString('en-US')}자까지 처리할 수 있으므로 내용을 먼저 줄여 주세요.` : '';
        return res.status(503).json({ error: CLOUD_CONSENT_MSG + tooLong, code: 'LOCAL_OFF_CLOUD_CONSENT' });
      }
      // 요청 한도에 걸린 외부 AI가 있으면 기다렸다 다시 시도할 수 있다
      if (Number.isFinite(err.retryAfterMs)) {
        res.set('Retry-After', String(Math.max(1, Math.ceil(err.retryAfterMs / 1000))));
        return res.status(429).json({ error: '무료 AI의 요청 한도에 도달했습니다. 잠시 후 다시 시도해 주세요.', code: 'AI_RATE_LIMITED' });
      }
      return res.status(503).json({ error: UNAVAILABLE_MSG });
    case 'UNAVAILABLE':
    case 'AI_DISABLED': return res.status(503).json({ error: UNAVAILABLE_MSG });
    case 'TIMEOUT': return res.status(504).json({ error: '모델 응답이 지연되어 시간 초과되었습니다. 입력을 줄이거나 다시 시도하세요.' });
    case 'INVALID_OUTPUT': return res.status(502).json({ error: '모델이 올바른 형식의 응답을 생성하지 못했습니다.' });
    default: return res.status(500).json({ error: 'AI 처리 중 오류가 발생했습니다.' });
  }
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function createApp({ orchestrator, adminToken = process.env.ADMIN_TOKEN, announcements = iris.createAnnouncements() } = {}) {
  const app = express();
  app.set('trust proxy', 1); // Render 등 프록시 뒤에서 실제 클라이언트 IP 인식

  const aiHeavyLimiter = rateLimit({ windowMs: 60000, max: Number(process.env.RATE_LIMIT_AI_HEAVY) || 3, message: '요청이 많습니다. 잠시 후 다시 시도해주세요.' });
  // 긴 신청서 한 건이 구간 여러 개와 종합 요청으로 나뉘므로 평가와 따로 센다
  const reviewLimiter = rateLimit({ windowMs: 60000, max: Number(process.env.RATE_LIMIT_REVIEW) || 10, message: '요청이 많습니다. 잠시 후 다시 시도해주세요.' });
  const keywordLimiter = rateLimit({ windowMs: 60000, max: Number(process.env.RATE_LIMIT_KEYWORDS) || 10, message: '요청이 많습니다. 잠시 후 다시 시도해주세요.' });
  const searchLimiter = rateLimit({ windowMs: 60000, max: Number(process.env.RATE_LIMIT_SEARCH) || 30, message: '검색 요청이 많습니다. 잠시 후 다시 시도해주세요.' });
  const announcementsLimiter = rateLimit({ windowMs: 60000, max: Number(process.env.RATE_LIMIT_ANNOUNCEMENTS) || 60, message: '요청이 많습니다. 잠시 후 다시 시도해주세요.' });

  // 미들웨어 설정
  app.use(express.json({ limit: '10mb' }));
  app.use(express.static('public'));

  // AI 라우트 공통 처리. parse(body)는 { text, ... }를 돌려주거나 ReviewInputError를 던진다.
  function aiRoute({ task, parse, emptyMessage, shape = (r) => r }) {
    return async (req, res) => {
      let input;
      try {
        input = parse(req.body);
      } catch (err) {
        if (err instanceof ReviewInputError) return res.status(err.status).json({ error: err.message });
        throw err;
      }
      if (!input.text) return res.status(400).json({ error: emptyMessage });

      const requestId = crypto.randomUUID();
      res.set('X-Request-Id', requestId);
      const controller = new AbortController();
      res.on('close', () => { if (!res.writableEnded) controller.abort(); });

      try {
        const { result, meta } = await orchestrator.run({
          task, text: input.text, allowCloud: req.body.allowCloud === true, signal: controller.signal, requestId,
        });
        if (res.destroyed || res.headersSent) return undefined;
        res.set('X-AI-Provider', meta.provider);
        return res.json(shape(result, input));
      } catch (err) {
        return sendAIError(res, err, { invalidMessage: emptyMessage });
      }
    };
  }

  const textField = (name) => (body) => ({ text: body && body[name] });

  app.post('/api/evaluate', aiHeavyLimiter, aiRoute({
    task: 'evaluation', parse: textField('content'), emptyMessage: '평가할 연구과제 내용을 입력해주세요.',
  }));
  // 신청서 검토: 한 구간의 문단 → 고칠 문단과 지적 / 구간별 메모 → 종합 의견
  app.post('/api/review', reviewLimiter, aiRoute({
    task: 'review', parse: parseReviewBody, emptyMessage: '신청서 내용을 입력해주세요.', shape: (r, input) => cleanEdits(r, input.paragraphs),
  }));
  app.post('/api/review/summary', reviewLimiter, aiRoute({
    task: 'review_summary', parse: parseSummaryBody, emptyMessage: '신청서 내용을 입력해주세요.',
  }));
  app.post('/api/search-assist', keywordLimiter, aiRoute({
    task: 'keywords', parse: textField('description'), emptyMessage: '연구 설명을 입력해주세요.', shape: (r) => ({ keywords: r.keywords }),
  }));

  // 관리자: AI 상태 (ADMIN_TOKEN 미설정이면 존재하지 않는 것처럼 404)
  app.get('/api/admin/ai-status', (req, res) => {
    if (!adminToken) return res.status(404).json({ error: 'Not found' });
    const m = /^Bearer (.+)$/.exec(req.get('authorization') || '');
    if (!m || !safeEqual(m[1], adminToken)) return res.status(401).json({ error: '인증이 필요합니다.' });
    return res.json(orchestrator.status());
  });

  // 홈: IRIS 공모 공고 (서버가 주기적으로 읽어 메모리에 보관, 방문자는 IRIS에 직접 요청하지 않음)
  app.get('/api/announcements', announcementsLimiter, async (req, res) => {
    let payload;
    try {
      payload = await announcements.get();
    } catch (e) {
      payload = { updatedAt: null, stale: true, error: true, source: 'IRIS', sourceUrl: iris.SOURCE_URL, open: [], upcoming: [] };
    }
    // 첫 갱신 진행 중(pending)·실패 응답은 캐시하지 않아야 재시도가 서버에 닿는다
    res.set('Cache-Control', payload.error || payload.pending ? 'no-store' : 'public, max-age=300');
    res.json(payload);
  });

  // 기능 1: NTIS 유사 과제 검색
  app.get('/api/search', searchLimiter, async (req, res) => {
    const { query } = req.query;
    if (!query) return res.status(400).json({ error: '검색어를 입력해주세요.' });

    // 데모 모드: NTIS 키가 없으면 더미 데이터
    if (NTIS_DEMO) {
      await new Promise((r) => setTimeout(r, 800));
      return res.json({ demo: true, total: DUMMY_PROJECTS.length, projects: DUMMY_PROJECTS });
    }

    try {
      const { field, sort, yearFrom, yearTo, ministry, agency } = req.query;
      let start = parseInt(req.query.start, 10);
      if (!Number.isInteger(start) || start < 1) start = 1;

      const { total, projects, startPosition, displayCount } = await ntis.searchProjects(query, {
        startPosition: start,
        displayCount: 20,
        field,
        sort,
        yearFrom,
        yearTo,
        ministry,
        agency,
      });
      res.json({ total, projects, startPosition, displayCount });
    } catch (err) {
      console.error('[검색 오류]', err.message);
      if (err instanceof ntis.NtisUnavailableError)
        return res.status(503).json({ error: 'NTIS 서버에 연결할 수 없습니다. 잠시 후 다시 시도해주세요.' });
      if (err instanceof ntis.NtisTimeoutError)
        return res.status(504).json({ error: 'NTIS 응답이 지연되어 시간 초과되었습니다.' });
      if (err instanceof ntis.NtisError)
        return res.status(502).json({ error: 'NTIS 검색 처리 중 오류가 발생했습니다.' });
      return res.status(500).json({ error: 'NTIS 검색 중 오류가 발생했습니다.' });
    }
  });

  // 임시 진단: 이 서버가 외부로 나갈 때 쓰는 outbound IP 확인 (NTIS IP 등록용)
  app.get('/api/whoami', async (req, res) => {
    try {
      const r = await fetch('https://api.ipify.org?format=json');
      const d = await r.json();
      res.json({ outboundIp: d.ip });
    } catch (err) {
      res.status(502).json({ error: err.message });
    }
  });

  // 파일 업로드 → 텍스트 추출
  app.post('/api/upload', upload.single('file'), async (req, res) => {
    if (!req.file) return res.status(400).json({ error: '파일을 선택해주세요.' });

    const ext = path.extname(req.file.originalname).toLowerCase();

    try {
      let text = '';

      if (ext === '.pdf') {
        // PDF 파싱 (pdf-parse v2: PDFParse 클래스 API)
        const parser = new PDFParse({ data: new Uint8Array(req.file.buffer) });
        const data = await parser.getText({ pageJoiner: '' }); // 쪽 사이에 '-- 1 of 12 --'를 넣지 않는다
        text = data.text;
      } else if (ext === '.docx' || ext === '.doc') {
        // Word 파싱
        const result = await mammoth.extractRawText({ buffer: req.file.buffer });
        text = result.value;
      } else if (ext === '.txt') {
        // 텍스트 파일
        text = req.file.buffer.toString('utf-8');
      } else if (ext === '.hwp') {
        // HWP는 파싱 라이브러리 없이 안내 메시지
        return res.status(415).json({
          error: '한컴(HWP) 파일은 직접 지원이 어렵습니다. PDF 또는 DOCX로 변환 후 업로드해주세요.'
        });
      }

      text = text.trim();
      if (!text || text.length < 10) {
        return res.status(400).json({ error: '파일에서 텍스트를 추출할 수 없습니다. 스캔 이미지 PDF는 지원되지 않습니다.' });
      }

      // 한도를 넘으면 앞부분만 돌려주고 화면이 알릴 수 있게 전체 글자 수를 함께 준다
      const chars = Array.from(text);
      const truncated = chars.length > MAX_UPLOAD_CHARS;
      if (truncated) text = chars.slice(0, MAX_UPLOAD_CHARS).join('');

      res.json({
        text, fileName: req.file.originalname, length: Math.min(chars.length, MAX_UPLOAD_CHARS), truncated, totalLength: chars.length,
      });
    } catch (err) {
      console.error('[파일 파싱 오류]', err.message);
      res.status(500).json({ error: '파일 파싱 중 오류가 발생했습니다: ' + err.message });
    }
  });

  return app;
}

module.exports = { createApp, CLOUD_CONSENT_LABEL, CLOUD_CONSENT_MSG };

if (require.main === module) {
  const { loadConfig } = require('./lib/ai/config');
  const { buildRegistry } = require('./lib/ai/registry');
  const { CircuitBreaker } = require('./lib/ai/circuit-breaker');
  const { Limiter } = require('./lib/ai/concurrency');
  const { createOrchestrator } = require('./lib/ai/orchestrator');
  const { startHealthMonitor } = require('./lib/ai/health');

  const config = loadConfig(process.env);
  const descriptors = buildRegistry(config);
  const breaker = new CircuitBreaker();
  const limiter = new Limiter({ maxConcurrent: config.globalConcurrency, maxQueue: 16, maxWaitMs: 10000 });
  const orchestrator = createOrchestrator({ descriptors, breaker, limiter, config });
  startHealthMonitor({ descriptors, breaker, config });

  const PORT = process.env.PORT || 3000;
  const aiSummary = descriptors.map((d) => `${d.id}=${d.enabled ? 'enabled' : `disabled(${d.disabledReason})`}`).join(', ');
  console.log(`NTIS: ${NTIS_DEMO ? '데모모드' : '실제API'} | AI: ${config.aiEnabled ? aiSummary : '비활성(AI_ENABLED=false)'}`);

  createApp({ orchestrator }).listen(PORT, () => {
    console.log(`✅ 서버: http://localhost:${PORT}`);
    require('./lib/outbound-ip').logOutboundIp(); // NTIS 허용 IP 확인용, 실패해도 서버는 계속 동작
  });
}

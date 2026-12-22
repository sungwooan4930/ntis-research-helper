'use strict';
// UI 개발·검증 전용 로컬 서버 (운영 코드 아님, Render는 server.js만 실행).
// 실제 server.js의 createApp 라우트(정적 파일, /api/upload 파싱, AI 라우트의 상태 코드·오류 문구)를 그대로 쓰고,
// AI는 합성 응답을 내는 가짜 오케스트레이터로, /api/search는 합성 과제 목록으로 바꾼다.
// 외부 호출 없음(NTIS·AI 키 불필요). 실제 미공개 과제나 신청서는 쓰지 않는다.
//
//   node scripts/ui-dev-server.js [--port 4310]
//
// 시나리오(검증용):
//   검색어에 "없음" → 0건, "오류" → 503, "지연" → 6초 지연, 그 외 → 합성 47건(20건씩 페이지)
//   평가·검토·키워드 입력에 "#오류" → 503(외부 AI 동의 안내 포함), "#지연" → 8초 지연, "#형식" → 502
//   검토에서 문단에 넣으면 그 구간만: "#구간오류" → 502 두 번 뒤 성공, "#한도" → 5초 대기 429 한 번, "#긴한도" → 10분 대기 429,
//     "#동의" → 외부 AI 동의 전까지 503, "#누락" → 숫자가 빠진 제안
//   공모 공고: 합성 데이터(IRIS 요청 없음). MOCK_ANN=empty|error|slow|stale 로 상태 전환
//     (slow = 3초 지연, stale = 9시간 전 갱신 + stale)
process.env.RATE_LIMIT_AI_HEAVY = process.env.RATE_LIMIT_AI_HEAVY || '1000';
process.env.RATE_LIMIT_REVIEW = process.env.RATE_LIMIT_REVIEW || '1000';
process.env.RATE_LIMIT_KEYWORDS = process.env.RATE_LIMIT_KEYWORDS || '1000';
process.env.RATE_LIMIT_SEARCH = process.env.RATE_LIMIT_SEARCH || '1000';

const path = require('node:path');
const express = require('express');
const { createApp } = require('../server');
const { AIError } = require('../lib/ai/errors');
const { TASKS } = require('../lib/ai/tasks');
const iris = require('../lib/iris');

const argPort = process.argv.indexOf('--port');
const PORT = Number(argPort > -1 ? process.argv[argPort + 1] : process.env.UI_DEV_PORT) || 4310;
const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  if (signal) signal.addEventListener('abort', () => { clearTimeout(t); reject(new AIError('CANCELLED', 'cancelled')); }, { once: true });
});

// ---------- 합성 과제 ----------
const TOPICS = [
  ['딥러닝 기반 단백질-리간드 결합 친화도 예측을 통한 신약 후보물질 발굴 플랫폼 개발', '과학기술정보통신부', '한국과학기술연구원'],
  ['자연어처리 기반 의료 문서 자동 분류 및 임상 요약 시스템 개발', '보건복지부', '서울대학교병원'],
  ['스마트팩토리 공정 센서 데이터의 실시간 이상탐지를 위한 경량 머신러닝 알고리즘 연구', '산업통상자원부', '한국전자통신연구원'],
  ['초고해상도 위성영상 기반 도시 열섬 변화 탐지 및 기후 적응 의사결정 지원 기술', '환경부', '한국항공우주연구원'],
  ['대규모 언어모델을 활용한 소스코드 자동 생성 및 보안 취약점 탐지 기술', '과학기술정보통신부', '한국과학기술원'],
  ['차세대 전고체 이차전지용 황화물계 고체전해질 대면적 공정 기술 개발', '산업통상자원부', '한국에너지기술연구원'],
  ['해양 미세플라스틱 분포 예측을 위한 수치모델과 현장 관측 자료 동화 기술', '해양수산부', '한국해양과학기술원'],
  ['고령자 낙상 예방을 위한 웨어러블 보행 분석 및 개인 맞춤형 중재 프로그램 개발', '보건복지부', '연세대학교'],
];
const LONG_TITLE = '다중 모달 생체신호(EEG·fNIRS·ECG) 동시 계측 기반 인지부하 실시간 추정 및 적응형 인간-기계 협업 인터페이스를 위한 설명 가능한 인공지능 모델 개발과 실환경 검증 연구';
const LONG_ID_TITLE = 'Transformer-XL_Bidirectional_CrossAttention_v3.2.1-rc_ForMultilingualScientificDocumentRetrieval 기반 학술 문헌 검색 고도화';
const PEOPLE = ['김하늘', '이서준', '박지민', '최유진', '정도윤', '강민서', '조현우', '윤소희'];

function makeProjects() {
  const list = [];
  for (let i = 0; i < 47; i++) {
    const [title, ministry, org] = TOPICS[i % TOPICS.length];
    const year = 2019 + (i % 7);
    const pjtId = String(1711200000 + i * 37);
    let pjtName = i < TOPICS.length ? title : `${title} (${Math.floor(i / TOPICS.length) + 1}차년도 후속)`;
    if (i === 1) pjtName = LONG_TITLE;
    if (i === 4) pjtName = LONG_ID_TITLE;
    const p = {
      pjtId,
      pjtName,
      piName: PEOPLE[i % PEOPLE.length],
      orgName: org,
      ministry,
      period: `${year}-03-01 ~ ${year + 2}-12-31`,
      govFund: String((180 + ((i * 97) % 900)) * 1000000),
      abstract: `${title.replace(/ 개발$| 연구$| 기술$/, '')}을(를) 목표로 한다. 기존 방법의 한계인 데이터 부족과 일반화 성능 저하를 해결하기 위해 공개 데이터와 현장 데이터를 결합한 학습 체계를 구축하고, ${year + 2}년까지 실증 환경에서 성능을 검증한다. 연구 결과는 관련 기관과 공유하여 후속 연구와 산업 적용을 지원한다.`,
      detailUrl: `https://www.ntis.go.kr/project/pjtInfo.do?pjtId=${pjtId}`,
    };
    if (i === 6) { p.piName = ''; p.govFund = ''; }       // 빠진 필드
    if (i === 9) { p.abstract = ''; }                       // 요약 없음
    if (i === 11) { p.detailUrl = ''; }                     // 상세 링크 없음
    list.push(p);
  }
  return list;
}
const PROJECTS = makeProjects();

// ---------- 합성 AI ----------
const firstSentence = (t) => (String(t).replace(/\s+/g, ' ').trim().split(/(?<=[.다])\s/)[0] || '').slice(0, 80);

function evaluation(text) {
  const n = text.length;
  const s = (base) => Math.max(1, Math.min(10, base + (n % 3) - 1));
  return {
    clarity: { score: s(7), comment: `연구 목적("${firstSentence(text)}")이 한 문장으로 드러나 있으나, 해결하려는 문제와 정량 목표의 연결이 약합니다. 최종 목표를 수치로 적어 주세요.` },
    originality: { score: s(6), comment: '기존 접근과의 차이가 방법 수준에서만 설명되어 있습니다. 선행 연구 2~3건과 비교해 무엇이 새로운지 표로 정리하면 설득력이 높아집니다.' },
    feasibility: { score: s(7), comment: '연차별 일정은 제시되어 있으나 데이터 확보 경로와 위험 대응 계획이 부족합니다. 데이터 제공 기관과 대체 시나리오를 명시하세요.' },
    impact: { score: s(8), comment: '산업·학술 파급효과가 구체적입니다. 성과 지표(논문, 특허, 기술이전)를 연차별로 나누어 제시하면 평가자가 확인하기 쉽습니다.' },
    totalScore: s(7),
    summary: '목표와 기대효과는 명확한 편이나, 차별성 근거와 실행 위험 대응을 보강해야 합니다.',
    suggestions: [
      '최종 목표를 측정 가능한 지표(예: 정확도 90% 이상, 후보물질 5종)로 바꾸어 첫 문단에 두세요.',
      '선행 연구 대비 차별점을 3줄 이내 비교표로 제시하세요.',
      '데이터 확보 실패 시 대체 데이터셋과 일정 조정안을 위험 관리 항목에 추가하세요.',
    ],
  };
}

// 모델 입력의 [문단 N] 표시를 읽어 앞의 두세 문단에 제안을 만든다
function review(text) {
  const paras = [...text.matchAll(/^\[문단 (\d+)\] ([\s\S]*?)(?=\n\n\[문단 \d+\] |$(?![\s\S]))/gm)].map((m) => ({ id: Number(m[1]), text: m[2] }));
  const edits = [];
  for (const p of paras) {
    if (p.text.includes('#누락')) edits.push({ id: p.id, reason: '설명이 모호합니다', revised: p.text.replace(/\d+/g, '일정') });
    else if (/높인다|개발한다/.test(p.text)) {
      edits.push({ id: p.id, reason: '목표에 측정 기준이 없습니다', revised: p.text.replace(/개발한다/, '개발하고 공개 데이터로 검증한다').replace(/높인다/, '[목표 수치 입력]까지 높인다') });
    }
    if (edits.length === 3) break;
  }
  return {
    gist: `"${firstSentence(paras[0] && paras[0].text).replace(/#/g, '')}"로 시작하는 구간입니다.`,
    strengths: ['연구 대상과 활용 분야가 분명합니다'],
    weaknesses: ['정량 목표가 보이지 않습니다', `${paras[0] && paras[0].id}번 문단부터의 검증 방법을 더 자세히 적어야 합니다`],
    edits,
  };
}

function reviewSummary(text) {
  const n = (text.match(/^\[구간 /gm) || []).length;
  return {
    strengths: ['연구 대상과 활용 분야가 분명합니다'],
    weaknesses: ['정량 목표가 보이지 않습니다', '검증 방법과 비교 기준이 확인되지 않습니다'],
    overallComment: `${n}개 구간을 합친 합성 의견입니다. 정량 목표와 검증 계획부터 보강하세요.`,
  };
}

function keywords(text) {
  const base = ['딥러닝', '의료영상', '병변 검출', 'CT', 'MRI', '진단 보조'];
  if (/신약|단백질|리간드/.test(text)) return ['신약 개발', '결합 친화도', '강화학습', '분자 최적화', '후보물질'];
  return base;
}

const seen = new Map();
const mockOrchestrator = {
  async run({ task, text, allowCloud, signal }) {
    const t = String(text || '');
    // 실제 오케스트레이터와 같은 입력 한도 → 서버가 413으로 매핑
    const limit = TASKS[task].maxInputChars;
    const n = [...t].length;
    if (n > limit) throw new AIError('INPUT_TOO_LONG', `입력은 최대 ${limit.toLocaleString('en-US')}자까지 분석할 수 있습니다. (현재 ${n.toLocaleString('en-US')}자)`, { limit });
    if (t.includes('#지연')) await sleep(8000, signal); else await sleep(task === 'keywords' ? 500 : 1400, signal);
    if (t.includes('#오류') || (t.includes('#동의') && !allowCloud)) {
      const err = new AIError('ALL_FAILED', 'mock: local off');
      if (!allowCloud) err.cloudConsentAvailable = true;
      throw err;
    }
    // 같은 입력의 몇 번째 요청인지(한도·구간 오류는 처음에만 실패한다)
    const nth = (seen.get(t) || 0) + 1;
    seen.set(t, nth);
    if (t.includes('#긴한도')) throw new AIError('ALL_FAILED', 'mock: daily limit', { retryAfterMs: 600000 });
    if (t.includes('#한도') && nth === 1) throw new AIError('ALL_FAILED', 'mock: rate limited', { retryAfterMs: 5000 });
    if (t.includes('#형식') || (t.includes('#구간오류') && nth <= 2)) throw Object.assign(new AIError('ALL_FAILED', 'mock: invalid'), { cause: new AIError('INVALID_OUTPUT', 'mock') });
    const result = { evaluation, review, review_summary: reviewSummary, keywords: (x) => ({ keywords: keywords(x) }) }[task](t);
    return { result, meta: { provider: 'local', model: 'mock', fallback: false, warnings: [] } };
  },
  status() { return { providers: { local: { enabled: true } } }; },
};

// ---------- 앱 ----------
const app = express();
// 개발용: 수정한 정적 파일이 바로 보이도록 캐시하지 않는다
app.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
app.get('/api/search', async (req, res) => {
  const q = String(req.query.query || '').trim();
  if (!q) return res.status(400).json({ error: '검색어를 입력해주세요.' });
  await new Promise((r) => setTimeout(r, q.includes('지연') ? 6000 : 450));
  if (q.includes('오류')) return res.status(503).json({ error: 'NTIS 서버에 연결할 수 없습니다. 잠시 후 다시 시도해주세요.' });
  if (q.includes('없음')) return res.json({ total: 0, projects: [], startPosition: 1, displayCount: 20 });
  let start = parseInt(req.query.start, 10);
  if (!Number.isInteger(start) || start < 1) start = 1;
  let list = PROJECTS;
  if (req.query.sort === 'latest') list = [...PROJECTS].sort((a, b) => b.period.localeCompare(a.period));
  return res.json({ total: list.length, projects: list.slice(start - 1, start - 1 + 20), startPosition: start, displayCount: 20 });
});
// ---------- 합성 공모 공고 ----------
function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const ANN_OPEN = [
  ['900001', '2027년도 차세대 반도체 소자·공정 원천기술개발사업 신규과제 공모', '과학기술정보통신부', '한국연구재단', '자유공모', -10, 0],
  ['900002', '2027년 바이오헬스 데이터 기반 정밀의료 실증 연구개발 신규지원 대상과제 공고', '보건복지부', '한국보건산업진흥원', '지정공모', -8, 2],
  ['900003', '탄소중립 산업핵심기술개발사업', '산업통상자원부', '한국산업기술기획평가원', '자유공모', -5, 12],
  ['900004', '2027년도 농업과학기술 연구개발사업 신규과제 (스마트팜 생육모델 고도화 및 현장 실증, 시설원예 환경제어 알고리즘 공개 검증 포함) 공모', '농촌진흥청', '', '지정공모,품목지정공모', -3, 21],
  ['900005', '해양수산 기후변화 대응 기술개발사업 신규과제 공모', '해양수산부', '해양수산과학기술진흥원', '자유공모', null, null],
  ['900006', 'AI-Native SW·HW co-design (NPU/PIM) R&D 신규과제', '과학기술정보통신부', '정보통신기획평가원', '자유공모', -2, 30],
  ['900007', '<script>alert(1)</script> 이스케이프 확인용 공고', '과학기술정보통신부', '한국연구재단', '자유공모', -1, 45],
];
const ANN_PRE = [
  ['900101', '[2027년 제1차] 국가신약개발사업 신규지원 대상과제 공고', '과학기술정보통신부', '국가신약개발재단', '자유공모', 18, 30],
  ['900102', '2027년도 집단연구사업(미래연구센터) 후속 신규과제 공모', '과학기술정보통신부', '한국연구재단', '자유공모', 2, 20],
  ['900103', '2027년 AX실증밸리조성(R&D) 사업 신규지원대상 과제 통합 공고', '과학기술정보통신부', '정보통신산업진흥원', '자유공모', 7, 27],
  ['900104', '지역혁신 선도연구센터 신규과제 공모', '교육부', '한국연구재단', '자유공모', null, null],
];
const byDate = (k) => (a, b) => (!a[k] && !b[k] ? 0 : !a[k] ? 1 : !b[k] ? -1 : a[k].localeCompare(b[k])); // 실제 응답과 같은 정렬
function mockAnnouncements() {
  const mode = process.env.MOCK_ANN || '';
  const now = Date.now();
  const today = iris.todayKst(now);
  const mk = (prg) => ([id, title, ministry, agency, type, s, e]) => ({
    id, title, ministry, agency, type, postedAt: addDays(today, -12),
    startDate: s === null ? null : addDays(today, s), endDate: e === null ? null : addDays(today, e),
    url: iris.detailUrl(id, prg),
  });
  const base = { source: 'IRIS', sourceUrl: iris.SOURCE_URL };
  return {
    async get() {
      if (mode === 'slow') await new Promise((r) => setTimeout(r, 3000));
      if (mode === 'error') return { updatedAt: null, stale: true, error: true, ...base, open: [], upcoming: [] };
      if (mode === 'empty') return { updatedAt: new Date(now - 20 * 60e3).toISOString(), stale: false, error: false, ...base, open: [], upcoming: [] };
      const at = mode === 'stale' ? now - 9 * 3600e3 : now - 40 * 60e3;
      return { updatedAt: new Date(at).toISOString(), stale: mode === 'stale', error: false, ...base, open: ANN_OPEN.map(mk('ancmIng')).sort(byDate('endDate')), upcoming: ANN_PRE.map(mk('ancmPre')).sort(byDate('startDate')) };
    },
  };
}

app.use(createApp({ orchestrator: mockOrchestrator, announcements: mockAnnouncements() }));

if (require.main === module) {
  process.chdir(path.join(__dirname, '..')); // express.static('public') is cwd-relative
  app.listen(PORT, '127.0.0.1', () => console.log(`UI dev server (mock data): http://127.0.0.1:${PORT}`));
}

module.exports = { app, PROJECTS, evaluation, review, keywords };

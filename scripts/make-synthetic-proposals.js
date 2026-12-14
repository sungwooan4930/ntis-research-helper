'use strict';

// 합성 연구계획서 30건 생성 (분야 6 x 5). 로컬 llama-server에 직접 호출(일반 텍스트 출력, JSON 모드 아님).
// 사용: node scripts/make-synthetic-proposals.js   (llama-server가 127.0.0.1:9931에서 실행 중이어야 함)
// 결과: test/fixtures/proposals/<slug>-<n>.txt  (이미 있으면 건너뜀. --force 로 재생성)

const fs = require('node:fs');
const path = require('node:path');

const BASE = process.env.LLAMA_BASE_URL || 'http://127.0.0.1:9931/v1';
const KEY_FILE = 'C:\\LocalLLM\\secrets\\llama-api-key.txt';
const OUT_DIR = path.join(__dirname, '..', 'test', 'fixtures', 'proposals');
const MODEL = 'ntis-local-qwen4';

const FIELDS = [
  { slug: 'natsci', name: '자연과학', topics: [
    '초전도 박막의 임계온도 향상을 위한 계면 응력 제어',
    '해양 미세플라스틱의 광분해 경로와 부산물 독성 규명',
    '페로브스카이트 양자점의 발광 효율 안정화 메커니즘',
    '한반도 지진 단층대의 미소지진 클러스터 분석',
    '효소 모방 촉매를 이용한 상온 질소 고정 반응 연구',
  ] },
  { slug: 'eng', name: '공학', topics: [
    '전고체 배터리용 황화물 전해질의 대면적 양산 공정 개발',
    '풍력 터빈 블레이드의 진동 기반 결함 조기 진단 시스템',
    '수소 연료전지 바이폴라 플레이트의 저비용 코팅 기술',
    '건설 현장 로봇의 협업 경로 계획 및 안전 제어',
    '반도체 패키징 열 관리를 위한 마이크로채널 냉각 구조 최적화',
  ] },
  { slug: 'aics', name: 'AI·컴퓨터과학', topics: [
    '소규모 언어모델의 한국어 법률 문서 요약 정확도 향상',
    '연합학습 환경에서 개인정보를 보호하는 이상 탐지 기법',
    '멀티모달 모델을 이용한 산업 현장 안전 위반 자동 인식',
    '저전력 엣지 장치용 신경망 양자화 및 압축 프레임워크',
    '소프트웨어 취약점 자동 탐지를 위한 코드 그래프 학습',
  ] },
  { slug: 'biomed', name: '의생명과학', topics: [
    '장내 미생물 대사체를 이용한 대장암 조기 진단 바이오마커 발굴',
    '유전자 가위 기반 희귀 근육질환 치료제의 전달체 개발',
    '웨어러블 센서 기반 부정맥 실시간 예측 알고리즘 검증',
    '치매 환자 뇌영상의 딥러닝 기반 진행 단계 분류',
    '항생제 내성균 억제를 위한 박테리오파지 칵테일 최적화',
  ] },
  { slug: 'socsci', name: '사회과학', topics: [
    '지방 소멸 지역 청년 정주 정책의 효과 분석',
    '플랫폼 노동자의 소득 불안정성과 사회안전망 설계',
    '고령 1인 가구의 사회적 고립 예방 서비스 모델 평가',
    '재난 상황에서 지역 공동체의 회복탄력성 결정 요인',
    '디지털 격차가 공공서비스 이용 형평성에 미치는 영향',
  ] },
  { slug: 'humconv', name: '인문·융합과학', topics: [
    '고문헌 디지털 아카이브의 AI 기반 판독 및 주석 자동화',
    '전통 건축 문화유산의 3차원 계측과 보존 상태 예측',
    '인공지능 시대 창작물 저작권 인식의 세대별 비교 연구',
    '한국어 방언 음성 자료의 보존과 음성인식 모델 구축',
    '기후 위기 서사의 문학적 표현과 시민 행동 변화의 상관',
  ] },
];

const MIN = 600, MAX = 1500, KEEP_MIN = 400, KEEP_MAX = 1800;
const HANZI = /[\u4e00-\u9fff]/;

function prompt(field, topic) {
  return `다음 조건으로 국가 R&D 과제 신청용 연구계획서 초안을 한국어로 작성하세요.
- 분야: ${field}
- 주제: ${topic}
- 구성: 연구 배경 및 필요성, 연구 목표, 연구 내용 및 방법, 기대효과를 하나의 글로 이어서 서술
- 분량: 한글 기준 900~1100자
- 출력은 계획서 본문만. 제목, 머리말, 마크다운 기호, 설명이나 인사말을 쓰지 마세요.
- 한자와 영어 문장은 쓰지 말고(전문 용어의 영문 약어는 허용) 자연스러운 한국어 문어체로 쓰세요.`;
}

async function generate(field, topic, apiKey) {
  const res = await fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model: MODEL,
      messages: [{ role: 'user', content: prompt(field, topic) }],
      max_tokens: 1800,
      temperature: 0.7,
      top_k: 20,
      min_p: 0.01,
      chat_template_kwargs: { enable_thinking: false },
    }),
    signal: AbortSignal.timeout(180000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  return String(data.choices[0].message.content || '').trim();
}

async function main() {
  const force = process.argv.includes('--force');
  const apiKey = fs.readFileSync(KEY_FILE, 'utf8').trim();
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const stats = [];
  for (const f of FIELDS) {
    for (let i = 0; i < f.topics.length; i++) {
      const file = path.join(OUT_DIR, `${f.slug}-${i + 1}.txt`);
      if (!force && fs.existsSync(file)) { console.log(`[skip] ${path.basename(file)}`); continue; }
      let text = '', attempts = 0, status = 'fail';
      while (attempts < 4) {
        attempts++;
        try { text = await generate(f.name, f.topics[i], apiKey); } catch (e) { console.log(`  err ${e.message}`); continue; }
        const len = text.length;
        if (HANZI.test(text)) { console.log(`  retry(hanzi) len=${len}`); continue; }
        if (len >= MIN && len <= MAX) { status = 'ok'; break; }
        // 1회 재시도 후에는 400~1800 범위면 그대로 보관(문장 단위 자르기 금지), 아니면 재생성
        if (attempts >= 2 && len >= KEEP_MIN && len <= KEEP_MAX) { status = 'kept-out-of-range'; break; }
        console.log(`  retry(len) len=${len}`);
      }
      if (status === 'fail') { console.log(`[FAIL] ${path.basename(file)}`); stats.push({ file: path.basename(file), status, attempts, len: text.length }); continue; }
      fs.writeFileSync(file, text + '\n', 'utf8');
      console.log(`[${status}] ${path.basename(file)} len=${text.length} attempts=${attempts}`);
      stats.push({ file: path.basename(file), status, attempts, len: text.length });
    }
  }
  const lens = stats.map((s) => s.len);
  console.log(JSON.stringify({ generated: stats.length, failed: stats.filter((s) => s.status === 'fail').length,
    keptOutOfRange: stats.filter((s) => s.status === 'kept-out-of-range').length,
    min: Math.min(...lens), max: Math.max(...lens), avg: Math.round(lens.reduce((a, b) => a + b, 0) / (lens.length || 1)),
    retries: stats.reduce((a, s) => a + s.attempts - 1, 0) }));
}

main().catch((e) => { console.error(e.message); process.exit(1); });

# NTIS 과제 도우미

NTIS Open API와 AI(개인 PC 로컬 LLM + 무료 클라우드 폴백)를 활용한 국가R&D 과제 신청 지원 웹서비스입니다.

## 주요 기능

1. **유사 과제 검색** - NTIS에 등록된 국가R&D 과제를 키워드로 검색 (AI 키워드 추천 포함)
2. **과제 평가** - AI가 연구과제 내용을 항목별로 평가하고 개선점 제안
3. **신청서 평가·수정** - AI가 강점과 보완할 점을 정리하고 고칠 문단만 제안. 문단마다 적용·되돌리기, 나머지는 원문 그대로(최대 20,000자)

## AI 구성

```text
브라우저 → Render(server.js, lib/ai 오케스트레이터)
             ├─ 로컬(개인 PC): Cloudflare Tunnel(보류) → Local Gateway(:8081) → llama-server(Qwen4-35B-A3B, :9931)
             └─ 폴백: Groq(ZDR 확인), OpenRouter(키워드만)
```

- 평가·검토는 기본이 **로컬 전용**입니다. 사용자가 "외부 AI 허용"에 체크한 경우에만 검증된 클라우드(현재 Groq)로 폴백합니다. 키워드는 공개 가능한 검색어라 동의 없이 클라우드를 씁니다.
- 로컬 AI 서버는 **개인 PC**에서 운영하고, 연구실 PC는 개발·검증 전용입니다(연구실 PC에는 터널·SSH·VPN·원격접속을 설치하지 않습니다). 개인 PC 설치는 **[START-HERE.md](START-HERE.md)** 를 따르세요.
- 로컬 연결(Cloudflare Tunnel)은 연구실 승인과 도메인이 필요해 아직 활성화하지 않았습니다. 이 브랜치를 그 전에 배포하면 평가·검토는 동의한 사용자의 Groq 경로로만 동작합니다. **[DEPLOYMENT.md](DEPLOYMENT.md) 0절을 먼저 읽으세요.**
- Gemini 무료 API는 약관상 기밀 입력이 금지되어 운영 체인에서 제외했습니다.

| 문서 | 내용 |
|---|---|
| [START-HERE.md](START-HERE.md) | **개인 PC** 설치·실행·업데이트·롤백(AI 도우미 없이 따라 하는 순서) |
| [DEPLOYMENT.md](DEPLOYMENT.md) | Render 환경변수, 단계적 전환, 롤백 |
| [SECURITY.md](SECURITY.md) | 데이터 흐름, 로그 정책, 비밀키 분리, 금지사항 |
| [docs/CLOUDFLARE.md](docs/CLOUDFLARE.md) | Tunnel + Access 14단계, 무인증 접근 테스트 |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | 시작·중지·Watchdog·자동 시작, 모델 교체, 지표별 대응, NTIS IP 문제 |
| [docs/benchmarks/](docs/benchmarks/) | 동시성·통합·품질 측정 결과 |
| [최종 보고서](docs/superpowers/reports/2026-12-14-llm-infra-report.md) | 변경 사항, 테스트 결과, 미확인 사항, 남은 위험 |

### 환경변수 (`.env`)

전체 목록과 의미는 `.env.example`과 [DEPLOYMENT.md](DEPLOYMENT.md) 1절 표를 참고하세요. 주요 항목:

| 변수 | 기본값 | 설명 |
|---|---|---|
| `NTIS_API_KEY` | (없으면 데모모드) | NTIS Open API 인증키 |
| `AI_ENABLED` | `true` | `false`면 AI 기능 전체 비활성 |
| `AI_PROVIDER_ORDER` | `local,groq,openrouter` | 폴백 순서 |
| `LOCAL_ENABLED`, `LOCAL_API_URL`, `LOCAL_API_KEY` | `false`, -, - | 개인 PC Gateway 연결 |
| `GROQ_ENABLED`, `GROQ_API_KEY`, `GROQ_PRIVACY_VERIFIED` | `false`, -, `false` | ZDR 확인 후에만 `true` |
| `OPENROUTER_ENABLED`, `OPENROUTER_API_KEY`, `OPENROUTER_PRIVACY_VERIFIED` | `false`, -, `false` | 키워드 전용(`PRIVACY_VERIFIED`는 `false` 유지) |
| `AI_TOTAL_TIMEOUT_MS` | `90000` | 요청 전체 한도 |
| `ADMIN_TOKEN` | (없음) | 관리자 상태 API 토큰. 비우면 비활성 |
| `PORT` | `3000` | 서버 포트 |

### 로컬 AI 서버 (Windows, 개인 PC)

처음 설치(진단, 설정, 최적화, 벤치마크, 테스트, 보고서)는 저장소 루트에서 한 명령입니다. 자세한 순서는 [START-HERE.md](START-HERE.md).

```powershell
.\setup.cmd                                                                              # 설치부터 보고서까지(-Quick: 짧은 점검)
powershell -NoProfile -ExecutionPolicy Bypass -File deploy\windows\05-start.ps1          # llama-server + Gateway + Watchdog 시작
powershell -NoProfile -ExecutionPolicy Bypass -File deploy\windows\06-stop.ps1           # 중지(유지보수 모드)
powershell -NoProfile -ExecutionPolicy Bypass -File deploy\windows\08-update.ps1         # 검증된 태그로 업데이트(실패 시 자동 롤백)
node scripts/check-providers.js                                                           # 클라우드 제공자 점검
```

자세한 운영 절차는 [docs/OPERATIONS.md](docs/OPERATIONS.md).

### 실행

```bash
npm install
npm start
```

### 테스트
`npm test` — 단위·통합 테스트(외부 AI 호출 없음, fetch 목킹).

## 설치 방법

```bash
# 저장소 클론
git clone <repository-url>
cd ntis-research-helper

# 의존성 설치
npm install
```

## 환경변수 설정

`.env.example`을 복사하여 `.env` 파일을 생성하고 값을 입력합니다.

```bash
cp .env.example .env
```

환경변수 목록은 위의 [환경변수 (`.env`)](#환경변수-env) 표를 참조하세요.

## 실행 방법

```bash
# 일반 실행
npm start

# 개발 모드 (파일 변경 시 자동 재시작)
npm run dev
```

브라우저에서 `http://localhost:3000` 으로 접속합니다.

## 기술 스택

- **백엔드**: Node.js + Express
- **프론트엔드**: HTML + CSS + Vanilla JS
- **AI 엔진**: 개인 PC llama.cpp(Qwen4-35B-A3B) + Groq/OpenRouter 무료 폴백
- **외부 API**: NTIS Open API

## 라이선스

MIT

## 배포 (Render 무료 호스팅)

환경변수 표, 단계적 전환 순서, 롤백은 [DEPLOYMENT.md](DEPLOYMENT.md)에 있습니다.

1. [Render](https://render.com) 가입 → **New → Blueprint** → 이 GitHub 저장소 연결(`render.yaml` 자동 인식).
2. 대시보드에서 `sync:false` 항목(`NTIS_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `ADMIN_TOKEN` 등)을 입력하고, 필요한 `*_ENABLED`/`*_PRIVACY_VERIFIED`를 설정합니다.
3. Deploy. 배포 후 발급된 `https://<앱>.onrender.com` 으로 접속.
4. 무료 플랜은 15분 유휴 시 슬립 → 첫 요청이 30~60초 걸릴 수 있습니다.

### 광고(AdSense) 적용
- `public/proposal.html`을 뺀 모든 `public/*.html`의 `<head>`에 자동 광고 코드가 들어 있습니다. 새 페이지를 만들면 같은 코드를 넣으세요(`test/adsense.test.js`가 확인).
- `public/proposal.html`(과제 평가, 신청서 평가·수정)에는 외부 스크립트를 넣지 않습니다. 광고 스크립트는 같은 페이지의 입력 내용을 읽을 수 있기 때문입니다.
- 게시자 ID를 바꿀 때는 `public/ads.txt`와 광고가 있는 모든 페이지를 함께 고칩니다.
- 광고 켜기·끄기, 광고를 뺄 페이지, 광고 형식은 코드가 아니라 AdSense 화면(광고 → 사이트 옆 수정)에서 정합니다.
- AdSense 신청 시 사이트 URL과 함께 `/privacy.html`(개인정보처리방침), `/about.html`(소개)이 제공됩니다.

### Rate limit
- 기본(IP별, 분당): 평가 3회(`RATE_LIMIT_AI_HEAVY`), 신청서 검토 10회(`RATE_LIMIT_REVIEW`, 긴 신청서는 5,000자 구간마다 1회 + 종합 1회), 키워드 10회(`RATE_LIMIT_KEYWORDS`), 검색 30회(`RATE_LIMIT_SEARCH`).

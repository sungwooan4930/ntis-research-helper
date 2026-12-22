# 배포 가이드 (Render)

이 문서는 `feat/llm-infra-v1` 브랜치(LLM 인프라 v1)를 Render에 배포·전환·롤백하는 절차를 다룬다. 로컬 AI 서버는 **개인 PC**에서 운영한다(설치·운영은 [START-HERE.md](START-HERE.md)). 연구실 PC는 개발·검증 전용이며 서비스·터널을 운영하지 않는다. 비밀키 값은 어디에도 적지 않았고, 대시보드에만 입력한다. 보안 정책은 [SECURITY.md](SECURITY.md), 운영 절차는 [docs/OPERATIONS.md](docs/OPERATIONS.md)를 본다.

## 0. 먼저 읽을 것: 지금 이 브랜치를 배포하면 어떻게 되는가

현재 운영 중인 Render는 `main`의 `3006c0a`를 실행한다. 이 버전은 `LLM_PROVIDERS=groq,openrouter`로 제공자를 켜고 AI에 OpenRouter·Groq를 쓴다. 사용자 확인 결과 AI는 동작하며 검색은 NTIS IP 승인을 기다리는 중이다.

**`main`에 머지하면 Render가 자동 배포한다**(`render.yaml`에 `autoDeploy` 설정이 없고 기본값은 켜짐). 그래서 머지 전에 6절 점검표의 첫 항목(대시보드 환경변수 또는 Auto-Deploy 끄기)을 먼저 해야 한다.

**대시보드를 하나도 바꾸지 않고 머지하면** (Tunnel 없음, `LOCAL_ENABLED` 미설정 = 꺼짐):

| 기능 | 동작 |
|---|---|
| 키워드 추천 (`/api/search-assist`) | **계속 동작.** `GROQ_ENABLED`/`OPENROUTER_ENABLED`가 비어 있으면 기존 `LLM_PROVIDERS` 목록을 따르는 호환 처리(`lib/ai/config.js`)로 Groq·OpenRouter가 켜진다. 공개 가능한 검색어라 동의가 필요 없다. |
| 과제 평가 (`/api/evaluate`) | **동작하지 않는다(503).** 로컬이 없고, `GROQ_PRIVACY_VERIFIED`가 비어 있어 개인정보 검증된 외부 AI도 없다. 호환 처리는 개인정보 플래그를 켜지 않는다. 동의 체크 여부와 무관하게 일반 503 문구("현재 AI 분석 서버를 이용할 수 없습니다…")가 나간다. |
| 신청서 검토 (`/api/review`) | 평가와 같다. |
| NTIS 검색 (`/api/search`) | AI와 무관. NTIS IP 허용 여부에 달려 있다([OPERATIONS.md](docs/OPERATIONS.md) 6절). |

**`GROQ_PRIVACY_VERIFIED=true`(+ Groq 켜짐)를 대시보드에 넣은 뒤**에는: 평가·검토는 "외부 무료 AI 허용" 체크박스를 켠 사용자에게 Groq로 동작한다. 체크하지 않은 사용자는 503과 함께 "현재 운영자 AI 서버가 응답하지 않습니다(꺼져 있거나 요청이 몰린 상태). 입력란 아래의 '운영자 AI 서버가 응답하지 않을 때 외부 무료 AI(Groq 등)로 처리하는 것을 허용합니다.'에 체크하면 외부 무료 AI로 처리됩니다…"라는 별도 안내를 받는다(응답 `code: LOCAL_OFF_CLOUD_CONSENT`). 로컬(개인 PC + Tunnel)이 켜지면 동의 없이도 로컬로 처리된다.

즉 Tunnel이 생기기 전에는 "평가·검토는 동의한 사용자 + Groq만"이라는 좁은 상태가 된다. 현재(`3006c0a`)는 동의와 무관하게 평가·검토가 동작하므로, 이 브랜치로 바꾸면 **일부 사용자에게는 기능이 줄어든다.** 이것은 미공개 연구계획서를 동의 없이 외부로 보내지 않기 위한 의도된 동작이다.

### 개인 PC 이전은 릴리스 태그로 한다 (`main` 머지와 분리)

개인 PC는 `main`이 아니라 **릴리스 태그**(`vYYYYMMDD.n`)를 설치한다([START-HERE.md](START-HERE.md) 1절 `git clone --branch <태그>`). `08-update`도 태그 사이에서만 움직인다. 그래서 개인 PC 이전은 `main` 머지·Render 배포를 기다리지 않고 먼저 할 수 있다(권장 A와 함께 쓰는 순서).

1. 연구실에서 이 브랜치(`feat/llm-infra-v1`)를 체크아웃한 상태로 `scripts/release-tag.ps1`을 실행한다. `npm test`가 통과해야 태그 `vYYYYMMDD.n`을 **로컬에만** 만들고 푸시 명령을 출력한다.
2. 태그 푸시는 **사용자가 직접** 한다: `git push origin <태그>`(태그만. 브랜치나 `main`은 푸시하지 않아도 된다). 태그를 푸시해도 Render는 배포하지 않는다(Render는 `main`만 배포).
3. 개인 PC에서 START-HERE 1절대로 그 태그를 받는다.

### 사용자가 결정해야 할 것

권장은 A.

- **A. 배포 보류(권장).** 개인 PC 이전(위 릴리스 태그 방식)과 Cloudflare Tunnel(연구실 승인과 도메인 필요, [docs/CLOUDFLARE.md](docs/CLOUDFLARE.md))이 준비될 때까지 `main` 머지·배포를 미룬다. 현재 운영은 `3006c0a`로 유지된다.
- **B. 지금 배포.** 6절 첫 항목대로 대시보드에 `GROQ_ENABLED=true`, `OPENROUTER_ENABLED=true`, `GROQ_PRIVACY_VERIFIED=true`(Groq ZDR은 2026-12-14에 사용자가 콘솔에서 켬)를 먼저 넣고 머지한다. 동의하지 않은 사용자에게는 위의 별도 503 안내가 나간다(체크박스 문구를 그대로 인용). 화면 상단의 상시 안내 배너는 없다.

## 1. Render 환경변수

`render.yaml`에 기본값이 들어 있다. `sync: false` 항목은 대시보드에서 직접 입력한다. 값 형식은 `.env.example` 참고.

| 변수 | render.yaml 기본값 | 비밀 | 설명 |
|---|---|---|---|
| `NTIS_API_KEY` | (대시보드) | 예 | NTIS Open API 인증키. 없으면 데모 모드 |
| `ADMIN_TOKEN` | (대시보드) | 예 | `GET /api/admin/ai-status` Bearer 토큰. 비우면 404로 비활성 |
| `NODE_ENV` | `production` | | |
| `AI_ENABLED` | `true` | | `false`면 모든 AI 기능 503 |
| `AI_FREE_ONLY` | `true` | | 표시용(코드는 읽지 않음). 유료 모델 차단은 환경변수와 무관하게 코드에 고정(`ALLOW_PAID_MODELS=false`)되어, 가격이 0이 아닌 OpenRouter 모델은 `PAID_MODEL`로 비활성된다 |
| `AI_DEFAULT_PRIVACY_MODE` | `local_only` | | 평가·검토 기본은 로컬 전용 |
| `LOCAL_ENABLED` | (대시보드, `sync: false`. 미설정 = 꺼짐) | | 개인 PC의 Tunnel 연결과 무인증 차단 확인 후에만 `true` |
| `LOCAL_API_URL` | (대시보드, `sync: false`) | | Tunnel 공개 호스트 이름(예: `https://ai-api.<도메인>`) |
| `LOCAL_API_KEY` | (대시보드) | 예 | Gateway API Key. 기준 파일은 개인 PC의 `<데이터 폴더>\secrets\gateway-api-key.txt`(`local-gateway/.env`의 값은 보조) |
| `CF_ACCESS_CLIENT_ID` | (대시보드) | 예 | Cloudflare Service Token ID |
| `CF_ACCESS_CLIENT_SECRET` | (대시보드) | 예 | Cloudflare Service Token Secret |
| `LLM_PROVIDERS` | (대시보드, `sync: false`) | | `3006c0a`의 변수(운영 값 `groq,openrouter`). 아래 `*_ENABLED`가 비어 있을 때만 읽는 호환 처리. 6절대로 `*_ENABLED`를 넣으면 더는 쓰이지 않는다 |
| `GROQ_ENABLED` | (대시보드, `sync: false`) | | 사용 시 `true`, 끌 때 `false`. 비어 있으면 `LLM_PROVIDERS`에 `groq`가 있을 때 켜짐 |
| `GROQ_API_KEY` | (대시보드) | 예 | |
| `GROQ_MODEL` | `qwen/qwen3.8-27b` | | 단종되면 [OPERATIONS.md](docs/OPERATIONS.md) 4절 절차로 교체 |
| `GROQ_PRIVACY_VERIFIED` | (대시보드, `sync: false`. 미설정 = `false`) | | **ZDR 확인 후에만 `true`.** 아래 2절. 호환 처리로 켜지지 않는다 |
| `OPENROUTER_ENABLED` | (대시보드, `sync: false`) | | 키워드 전용으로 사용 시 `true`. 비어 있으면 `LLM_PROVIDERS`에 `openrouter`가 있을 때 켜짐 |
| `OPENROUTER_API_KEY` | (대시보드) | 예 | |
| `OPENROUTER_MODEL` | `nvidia/nemotron-3.5-super-vl:free` | | 가격이 0이 아니면 시작 시 자동 비활성 |
| `OPENROUTER_PRIVACY_VERIFIED` | (대시보드, `sync: false`. 미설정 = `false`) | | **항상 `false`.** 이 무료 모델은 무료 ZDR 엔드포인트가 없다. 키워드(공개 정보) 전용 |
| `AI_PROVIDER_ORDER` | `local,groq,openrouter` | | 폴백 순서 |
| `AI_GLOBAL_CONCURRENCY` | `8` | | Render 측 동시 AI 요청 수 (대기열 16, 최대 대기 10초) |
| `AI_TOTAL_TIMEOUT_MS` | `90000` | | 요청 하나의 전체 한도. 측정으로 65000에서 상향(로컬 검토 55초 + 큐 대기 10초 + 폴백 여유) |
| `GEMINI_ENABLED` | `false` | | Gemini 무료 API는 약관상 기밀 입력 금지라 운영 체인에서 제외. 켜지 않는다 |
| `LOG_REQUEST_BODY` / `LOG_RESPONSE_BODY` | `false` | | 항상 `false`. 본문 로그 기능 자체가 없고 명시용 |
| `RATE_LIMIT_REVIEW` | `10` | | 신청서 검토 분당 IP별(구간 요청과 종합 요청 합산). 긴 신청서 한 건이 최대 11회를 쓰며, 넘으면 화면이 기다렸다 이어서 보낸다 |
| `RATE_LIMIT_AI_HEAVY` | `3` | | 평가 분당 IP별. **운영 동작 변경:** `3006c0a`의 `RATE_LIMIT_LLM`(기본 10, 평가·검토·키워드 공통)을 대신한다(`RATE_LIMIT_LLM`은 더 읽지 않음). 같은 공인 IP 뒤의 사용자(학교·기관 NAT)는 **합쳐서** 분당 3건이다. 환경변수로 바꿀 수 있다: 부족하면 이 값을 올린다(예: `10`). `render.yaml`에 값이 고정되어 있으므로 Blueprint로 관리되는 서비스는 `render.yaml`을 고치고, 아니면 대시보드에서 바꾼다 |
| `RATE_LIMIT_KEYWORDS` | `10` | | 키워드 분당 IP별 |
| `RATE_LIMIT_SEARCH` | (코드 기본 30) | | 검색 분당 IP별. `render.yaml`에는 없음 |
| `NTIS_ALLOWED_IPS` | (대시보드, 선택) | | NTIS에 등록한 서버 IP(쉼표 구분). 설정하면 서버 시작 로그(`[startup] outbound IP`)의 나가는 IP가 목록에 없을 때 경고한다. 비워 두면 IP만 남긴다. NTIS는 IP를 최대 30개, 단일 주소로만 받는다(범위 불가) |
| `PORT` | Render가 지정 | | |

주의: 운영자가 켜고 끄는 값(`LOCAL_ENABLED`, `LOCAL_API_URL`, `GROQ_ENABLED`, `GROQ_PRIVACY_VERIFIED`, `OPENROUTER_ENABLED`, `OPENROUTER_PRIVACY_VERIFIED`, `LLM_PROVIDERS`)은 `render.yaml`에서 `sync: false`다. 값은 대시보드에만 있고, Blueprint 동기화가 대시보드 값을 덮어쓰지 않는다. 나머지 값은 `render.yaml`에 문자열로 고정되어 있다(대시보드에서 바꿔도 Blueprint 동기화 때 되돌아감). 서비스가 Blueprint로 관리되는지는 대시보드에서 확인한다. 머지 전에 Blueprint 미리보기(대시보드 Blueprints 화면의 변경 내용)로 이 파일이 받아들여지는지 확인한다.

## 2. `*_PRIVACY_VERIFIED` 설정 근거

환경변수 값 자체가 제공자의 보호를 보장하지는 않는다. 계정 설정을 실제로 확인한 뒤에만 `true`로 둔다.

- **Groq**: 2026-12-14에 사용자가 Groq 콘솔(Settings, Organization, Data Controls)에서 Zero Data Retention을 켰다. 현재 API 키를 발급한 계정은 사용자가 GitHub로 로그인하는 계정이다. 그래서 `GROQ_PRIVACY_VERIFIED=true`가 정당하다. 로컬 `.env`에는 이미 설정되어 있고, **Render에는 배포 시점에 대시보드에서 설정해야 한다.** 키를 다른 계정에서 다시 발급하면 그 계정에서 ZDR을 다시 확인해야 한다.
- **OpenRouter**: `false` 유지. 무료 모델 `nvidia/nemotron-3.5-super-vl:free`에는 무료 ZDR 엔드포인트가 없다. 따라서 평가·검토(기밀 가능) 폴백에서 제외되고 키워드에만 쓰인다.

## 3. 단계적 전환 순서

각 단계 사이에 `GET /api/admin/ai-status`(Bearer `ADMIN_TOKEN`)와 로그로 상태를 확인한다. 상태 확인 방법은 [OPERATIONS.md](docs/OPERATIONS.md) 5절.

1. **연구실에서 확인(완료).** 개발용 연구실 PC에서 `npm test`와 로컬 서비스 검증(`deploy/windows/*`, `node scripts/check-providers.js`). 개인 PC 이전 후 같은 검증은 개인 PC에서 `.\setup.cmd`로 다시 한다(개인 PC 실측 대기). 결과는 [docs/benchmarks/](docs/benchmarks/)와 [최종 보고서](docs/superpowers/reports/2026-12-14-llm-infra-report.md).
2. **클라우드 전용으로 배포(Tunnel 전).** 0절의 결정 B를 택한 경우에만. `LOCAL_ENABLED=false`, `GROQ_ENABLED=true`, `GROQ_PRIVACY_VERIFIED=true`, `OPENROUTER_ENABLED=true`(키워드), `OPENROUTER_PRIVACY_VERIFIED=false`. 배포 후 키워드, 동의 체크한 평가, 동의 없는 평가(503 + "운영자 AI 서버가 응답하지 않습니다 … 체크하면 외부 무료 AI로 처리됩니다" 안내여야 함)를 각각 확인한다.
3. **개인 PC 준비와 Tunnel 준비.** 개인 PC에서 [START-HERE.md](START-HERE.md)의 `.\setup.cmd`를 끝내고 보고서 번들을 연구실에서 검토·승인한다. 그 뒤 [docs/CLOUDFLARE.md](docs/CLOUDFLARE.md)의 14단계(개인 PC의 `deploy\windows\enable-tunnel.ps1`)를 따른다. Render에는 아직 반영하지 않는다.
4. **합성 데이터로 연결 확인.** 무인증 요청이 차단되는지, Service Token + Gateway 키로는 통과하는지 먼저 확인한다.
5. **Local 활성화.** `LOCAL_API_URL`, `LOCAL_API_KEY`, `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET`을 입력하고 `LOCAL_ENABLED=true`. 관리자 API에서 `local`이 enabled, breaker CLOSED인지 확인한다.
6. **관찰.** 개인 PC를 꺼(또는 GPU를 쓰는 프로그램을 켜 서비스를 양보시켜) 폴백 동작(동의 없으면 503, 동의 있으면 Groq)을 확인하고 다시 켠다. 며칠은 로그의 `fallback`, `errorCode`를 본다.

## 4. 롤백 절차

문제가 있으면 `main`을 `3006c0a`로 되돌려 재배포한다. 이전 버전은 아래 환경변수를 쓴다.

1. 되돌리기: `main`에서 `git revert`(머지 커밋이면 `-m 1`)로 `3006c0a` 상태를 복원하거나, Render 대시보드의 Manual Deploy에서 커밋 `3006c0a`를 선택해 배포한다. `git reset --hard` 후 force push는 쓰지 않는다.
2. 환경변수 복구(`3006c0a`의 `render.yaml` 기준):

| 변수 | 값 |
|---|---|
| `NTIS_API_KEY` | 그대로 |
| `LLM_PROVIDERS` | `groq,openrouter` |
| `GROQ_API_KEY` | 그대로 |
| `OPENROUTER_API_KEY` | 그대로 |
| `GEMINI_API_KEY` | 비워 둔다 (Gemini는 `GEMINI_ENABLED`가 `true`일 때만 쓰이며 켜지 않는다) |

3. 새 브랜치용 변수(`LOCAL_*`, `CF_ACCESS_*`, `GROQ_ENABLED`, `AI_*` 등)는 남겨 둬도 이전 버전이 읽지 않는다. 정리하려면 롤백이 안정된 뒤에 지운다.
4. 롤백 후 `https://<앱>.onrender.com`에서 키워드, 평가를 확인한다.

참고: 롤백 중에도 개인 PC의 Gateway는 계속 켜 둘 필요가 없다(`deploy\windows\06-stop.ps1`). Tunnel이 있다면 `cloudflared`와 Access 정책은 그대로 두거나 `deploy\windows\enable-tunnel.ps1 -Disable`로 중지한다. 이전 완료 전에는 현재 운영 서비스(`3006c0a`)를 중단하지 않는다.

## 5. NTIS API와 Render outbound IP

NTIS Open API는 허용 IP 목록만 받는다. **CIDR은 지원하지 않고 단일 IP만 등록된다.** Render 무료 플랜의 outbound IP는 고정이 아니다. 이 서비스의 outbound 범위는 `74.220.48.0/24`, `74.220.56.0/24`이며 그 안의 어느 주소든 나갈 수 있고 바뀔 수 있다. 사용자는 현재 IP `74.220.48.29`를 신청했다(승인 대기). 차단 시 증상과 대처는 [OPERATIONS.md](docs/OPERATIONS.md) 6절. 전용 IP는 유료 Pro 플랜에서만 제공되어 범위에서 제외했다.

## 6. 배포 전 점검표

- [ ] **가장 먼저: `main` 머지는 곧 운영 배포다(Render Auto-Deploy).** 머지 **전에** Render 대시보드(Environment)에 아래 값을 넣는다. 또는 Settings에서 Auto-Deploy를 끄고 머지한 뒤, 값을 넣고 수동 배포한다.
  - `GROQ_ENABLED=true`
  - `OPENROUTER_ENABLED=true`
  - `GROQ_PRIVACY_VERIFIED=true` (Groq ZDR 확인됨, 2절)
  - `OPENROUTER_PRIVACY_VERIFIED=false`
  - `LOCAL_ENABLED=false` (Tunnel 확인 전)
  - 넣지 않으면: 키워드는 `LLM_PROVIDERS` 호환 처리로 동작하지만, 평가·검토는 모든 사용자에게 503이다(0절).
- [ ] `npm test` 통과
- [ ] Render 대시보드의 비밀키 입력 여부(값은 출력하지 않는다)
- [ ] `GROQ_PRIVACY_VERIFIED` 설정이 의도와 일치(Groq ZDR 확인됨)
- [ ] `OPENROUTER_PRIVACY_VERIFIED=false`
- [ ] `LOCAL_ENABLED`는 Tunnel 확인 전까지 `false`
- [ ] 0절 결정(A 또는 B)을 사용자가 내렸는가

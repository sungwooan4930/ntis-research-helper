# 배포 가이드 (Render)

이 문서는 `feat/llm-infra-v1` 브랜치(LLM 인프라 v1)를 Render에 배포·전환·롤백하는 절차를 다룬다. 로컬 AI 서버는 **개인 PC**에서 운영한다(설치·운영은 [START-HERE.md](START-HERE.md)). 연구실 PC는 개발·검증 전용이며 서비스·터널을 운영하지 않는다. 비밀키 값은 어디에도 적지 않았고, 대시보드에만 입력한다. 보안 정책은 [SECURITY.md](SECURITY.md), 운영 절차는 [docs/OPERATIONS.md](docs/OPERATIONS.md)를 본다.

## 0. 먼저 읽을 것: 지금 이 브랜치를 배포하면 어떻게 되는가

현재 운영 중인 Render는 `main`의 `3006c0a`를 실행한다. 이 버전은 AI에 OpenRouter를 쓰고, 사용자 확인 결과 AI는 동작하며 검색은 NTIS IP 승인을 기다리는 중이다.

이 브랜치를 Cloudflare Tunnel 없이 배포하면 다음이 된다.

| 기능 | 동작 |
|---|---|
| 키워드 추천 (`/api/search-assist`) | 클라우드(Groq, OpenRouter)로 계속 동작. 공개 가능한 검색어라 동의가 필요 없다. |
| 과제 평가 (`/api/evaluate`) | 로컬이 없으므로 **사용자가 "외부 무료 AI 허용" 체크박스를 켠 경우에만** 동작한다. 그리고 `GROQ_PRIVACY_VERIFIED=true`일 때 Groq로만 처리된다. 체크하지 않은 사용자는 503(일시적 이용 불가)을 받는다. |
| 신청서 검토 (`/api/review`) | 평가와 같다. |
| NTIS 검색 (`/api/search`) | AI와 무관. NTIS IP 허용 여부에 달려 있다([OPERATIONS.md](docs/OPERATIONS.md) 6절). |

즉 Tunnel이 생기기 전에는 "평가·검토는 동의한 사용자 + Groq만"이라는 좁은 상태가 된다. 현재(`3006c0a`)는 동의와 무관하게 OpenRouter로 평가·검토가 동작하므로, 이 브랜치로 바꾸면 **일부 사용자에게는 기능이 줄어든다.** 이것은 미공개 연구계획서를 동의 없이 외부로 보내지 않기 위한 의도된 동작이다.

### 사용자가 결정해야 할 것

권장은 A.

- **A. 배포 보류(권장).** 개인 PC 이전과 Cloudflare Tunnel(연구실 승인과 도메인 필요, [docs/CLOUDFLARE.md](docs/CLOUDFLARE.md))이 준비될 때까지 `main` 머지·배포를 미룬다. 현재 운영은 `3006c0a`로 유지된다.
- **B. 지금 배포.** `GROQ_PRIVACY_VERIFIED=true`(Groq ZDR은 2026-12-14에 사용자가 콘솔에서 켬)로 배포하고, 화면에 "현재 AI 서버 미연결, 평가·검토는 외부 AI 허용에 체크한 경우에만 가능"이라는 안내를 분명히 띄운다. 이 UI 안내 문구는 아직 구현되어 있지 않다(체크박스 문구만 있음). 이 경우 필요한 작업이 남는다.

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
| `LOCAL_ENABLED` | `false` | | 개인 PC의 Tunnel 연결과 무인증 차단 확인 후에만 `true` |
| `LOCAL_API_URL` | `https://ai-api.example.com` | | Tunnel 공개 호스트 이름. 실제 도메인으로 교체 |
| `LOCAL_API_KEY` | (대시보드) | 예 | Gateway API Key. 기준 파일은 개인 PC의 `<데이터 폴더>\secrets\gateway-api-key.txt`(`local-gateway/.env`의 값은 보조) |
| `CF_ACCESS_CLIENT_ID` | (대시보드) | 예 | Cloudflare Service Token ID |
| `CF_ACCESS_CLIENT_SECRET` | (대시보드) | 예 | Cloudflare Service Token Secret |
| `GROQ_ENABLED` | `false` | | 사용 시 `true` |
| `GROQ_API_KEY` | (대시보드) | 예 | |
| `GROQ_MODEL` | `qwen/qwen3.8-27b` | | 단종되면 [OPERATIONS.md](docs/OPERATIONS.md) 4절 절차로 교체 |
| `GROQ_PRIVACY_VERIFIED` | `false` | | **ZDR 확인 후에만 `true`.** 아래 2절 |
| `OPENROUTER_ENABLED` | `false` | | 키워드 전용으로 사용 시 `true` |
| `OPENROUTER_API_KEY` | (대시보드) | 예 | |
| `OPENROUTER_MODEL` | `nvidia/nemotron-3.5-super-vl:free` | | 가격이 0이 아니면 시작 시 자동 비활성 |
| `OPENROUTER_PRIVACY_VERIFIED` | `false` | | **항상 `false`.** 이 무료 모델은 무료 ZDR 엔드포인트가 없다. 키워드(공개 정보) 전용 |
| `AI_PROVIDER_ORDER` | `local,groq,openrouter` | | 폴백 순서 |
| `AI_GLOBAL_CONCURRENCY` | `8` | | Render 측 동시 AI 요청 수 (대기열 16, 최대 대기 10초) |
| `AI_TOTAL_TIMEOUT_MS` | `90000` | | 요청 하나의 전체 한도. 측정으로 65000에서 상향(로컬 검토 55초 + 큐 대기 10초 + 폴백 여유) |
| `GEMINI_ENABLED` | `false` | | Gemini 무료 API는 약관상 기밀 입력 금지라 운영 체인에서 제외. 켜지 않는다 |
| `LOG_REQUEST_BODY` / `LOG_RESPONSE_BODY` | `false` | | 항상 `false`. 본문 로그 기능 자체가 없고 명시용 |
| `RATE_LIMIT_AI_HEAVY` | `3` | | 평가·검토 분당 IP별 |
| `RATE_LIMIT_KEYWORDS` | `10` | | 키워드 분당 IP별 |
| `RATE_LIMIT_SEARCH` | (코드 기본 30) | | 검색 분당 IP별. `render.yaml`에는 없음 |
| `PORT` | Render가 지정 | | |

주의: `render.yaml`의 `GROQ_ENABLED`, `GROQ_PRIVACY_VERIFIED`는 `false`로 두었다. 이 파일은 저장소에 올라가므로 안전한 기본값이다. 켜는 값은 배포 시점에 대시보드에서 바꾼다.

## 2. `*_PRIVACY_VERIFIED` 설정 근거

환경변수 값 자체가 제공자의 보호를 보장하지는 않는다. 계정 설정을 실제로 확인한 뒤에만 `true`로 둔다.

- **Groq**: 2026-12-14에 사용자가 Groq 콘솔(Settings, Organization, Data Controls)에서 Zero Data Retention을 켰다. 현재 API 키를 발급한 계정은 사용자가 GitHub로 로그인하는 계정이다. 그래서 `GROQ_PRIVACY_VERIFIED=true`가 정당하다. 로컬 `.env`에는 이미 설정되어 있고, **Render에는 배포 시점에 대시보드에서 설정해야 한다.** 키를 다른 계정에서 다시 발급하면 그 계정에서 ZDR을 다시 확인해야 한다.
- **OpenRouter**: `false` 유지. 무료 모델 `nvidia/nemotron-3.5-super-vl:free`에는 무료 ZDR 엔드포인트가 없다. 따라서 평가·검토(기밀 가능) 폴백에서 제외되고 키워드에만 쓰인다.

## 3. 단계적 전환 순서

각 단계 사이에 `GET /api/admin/ai-status`(Bearer `ADMIN_TOKEN`)와 로그로 상태를 확인한다. 상태 확인 방법은 [OPERATIONS.md](docs/OPERATIONS.md) 5절.

1. **연구실에서 확인(완료).** 개발용 연구실 PC에서 `npm test`와 로컬 서비스 검증(`deploy/windows/*`, `node scripts/check-providers.js`). 개인 PC 이전 후 같은 검증은 개인 PC에서 `.\setup.cmd`로 다시 한다(개인 PC 실측 대기). 결과는 [docs/benchmarks/](docs/benchmarks/)와 [최종 보고서](docs/superpowers/reports/2026-12-14-llm-infra-report.md).
2. **클라우드 전용으로 배포(Tunnel 전).** 0절의 결정 B를 택한 경우에만. `LOCAL_ENABLED=false`, `GROQ_ENABLED=true`, `GROQ_PRIVACY_VERIFIED=true`, `OPENROUTER_ENABLED=true`(키워드), `OPENROUTER_PRIVACY_VERIFIED=false`. 배포 후 키워드, 동의 체크한 평가, 동의 없는 평가(503이어야 함)를 각각 확인한다.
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

- [ ] `npm test` 통과
- [ ] Render 대시보드의 비밀키 입력 여부(값은 출력하지 않는다)
- [ ] `GROQ_PRIVACY_VERIFIED` 설정이 의도와 일치(Groq ZDR 확인됨)
- [ ] `OPENROUTER_PRIVACY_VERIFIED=false`
- [ ] `LOCAL_ENABLED`는 Tunnel 확인 전까지 `false`
- [ ] 0절 결정(A 또는 B)을 사용자가 내렸는가

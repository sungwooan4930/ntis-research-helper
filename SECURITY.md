# 보안·개인정보 정책

미공개 연구계획서를 다루는 서비스라서, "사용자가 허용하지 않은 외부 AI 제공자에게 원문을 보내지 않는다"가 최우선 규칙이다. 배포는 [DEPLOYMENT.md](DEPLOYMENT.md), 운영은 [docs/OPERATIONS.md](docs/OPERATIONS.md)를 본다.

## 1. 데이터 흐름

```text
브라우저
   │ HTTPS
   ▼
Render 백엔드 (server.js, lib/ai 오케스트레이터)
   │
   ├─ [로컬] HTTPS + Cloudflare Access Service Token + Gateway API Key
   │     ▼
   │   Cloudflare Tunnel → 개인 PC 127.0.0.1:8081 (Local Gateway)
   │     ▼  llama-server API Key
   │   127.0.0.1:9931 (llama-server, Qwen4-35B-A3B)
   │
   └─ [클라우드 폴백] Groq(ZDR 확인됨), OpenRouter(키워드만)
```

주의: `local_only`는 "외부 AI 제공자에게 원문을 보내지 않는다"는 뜻이다. 원문은 Render와 Cloudflare를 지난다. 사용자에게 "완전 오프라인" 또는 "외부 서버로 전송되지 않음"이라고 안내해서는 안 된다.

### 처리 모드

| 작업 | 모드 | 허용 제공자 |
|---|---|---|
| 평가, 검토 (기본) | `local_only` | 로컬만 |
| 평가, 검토 (사용자가 "외부 AI 허용" 체크) | `cloud_allowed` | 로컬 + `*_PRIVACY_VERIFIED=true`인 클라우드(현재 Groq만) |
| 키워드 | `public_keywords` | 로컬 + 활성화된 클라우드(Groq, OpenRouter). 공개 가능한 검색어이므로 동의 불필요 |

구현: `lib/ai/routing.js`. 로컬이 꺼져 있고 사용자가 동의하지 않았다면 평가·검토는 503으로 끝나며 원문은 외부로 나가지 않는다(통합 시험 시나리오 2, 4에서 확인, [검증 결과](docs/benchmarks/2026-12-14-e2e-and-quality.md)). `allowCloud`는 요청 본문에서 `true`(불리언)일 때만 인정한다.

### 제공자별 데이터 정책

| 제공자 | 상태 | 근거 |
|---|---|---|
| Local | 사용 | 원문·응답을 디스크에 저장하지 않음 |
| Groq | 사용 (평가·검토 폴백 포함) | 2026-12-14 사용자가 Groq 콘솔 Data Controls에서 ZDR 활성. 현재 키의 계정 기준 확인. **키를 다른 계정에서 재발급하면 ZDR을 다시 확인한다** |
| OpenRouter | 키워드 전용 | 무료 모델에 무료 ZDR 엔드포인트가 없어 `PRIVACY_VERIFIED=false` |
| Gemini 무료 | 운영 체인 제외 | 무료 약관이 민감·기밀 정보 제출을 금지 |

시작 후 6시간마다 모델 존재, 가격, OpenRouter ZDR 엔드포인트를 재검사한다. 확인 자체가 실패하면(`CHECK_FAILED`) OpenRouter의 `privacyVerified`는 낮춘다(fail closed).

## 2. 로그 정책

- AI 호출 로그(`lib/ai/log.js`)는 화이트리스트 필드만 한 줄 JSON으로 남긴다: `ts, requestId, task, provider, model, durationMs, queueMs, inputTokens, outputTokens, schemaValid, fallback, status, errorCode, privacyMode`.
- **원문, 프롬프트, 모델 응답, API 키, 헤더는 기록하지 않는다.** `LOG_REQUEST_BODY`, `LOG_RESPONSE_BODY`는 `false`이며 본문을 로그로 남기는 기능은 구현되어 있지 않다.
- `requestId`는 서버가 생성한다(클라이언트 값은 무시). 응답 헤더 `X-Request-Id`로 돌려준다.
- 통합 시험에서 합성 문서의 고유 문자열 30개와 인젝션 문구가 server stdout/stderr, Gateway 로그, llama-server 로그 어디에도 없음을 확인했다(0건). 한계: 고유 문자열 일치 기준이며 네트워크 구간 노출은 검증하지 않았다. 양성 대조군이 없다.
- 로그 파일 위치(개인 PC): `<데이터 폴더>\logs\`(기본 `%USERPROFILE%\NTISHelper\logs\`) (`gateway.out.log`, `gateway.err.log`, `llama-server.out.log`, `llama-server.err.log`, `watchdog.log`). 로테이션이 없으므로 가끔 크기를 확인한다.

## 3. 비밀키 3종 분리

세 비밀은 서로 다른 값을 쓴다. 하나가 노출돼도 다른 계층이 열리지 않게 하기 위함이다.

| 비밀 | 지키는 구간 | 보관 위치 |
|---|---|---|
| llama-server API Key | Gateway → llama-server | `<데이터 폴더>\secrets\llama-api-key.txt`(현재 사용자 전용 폴더). 시작 때 Gateway에 환경변수로 전달 |
| Gateway API Key | Render → Gateway | 기준 파일은 `<데이터 폴더>\secrets\gateway-api-key.txt`, Render의 `LOCAL_API_KEY`에 같은 값을 입력 |
| Cloudflare 터널 토큰 | cloudflared → Cloudflare | `<데이터 폴더>\secrets\cloudflared-token.txt`(사용자가 직접 만듦), 설치 후에는 서비스 등록 정보에도 남음 |
| Cloudflare Service Token | Render → Cloudflare Access | Render의 `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` |

그 밖의 비밀: `NTIS_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `ADMIN_TOKEN`(Render 대시보드).

- 개인 PC의 두 키(llama, Gateway)는 `deploy/windows/02-configure.ps1`·`05-start.ps1`(공용 함수 `Initialize-NtisSecrets`)이 무작위로 생성한다. 값을 출력하지 않고, 이미 있으면 덮어쓰지 않는다.
- `.env`와 `local-gateway/.env`는 `.gitignore`에 있다. 저장소, 문서, 채팅에 키를 붙여 넣지 않는다.
- 키가 노출됐다면 해당 키만 새로 발급해 교체한다. Gateway 키는 `local-gateway/.env`와 Render `LOCAL_API_KEY`를 같이 바꾸고, llama 키는 `llama-api-key.txt`와 `local-gateway/.env`를 같이 바꾼 뒤 llama-server를 재시작한다.

## 4. 방어 계층

| 계층 | 내용 |
|---|---|
| 네트워크 | Gateway는 `127.0.0.1`에만 바인딩(다른 HOST면 시작 거부). 외부 공개는 Cloudflare Tunnel + Access만 |
| 인증 | Gateway는 모든 추론 요청에 Bearer 키 필요(`/health`만 예외). 키 비교는 sha256 + `timingSafeEqual` |
| 허용 API | `POST /v1/tasks`(task는 `evaluation`/`review`/`review_summary`/`keywords`만), `GET /ready`, `GET /health`. 그 외 경로는 404. `model` 같은 임의 필드는 400 |
| 입력 제한 | 평가 15,000자(Groq로 보낼 때는 10,000자), 검토 한 구간 5,000자(신청서 전체 20,000자는 화면이 나눔), 종합 메모 6,000자, 키워드 3,000자 초과 시 413. 공급자 호출 없음 |
| 인젝션 | 문서를 데이터로 감싸고 시스템 지침을 분리. 출력은 JSON 스키마(Ajv)로 검증. 시험에서 시스템 프롬프트 누출 0건 |
| 동시성 | Gateway 동시 2, 대기열 4, 대기 10초 초과 시 429. Render 전역 동시 8 |
| Rate limit | 평가 분당 3, 검토(구간+종합) 분당 10, 키워드 분당 10, 검색 분당 30 (IP별) |
| 관리자 API | `ADMIN_TOKEN` 없으면 404, 있으면 Bearer 필요 |
| 유료 차단 | 가격이 0이 아닌 OpenRouter 모델은 코드에서 비활성(`PAID_MODEL`) |

## 5. 금지사항

| 금지 | 이유 |
|---|---|
| 동의 없는 평가·검토 원문을 클라우드 AI로 전송 | 미공개 연구계획서 보호 |
| `*_PRIVACY_VERIFIED=true`를 계정 설정 확인 없이 설정 | 환경변수는 보증이 아니라 운영자의 확인 표시 |
| OpenRouter를 평가·검토 폴백에 사용 | 무료 ZDR 엔드포인트 없음 |
| Gemini 무료 API를 운영 체인에 추가 | 약관상 기밀 입력 금지 |
| Cloudflare Quick Tunnel(`trycloudflare.com`) 사용 | Access 인증이 없고 재시작마다 URL이 바뀜 |
| Gateway를 `0.0.0.0`/외부 IP에 바인딩, 포트포워딩 | Gateway 인증만으로 외부에 노출됨 |
| 로그에 원문·응답·키 기록, `LOG_*_BODY=true` 도입 | 정책 위반. 기능도 없다 |
| 세 비밀키를 같은 값으로 재사용 | 하나의 유출이 전 구간 개방으로 이어짐 |
| 키·토큰을 저장소/문서/이슈에 커밋 | 유출 |
| `taskkill /IM node.exe`처럼 이름으로 프로세스 일괄 종료 | PC의 모든 Node 프로세스를 죽임. `stop-local.ps1`이나 PID로만 종료 |
| 유료 모델 활성화, 무료 플랜 슬립 우회용 반복 호출 | 비용 0 목표와 Render 약관 |
| 추측으로 모델·정책을 교체 | [OPERATIONS.md](docs/OPERATIONS.md) 4절 승인 흐름을 따른다 |

## 6. 알려진 한계

- Render와 Cloudflare 구간에서는 원문이 복호화되어 처리된다(TLS 종단). 신뢰 대상이다.
- Cloudflare Tunnel은 아직 구성되지 않았다([docs/CLOUDFLARE.md](docs/CLOUDFLARE.md)). 그때까지 로컬 AI는 Render에서 접근할 수 없다.
- `local-gateway/.env`는 NTFS 권한을 따로 제한하지 않는다(`secrets` 폴더만 제한). 개인 PC는 단일 사용자 계정으로 운영한다고 가정한다.
- `LLAMA_BASE_URL`이 loopback인지는 검사하지 않는다. 잘못 입력하면 연구 원문이 다른 호스트로 갈 수 있으므로 `.env`를 고칠 때 `127.0.0.1`을 유지한다(후속 조치 대상).
- 홈과 안내 페이지에는 Google AdSense 스크립트가 있고, 외부 스크립트는 같은 페이지의 입력을 읽을 수 있다. 그래서 신청서·연구과제 입력은 외부 스크립트를 CSP로 막은 `public/proposal.html`에만 두고, 내용을 브라우저 저장소에 쓰지 않는다. 홈의 검색어와 검색어 추천 문장은 광고가 있는 페이지에서 입력받는다.
- `/api/whoami`는 인증 없이 Render의 outbound IP를 알려 준다(진단용, 비밀 아님). 이 IP는 NTIS에 등록하는 정보라 노출 위험이 낮다.

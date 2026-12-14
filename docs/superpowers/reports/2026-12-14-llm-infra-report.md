# LLM 인프라 v1 최종 보고서 (2026-12-14)

브랜치 `feat/llm-infra-v1`, 기준 운영 커밋 `3006c0a`. 계획: `docs/superpowers/plans/2026-12-14-llm-infra.md`, 스펙: `docs/superpowers/specs/2026-12-14-llm-infra-plan-v1.md`. 문서 색인은 [README.md](../../../README.md).

## 1. 요약

- 이전: 서버가 Ollama·Groq·Gemini·OpenRouter를 `lib/llm.js` 한 곳에서 순서대로 호출. 개인정보 구분 없음.
- 현재: `lib/ai` 오케스트레이터가 작업(평가·검토·키워드)과 개인정보 모드에 따라 제공자를 고르고, 로컬 Gateway를 거친 연구실 Qwen4-35B-A3B를 우선 사용한다. 평가·검토는 사용자 동의 + 검증된 클라우드(현재 Groq)일 때만 외부로 폴백한다. 출력은 JSON 스키마로 검증하고, 서킷 브레이커와 전역 동시성 제한이 있으며, 로그에는 메타데이터만 남는다.
- **운영 위치 변경:** 실제 서비스용 로컬 AI 서버는 개인 PC로 옮긴다([10절](#10-개인-pc-이전)). 아래 1~9절의 "연구실 PC"는 이전 전 개발·검증 환경에서 한 일이다.
- **Cloudflare Tunnel은 활성화되지 않았다.** 따라서 이 브랜치의 로컬 경로는 연구실 PC 안에서만 검증됐고, Render에서 로컬을 쓰는 구성은 실제로 시험하지 못했다.

## 2. 변경 파일

저장소 전체 변경은 `git diff --stat 3006c0a..HEAD` 기준 103개 파일(이 문서 커밋 전).

| 영역 | 파일 | 내용 |
|---|---|---|
| 오케스트레이터 | `lib/ai/*.js`, `lib/ai/providers/{chat,local-gateway}.js`, `lib/ai/schemas/*.json` | 설정, 레지스트리, 라우팅(개인정보 모드), 서킷 브레이커, 동시성 제한, 오류 정책, 검증(Ajv), 상태 점검(6시간), 메타 로그, 키워드 휴리스틱 폴백 |
| Local Gateway | `local-gateway/*` | 인증, 입력 제한, 동시 2·대기열 4·대기 10초, 취소 전파, 메타 로그, `.env.example` |
| 서버 | `server.js`, `public/*` | 새 라우트 3개(`/api/evaluate`, `/api/review`, `/api/search-assist`), 관리자 상태 API, 동의 체크박스, 오류 메시지, 개인정보 안내 |
| 제거 | `lib/llm.js`, `lib/llm-errors.js`, `lib/providers/*`, 관련 테스트 | 구 다중 제공자 코드 |
| 운영 스크립트 | `scripts/{start-local,stop-local,watchdog,install-autostart,uninstall-autostart,init-local-secrets,lib-local}.ps1` | 시작·중지·유지보수 모드·감시·자동 실행·비밀키 생성 |
| 점검·측정 도구 | `scripts/{check-providers,benchmark-local,diagnose-review,e2e-local,make-synthetic-proposals}.js` | 제공자 점검, 동시성 벤치마크, 통합·장애·품질 시험 |
| 시험 | `test/ai/*`, `test/gateway/*`, `test/server-ai.test.js`, `test/fixtures/proposals/*`(합성 30건) | 단위·통합 |
| 설정 | `.env.example`, `render.yaml`, `package.json` | 새 환경변수와 기본값 |
| 문서(이번 작업) | `README.md`(수정), `DEPLOYMENT.md`, `SECURITY.md`, `docs/CLOUDFLARE.md`, `docs/OPERATIONS.md`, `local-gateway/cloudflared.example.yml`, 이 보고서 | |
| 측정 기록 | `docs/benchmarks/2026-12-14-local-concurrency.md`, `docs/benchmarks/2026-12-14-e2e-and-quality.md` | |

## 3. 기능

1. **개인정보 라우팅**: 평가·검토 기본 `local_only`, 동의 시 `cloud_allowed`(검증된 제공자만), 키워드 `public_keywords`.
2. **제공자 체인**: `local → groq → openrouter`(순서 환경변수). OpenRouter는 키워드 전용(무료 ZDR 엔드포인트 없음). Gemini 제외. 유료 모델은 코드에서 차단.
3. **장애 대응**: 오류 코드별 폴백·차단기 정책, 쿨다운, HALF_OPEN 시험 1건(유실 시 만료), 전체 실패 시 평가·검토는 503, 키워드는 휴리스틱.
4. **검증**: 출력 JSON 스키마 검증, 수정본 분량은 소프트 경고. 프롬프트 인젝션 방어 지침.
5. **운영**: 시작·중지·유지보수 모드, 30초 Watchdog(먹통·적재 지연 감지), 관리자 상태 API, 6시간 모델·가격·ZDR 점검.
6. **모델 교체는 자동이 아님**: 사라지거나 유료가 되면 비활성화하고, 교체는 사람의 승인 흐름(스펙 11.2).

## 4. 실제 테스트 결과

### 단위·통합 (`npm test`)

182건 모두 통과(실패 0, 취소 0, 건너뜀 0). 외부 호출 없이 fetch 목킹.

### 로컬 동시성 ([상세](../../benchmarks/2026-12-14-local-concurrency.md))

환경: RTX 3060 12GB, llama-server(Qwen4-35B-A3B IQ2_XXS, ctx 64K), Gateway 동시 2, 대기열 4, 대기 10초. 합성 문서 약 1,000자. 표본이 레벨당 4~8건이라 방향성 근거일 뿐이다.

| 동시 | 평가 p95 (direct) | 검토 p95 (direct) | 합산 TPS | VRAM 최대 | OOM |
|---|---|---|---|---|---|
| 1 | 13.2 s | 33.0 s | 56 | 약 10.7 GiB | 0 |
| 2 | 16.2 s | 47.5 s | 90 | 약 10.7 GiB | 0 |
| 4 | 25.7 s | 62.6 s | 117 | 약 10.7 GiB | 0 |

- Gateway는 동시 4 이상에서 평가 429 50~94%, 검토 75~94%(설계대로의 OVERLOADED).
- 취소 후 슬롯 회수: 70 ms. VRAM 회수는 측정하지 않았다.
- `MAX_CONCURRENT_REQUESTS=2`는 스펙 규칙("검토 p95 45초 충족 최대값")으로는 1이지만 **문서화된 예외로 2를 유지**했다. 근거는 벤치마크 문서의 결정 절.
- 측정에 따라 검토 로컬 타임아웃 40초에서 55초, `AI_TOTAL_TIMEOUT_MS` 65000에서 90000으로 올렸다.

### 통합·장애·보안 ([상세](../../benchmarks/2026-12-14-e2e-and-quality.md))

- 시나리오 15/15 통과: 정상 3기능, 동의 없이 로컬 정지 시 503(외부 호출 0), 동의 + Groq 검증 시 Groq 폴백, Gateway 정지, 입력 초과 413, Gateway 인증·경로·`model` 필드 거부(401/401/404/400), 인젝션 3건 시스템 프롬프트 누출 0, 취소 전파, 로그에 문서 고유 문자열 0건, 유료 모델 설정 차단, 복구.
- 품질(로컬, 30건): 평가 30/30, 검토 30/30, 한자 혼입 0. 지연 p50 평가 11.1초, 검토 16.5초. 같은 문서 3회 반복 시 총점 편차 최대 1.
- 이름 가린 비교(6건): Groq가 평가 점수가 약간 높고 빠르다(1.3~2.2초 대 10~13초). 형식·한자 오류는 양쪽 모두 없다. 문장 품질은 응답 저장 금지 정책 때문에 평가하지 않았다.
- 검토 프롬프트 수정(Task 14): 분량 지시를 넣어 검토 실패가 0/30이 됐다(수정 전 직접 호출 1/30, 동시 2는 0/30).
- `node scripts/check-providers.js`(문서화 작업 중 실행): groq 모델 존재·합성 호출 성공(키워드 5개), openrouter 모델 존재·무료·무료 ZDR 없음·합성 호출 성공(키워드 3개), local은 정지 상태라 NOT_READY.

## 5. 이번 작업 이후 사용자와 정한 사항

- **Groq ZDR**: 2026-12-14 사용자가 Groq 콘솔(Settings, Organization, Data Controls)에서 켰다. 키 발급 계정은 GitHub 로그인 계정. 로컬 `.env`는 `GROQ_PRIVACY_VERIFIED=true`. **Render에는 배포 시점에 설정해야 한다.** 다른 계정에서 키를 다시 발급하면 ZDR을 재확인한다.
- **OpenRouter**: `PRIVACY_VERIFIED=false` 유지. 키워드만 사용.
- **NTIS IP**: 단일 IP만 허용(CIDR 불가). 사용자가 `74.220.48.29`를 신청함(승인 대기). Render outbound 범위 `74.220.48.0/24`, `74.220.56.0/24`. 변경 시 절차는 [OPERATIONS.md](../../OPERATIONS.md) 6절. `/api/whoami` 유지.
- **Cloudflare Tunnel**: 보류. 기관 승인과 도메인(연 1~2만원 또는 위임 하위 도메인) 필요. Quick Tunnel 금지.
- **배포 상태**: 운영은 `main`의 `3006c0a`(OpenRouter AI, 검색은 NTIS IP 승인 대기). 이 브랜치를 Tunnel 없이 배포하면 평가·검토는 동의한 사용자의 Groq 경로로만 동작한다. 보류 또는 `GROQ_PRIVACY_VERIFIED=true` + UI 안내 배포 중 선택은 사용자 결정([DEPLOYMENT.md](../../../DEPLOYMENT.md) 0절).

## 6. 사고 공개

Task 9 구현 중 구현자가 멈춘 테스트를 정리하려고 `taskkill /IM node.exe`를 실행했다. 이 명령은 PC의 모든 Node 프로세스를 종료한다. 당시 다른 Node 프로세스는 없어 피해는 없었다. 이후 모든 작업에서 이름 기반 일괄 종료를 금지하고 `stop-local.ps1`이나 자신이 띄운 PID만 쓰도록 했다.

## 7. 미확인 사항

- **Render에서 로컬 경로 전체**(Render → Cloudflare → Gateway)는 시험하지 못했다. 합성 데이터로 서버·Gateway를 같은 PC에서 연결한 시험만 했다.
- **자동 실행**: `install-autostart.ps1`은 실행하지 않았다. S4U 세션(session 0)에서 GPU에 접근해 llama-server가 모델을 올릴 수 있는지 시험하지 않았다. 이 방식은 개인 PC 이전에서 로그온 시 시작(`09-autostart`, 관리자 불필요)으로 대체되었다(10절).
- 무인증 접근 차단(CLOUDFLARE.md 13단계)은 Tunnel이 없어 실행하지 못했다. 문서의 curl 명령은 Gateway 인증 시험(401 등)만 로컬에서 같은 방식으로 확인된 상태다.
- Task 13의 검토 실패 14~25%는 수정 전 상태로 Gateway 경유 동시 부하에서 재현하지 못했다. 원인 진단은 직접 호출 기준이며, 프롬프트 수정 후 0/30이다. 원래 현상의 원인이 완전히 확인된 것은 아니다.
- Groq 호출 실패의 원인 코드는 로그에 남지 않아, 한도 소진이라는 설명은 추정이다(20초 간격이면 12/12 성공).
- 이름 가린 비교는 문장 품질을 평가하지 않았다(응답 비저장 제약).
- 15,000자 근처 긴 입력, Render 콜드 스타트, 네트워크 지연은 측정하지 않았다.
- 시험은 합성 문서만 사용했다. 실제 연구계획서 분포는 확인하지 못했다.
- VRAM 회수(abort 후)와 다른 `MAX_CONCURRENT_REQUESTS` 값(1, 3)의 Gateway 직접 비교는 하지 않았다.
- 로그에 양성 대조군이 없어(알려진 누출을 심어 탐지되는지 확인하지 않음) "0건"의 검출력은 보장되지 않는다.

## 8. 남은 위험

1. **검토 수정본 분량(알려진 미해결)**: 프롬프트에 분량 지시를 넣어 실패는 사라졌지만 목표보다 짧다. p50 968자, 30건 중 17건이 1,000자 미만이라 소프트 경고(`REVISED_LENGTH_OUT_OF_RANGE`)가 약 57%에서 뜬다. 프롬프트는 로컬·클라우드가 공유하므로 조정 시 클라우드 출력도 확인해야 한다(예: 1,400~1,700자 요청).
2. **배포 직후 기능 축소**: Tunnel 전 배포하면 동의하지 않은 사용자는 평가·검토를 쓸 수 없다. UI 안내 문구는 구현되어 있지 않다.
3. **NTIS IP**: outbound IP가 범위 안에서 바뀌면 검색이 502가 된다. 그때마다 수동 재등록이 필요하다. 전용 IP는 유료.
4. **Groq 무료 한도**: 폴백이 불안정할 수 있다(간헐적 503/한도). 로컬이 꺼진 시간에는 동의 사용자 평가가 실패할 수 있다.
5. **검토 지연**: 동시 2에서 실패를 포함한 p95가 목표 45초를 넘길 수 있다(예외로 문서화).
6. **단일 PC 의존**: 정전, 연구실 GPU 사용, 기관 정책 변경에 영향을 받는다. Watchdog은 5회 연속 실패하면 멈춘다.
7. **보안 후속 항목(미수정)**: `LLAMA_BASE_URL` 루프백 제한 없음, `local-gateway/.env` ACL 미제한, 프론트 `errorHtml` 비이스케이프, 관리자 API 레이트리밋 없음, Watchdog 로그 로테이션 없음.
8. **Task 레저의 기타 이월 항목**(저위험): 서킷 브레이커의 늦은 실패/성공 결과 처리, HALF_OPEN 시험 후 정책 `none` 코드의 차단 지속(최대 약 60초), 휴리스틱 키워드의 1글자 조사 제거 오류(예: 정확도가 정확으로), 입력 공백만으로 된 문자열 허용, 일부 테스트 공백(쿨다운·비활성 상태 등), 일부 시험의 로그 출력, 평가 스크립트의 약한 검사(클라우드 0건 확인이 공허하게 통과할 수 있음) 등.

## 9. 사용자가 직접 해야 하는 수동 설정

| 항목 | 내용 |
|---|---|
| Render 환경변수 | 비밀키 입력, `GROQ_ENABLED`, `GROQ_PRIVACY_VERIFIED=true`(배포 결정 후), `OPENROUTER_ENABLED`, `ADMIN_TOKEN` |
| 배포 결정 | 보류 또는 배포(DEPLOYMENT.md 0절). `main` 머지·푸시 승인 |
| NTIS | `74.220.48.29` 승인 확인. 이후 IP가 바뀌면 재신청 |
| Cloudflare | 기관 승인, 도메인, Zero Trust, Service Token 발급, Tunnel 구성(CLOUDFLARE.md) |
| 자동 실행 | 개인 PC에서 `deploy\windows\09-autostart.ps1 -Enable`(관리자 불필요, 로그온 시 시작). 로그온 후 `/health` 확인(개인 PC 실측 대기). 옛 `scripts\install-autostart.ps1`(S4U, 관리자)은 더 쓰지 않는다 |
| 계정 | Groq 키 재발급 시 ZDR 재확인. OpenRouter는 변경 없음 |
| UI | (선택) 클라우드 허용 안내 문구, 검토 분량 프롬프트 재조정 |

## 10. 개인 PC 이전

계획: `docs/superpowers/plans/2026-12-14-personal-pc-migration.md`, 설계: [개인 PC 이전 설계](../specs/2026-12-14-personal-pc-migration-design.md). 대학 네트워크와 연구실 자산 사용 문제로 실제 서비스용 로컬 AI 서버를 개인 PC(RTX 3070 8GB, RAM 16GB, Windows 11)로 옮긴다. 연구실 PC는 개발·검증 전용이며 서비스, 터널, SSH, VPN, 원격접속을 운영하지 않는다. 이 절의 모든 "검증"은 연구실 PC에서 한 것이고 **개인 PC에서는 아직 아무것도 실행하지 않았다.**

### 10.1 만든 것 (Task 1~11)

| Task | 산출물 |
|---:|---|
| 1 | PC별 설정(`config/local.json`, gitignore)과 하드웨어 프로필(`lab-rtx3060-12g`, `personal-rtx3070-8g`) |
| 2 | llama-server 인자 생성, 서비스 LoRA 정책(허용 목록 = 한국어 LoRA sha256 하나) |
| 3 | `05-start`, `06-stop`, `watchdog`: 설정 기반 시작·중지, GPU 양보(남의 프로세스는 종료하지 않음), 5분 재시도 |
| 4 | Gateway의 실제 컨텍스트 기반 입력 한도와 안내 문구(`INPUT_TOO_LONG`) |
| 5 | `00-diagnose`: 하드웨어·모델·llama.cpp 탐색(읽기만), 민감정보 가림(redact) |
| 6 | `01-install`, `02-configure`: 의존성, 기존 모델·llama.cpp 연결, 필요 시 공식 릴리스 설치(승인 후) |
| 7 | `03-optimize`: 컨텍스트 16K 우선 단계적 탐색, 중단 후 재개 |
| 8 | `04-benchmark`, `07-test`: 설정 기반 벤치마크·통합 테스트, 한국어 LoRA 품질 게이트 |
| 9 | `make-report`, `setup`(`.\setup.cmd`): 보고서와 비밀 제외 번들 ZIP, 단계별 재시작 |
| 10 | `08-update`(검증 태그, 자동 롤백), `10-rollback`, `09-autostart`(로그온 시), `make-package` |
| 11 | `enable-tunnel`과 외부 연결 게이트(`deploy/lib/tunnel-gate.js`), `START-HERE.md`, 운영 문서 개인 PC 기준 갱신 |

### 10.2 연구실에서 검증한 것

별도 데이터 폴더(`D:\NTISHelper-labtest`)와 lab 프로필로 개인 PC용 스크립트를 실제로 실행했다. 기존 `C:\LocalLLM` 개인 채팅 환경은 바꾸지 않았다.

- 진단, 설정 파일 검증, 짧은 최적화(`-Quick`), 벤치마크, 통합 테스트, 보고서·번들 생성이 연구실 GPU(RTX 3060 12GB)에서 끝까지 동작했다. 번들 ZIP에는 비밀·로그·원본 진단·설정 파일이 없고(json, md만), 홈 경로가 남으면 생성을 거부한다.
- 업데이트와 롤백 리허설: 태그 기반 업데이트, 테스트 실패 시 자동 롤백, ZIP 설치본의 git 전환과 되돌리기, 사용자 파일 보존, 서비스 복원, 다른 드라이브 간 이동 경로.
- GPU 양보(다른 llama-server가 있으면 시작 거부)와 watchdog 자동 복구(llama-server를 종료하면 재시작).
- 비밀 제외 패키지: 가짜 키 파일을 심으면 패키지가 거부된다.
- 외부 연결 게이트: 연구실 labtest 설정에서 `enable-tunnel.ps1`을 실행하면 토큰 파일이 없어 `cloudflared 토큰 파일 없음`을 출력하고 종료 코드 4로 끝난다. 이 과정에서 cloudflared 설치, 서비스 명령, 토큰 파일 생성은 하지 않았다. 게이트 로직은 단위 테스트로 확인했다(7일 초과, 건너뜀 `null`은 통과 아님 등).
- `npm test` 전체 통과.

연구실에서는 8GB VRAM 환경을 재현하지 않았다. 연구실의 속도·메모리 수치(위 4절 등)는 RTX 3060 12GB에서의 값이며 개인 PC에 적용하지 않는다.

### 10.3 남은 일 (개인 PC에서 해야 확인되는 것)

| 항목 | 상태 |
|---|---|
| 개인 PC에서 `.\setup.cmd` 실행(한국어 LoRA 복사 후) | 개인 PC 실측 대기 |
| 보고서 번들(`reports\<ts>-bundle.zip`)을 연구실로 가져와 검토, 설정·코드 개선, 태그 | 대기 |
| 16K 컨텍스트가 8GB에서 가능한지, 지연 목표 충족 여부 | 개인 PC 실측 대기 |
| 한국어 LoRA 적용 후 한자 혼입 0건, 스키마 성공률 | 개인 PC 실측 대기 |
| 로그온 자동 시작(`09-autostart`) 동작 | 개인 PC 실측 대기 |
| Cloudflare 터널 승인과 연결(`enable-tunnel`), 13단계 무인증 차단 테스트, Render `LOCAL_ENABLED` | 연구실 승인 대기. 승인 전에는 실행하지 않는다 |
| `main` 머지, Render 변경 | 별도 사용자 승인. 이전이 끝나기 전에는 현재 운영(`3006c0a`)을 중단하지 않는다 |

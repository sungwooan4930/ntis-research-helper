# 운영 가이드

**개인 PC**의 로컬 AI(llama-server + Local Gateway)와 Render 서버를 운영하는 절차이다. 처음 설치와 일상 조작은 [START-HERE.md](../START-HERE.md)를 따른다. 이 문서는 그 뒤의 운영·점검 참고이다. 비밀키 값은 문서에 적지 않는다. 연구실 PC는 개발·검증 전용이라 서비스나 터널을 운영하지 않는다(연구실 PC에서의 옛 `C:\LocalLLM` 개인 채팅 환경은 이 문서의 대상이 아니다).

개인 PC에서 서비스를 켜 두는 시간대의 동작과 정책: "PC가 켜져 있을 때만 서비스", 로그온 때 자동 시작, 개인 채팅 서버·게임 등이 GPU를 쓰면 서비스가 양보한다(시작 거부, 남의 프로세스는 종료하지 않음). 양보 중 사이트는 기존 정책대로 동작한다(동의 없으면 503 안내, 동의 + 검증된 Groq이면 폴백). 이 PC에서의 성능 수치는 개인 PC 실측 대기이다.

| 구성요소 | 위치 |
|---|---|
| llama-server (Qwen4-35B-A3B) | `127.0.0.1:9931`. 실행 인자는 `config\local.json`과 하드웨어 프로필에서 생성 |
| Local Gateway | `127.0.0.1:8081`, `local-gateway/server.js` |
| 데이터 폴더 | 기본 `%USERPROFILE%\NTISHelper\`(`config\local.json`의 `dataDir`) |
| 로그 | `<데이터 폴더>\logs\` (`gateway.out.log`, `gateway.err.log`, `llama-server.out.log`, `llama-server.err.log`, `watchdog.log`) |
| PID, 플래그 | `<데이터 폴더>\run\*.pid`, `<데이터 폴더>\maintenance.flag`, `<데이터 폴더>\logs\watchdog-gaveup.flag` |
| 비밀 | `<데이터 폴더>\secrets\`(`llama-api-key.txt`, `gateway-api-key.txt`, 터널 사용 시 `cloudflared-token.txt`), `local-gateway\.env` |
| 보고서·백업 | `<데이터 폴더>\reports\<타임스탬프>\`, `...-bundle.zip`, `<데이터 폴더>\backups\<타임스탬프>\` |

## 1. 시작, 중지, 유지보수 모드

저장소 루트(START-HERE 기준 `C:\ntis-research-helper`)에서 실행한다. 아래 `powershell -File ...`은 실행 정책 때문에 막히면 `powershell -NoProfile -ExecutionPolicy Bypass -File ...`로 쓴다.

### 최초 1회: 비밀키 생성

```powershell
powershell -File deploy/windows/05-start.ps1   # 비밀키가 없으면 시작 때 자동 생성
```

(`scripts/init-local-secrets.ps1`은 같은 로직만 따로 실행하는 호환 래퍼이다.) llama 키와 Gateway 키를 무작위로 만들고 `local-gateway/.env`를 채운다. 이미 있으면 덮어쓰지 않으며 값은 출력하지 않는다.

### 시작

```powershell
powershell -File deploy/windows/05-start.ps1 [-NoWatchdog] [-ConfigPath <경로>]
```

(`scripts/start-local.ps1`은 이 스크립트로 위임하는 호환 래퍼이다. 설정은 `config/local.json`.) llama-server가 없으면 GPU를 점검한 뒤 설정의 경로·인자로 숨김 창에서 직접 시작하고(PID는 `run\llama.pid`) `/health`가 200이 될 때까지 최대 180초 기다린 뒤, Gateway를 시작한다. 이미 실행 중이면 `[SKIP]`으로 넘어간다(여러 번 실행해도 안전). 모델 적재에 1~3분쯤 걸린다. Watchdog이 없으면 함께 시작한다(`-NoWatchdog`로 생략). 종료 코드 0이 성공, 3은 설정 없음 또는 **GPU 양보**이다. GPU 양보는 다른 llama-server(개인 채팅 서버 등)가 실행 중이거나 VRAM이 부족할 때 "개인 채팅 서버(또는 GPU를 쓰는 프로그램)를 먼저 종료하세요"를 출력하고, 남의 프로세스는 건드리지 않는다.

상태 확인:

```powershell
curl.exe -s http://127.0.0.1:9931/health     # llama-server (적재 중에는 503)
curl.exe -s http://127.0.0.1:8081/health     # Gateway: {"status":"ok"}
```

### 중지 = 유지보수 모드

```powershell
powershell -File deploy/windows/06-stop.ps1
```

`<데이터 폴더>\maintenance.flag`를 만들고(Watchdog이 재시작하지 않도록), 기록된 PID의 Gateway와 `llama-server`를 종료한다. 점검, 모델 교체, GPU를 다른 작업에 쓸 때 사용한다. **중지하는 동안 Render는 평가·검토를 클라우드(동의한 사용자, Groq)로 돌리거나 503을 낸다.** 점검이 끝나면 `-Resume`으로 돌려놓는다.

### 재개

```powershell
powershell -File deploy/windows/06-stop.ps1 -Resume
```

`maintenance.flag`를 지우고 `05-start.ps1`을 실행한다. 플래그만 수동으로 지워도 Watchdog이 다음 주기(30초)에 시작한다.

### 프로세스 종료 시 주의

`taskkill /IM node.exe`처럼 이름으로 일괄 종료하지 않는다. PC의 모든 Node 프로세스가 죽는다. 항상 `06-stop.ps1`이나 자신이 띄운 PID만(llama-server도 이름이 아니라 `run\llama.pid` + CommandLine 확인으로만) 종료한다(개발 중 한 번 발생한 사고이며 피해는 없었다).

## 2. Watchdog과 자동 실행

### Watchdog

`deploy/windows/watchdog.ps1`(`scripts/watchdog.ps1`은 호환 래퍼)은 30초마다 llama-server와 Gateway를 확인하고 비정상이면 `05-start.ps1`을 실행한다. 테스트용 매개변수: `-IntervalSec`, `-MaxIterations`, `-YieldRetrySec`(기본 300).

| 상태 | 동작 |
|---|---|
| llama-server 없음 | 즉시 `05-start.ps1` |
| 다른 프로그램이 GPU 사용 중(05-start 종료 코드 3) | 실패로 세지 않고 사유를 로그에 남긴 뒤 300초 간격으로 재시도 |
| llama-server `/health` 503(적재 중) | 최대 10분 대기, 넘으면 먹통으로 보고 종료 후 재시작 |
| llama-server 프로세스는 있는데 응답 없음 | 연속 3회(약 90초) 후 종료, 재시작 |
| Gateway 없음/`/health` 실패 | `05-start.ps1` |
| `maintenance.flag` 존재 | 아무것도 하지 않고 대기 |
| 재시작 5회 연속 실패 | `watchdog-gaveup.flag` 기록 후 중단 |

로그는 `<데이터 폴더>\logs\watchdog.log`.

### `watchdog-gaveup.flag`가 생겼을 때

Watchdog이 5번 연속 복구에 실패해 멈춘 상태이다. 자동 복구는 더 이상 시도하지 않는다.

1. 원인 확인: `watchdog.log`의 마지막 줄들, `llama-server.err.log`, `gateway.err.log`. 흔한 원인은 GPU 메모리 부족(다른 프로그램이 VRAM 사용), 모델 파일 문제, `local-gateway/.env` 누락, 포트 충돌이다.
2. 원인을 고친다.
3. 수동으로 `powershell -File deploy/windows/05-start.ps1`이 성공(종료 코드 0)하는지 확인한다.
4. `<데이터 폴더>\logs\watchdog-gaveup.flag`를 삭제한다. Watchdog이 실행 중이면 카운터가 리셋되어 재개되고, 아니면 Watchdog을 다시 시작한다.

### 로그온 때 자동 실행 (관리자 불필요)

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File deploy\windows\09-autostart.ps1 -WhatIf    # 등록될 내용만 출력
powershell -NoProfile -ExecutionPolicy Bypass -File deploy\windows\09-autostart.ps1 -Enable     # Y/N 후 작업 'NTIS-AI-Local' 등록
powershell -NoProfile -ExecutionPolicy Bypass -File deploy\windows\09-autostart.ps1 -Disable    # Y/N 후 해당 작업만 제거
```

현재 사용자가 로그온하면(30초 지연) `05-start.ps1`이 llama-server, Gateway, Watchdog을 시작한다. 로그온 시점에 GPU가 사용 중이어도 Watchdog이 함께 떠서 5분마다 다시 시도한다. 대화형 로그온 방식이라 관리자 권한이 필요 없고, 옛 S4U(로그인 없이 시작) 방식의 GPU 접근 문제를 피한다. 옛 `scripts\install-autostart.ps1`(S4U, 관리자)로 만든 같은 이름의 작업이 있으면 `-Enable`이 승인 후 교체한다. Windows가 거부하면 관리자 PowerShell에서 `scripts\uninstall-autostart.ps1`을 실행한 뒤 다시 `-Enable` 한다.

**개인 PC 실측 대기:** 개인 PC에서의 자동 시작은 아직 확인되지 않았다. 등록 후 로그오프/재부팅하고 로그온한 뒤 2~3분 뒤 `curl.exe -s http://127.0.0.1:8081/health`가 `{"status":"ok"}`인지 본다.

## 업데이트, 롤백, 보고서 순환

자세한 단계와 종료 코드는 [START-HERE.md](../START-HERE.md) 6~7절.

- 업데이트: `deploy\windows\08-update.ps1`(`-CheckOnly`로 확인만). 검증 태그(`v<날짜>.<n>`)만 받고, 실패하면 자동 롤백한다. 종료 코드 0 성공, 10 이미 최신, 2 거부, 3 GPU 사용 중, 4 실패 후 복구 성공, 5 복구도 실패, 1 기타 오류.
- 롤백: `deploy\windows\10-rollback.ps1`(`-To <백업 폴더>`, `-Auto`).
- 자동 시험에서 Y/N을 건너뛰는 방법(`NTIS_TEST_MODE=1` + `-AllowDownload`, 둘 다 있어야 함)은 [리허설 기록](benchmarks/2026-12-14-lab-setup-rehearsal.md)의 "시험 전용 자동 응답"에 있다. 실제 운영에서는 쓰지 않는다.
- 백업(`<데이터 폴더>\backups\<타임스탬프>\`)에는 `.env`와 `local.json`의 복사본이 들어 있으므로 비공개로 둔다. 오래된 백업은 손으로 지워도 된다(자동 삭제 없음).
- 보고서: `deploy\windows\make-report.ps1`(setup 끝에서 자동 실행). `reports\<타임스탬프>-bundle.zip`은 비밀을 지운 json·md뿐이다. 연구실로 가져가면 코드 개선, 태그, 개인 PC의 `08-update`로 이어진다.
- 외부 연결(Cloudflare 터널): [CLOUDFLARE.md](CLOUDFLARE.md)의 "개인 PC에서 연결"과 `deploy\windows\enable-tunnel.ps1`. 게이트 조건을 모두 만족하고 사용자가 승인한 뒤에만 진행한다.

## 3. 개인 채팅 서버와의 관계

개인 PC의 기존 개인 채팅 환경(자신의 모델, llama.cpp, 설정)은 서비스와 별개이며 서비스 스크립트는 그것을 수정하거나 종료하지 않는다. 서비스는 자기 데이터 폴더의 llama-server 인자와 API 키 파일(`secrets\llama-api-key.txt`)로 따로 뜬다. 두 가지가 GPU를 동시에 쓸 수는 없으므로 개인 채팅을 하려면 먼저 `06-stop.ps1`로 서비스를 멈추고(점검 모드), 끝나면 `06-stop.ps1 -Resume`으로 되돌린다. 개인 채팅 서버를 켜 둔 채 `05-start.ps1`을 실행하면 GPU 양보(종료 코드 3)로 시작이 거부된다.

## 4. 모델 단종, 교체 절차 (스펙 11.2)

무료 모델은 예고 없이 사라지거나 유료로 바뀐다. 서버는 시작 시와 6시간마다 모델 존재, 가격, OpenRouter ZDR 엔드포인트를 검사한다.

- 모델이 목록에서 사라지거나(`MODEL_NOT_FOUND`) 유료가 되면(`PAID_MODEL`) 해당 제공자는 자동으로 비활성화된다. 대신 새 모델로 **자동 교체하지 않는다.** 관리자 API의 `disabledReason`과 로그의 `errorCode`로 알 수 있다.
- 조회 자체가 실패하면(`CHECK_FAILED`) 아무것도 바꾸지 않는다(OpenRouter 개인정보 검증 표시만 낮춘다).

교체는 승인 흐름을 모두 거친 뒤에만 한다.

```text
새 무료 모델 발견
   → 가격·데이터 정책 검사 (가격 0, 필요한 경우 ZDR, 약관)
   → JSON 지원 검사
   → 합성 문서 테스트
   → 한국어·평가 품질 검사
   → 관리자(사용자) 승인
   → 허용 목록 등록 (환경변수 변경)
```

실무 절차:

1. 후보 모델 ID를 정하고, 임시로 로컬 `.env`의 `GROQ_MODEL` 또는 `OPENROUTER_MODEL`만 바꿔 `node scripts/check-providers.js`를 실행한다. 모델 존재, 가격, 합성 키워드 호출 결과가 한 줄씩 나온다(무료 모델에 소량 호출, 키는 출력하지 않음).
2. 평가·검토는 `test/fixtures/proposals`의 합성 문서로 `node scripts/e2e-local.js quality`와 이름 가린 비교(`blind`)를 돌려 형식 오류, 한자 혼입, 점수 분포를 본다. 결과를 기존 기록(`docs/benchmarks/2026-12-14-e2e-and-quality.md`)과 비교한다.
3. 사용자가 승인하면 Render 대시보드의 `GROQ_MODEL`/`OPENROUTER_MODEL`을 바꾸고 `render.yaml`, `.env.example`, `lib/ai/config.js`의 기본값을 같은 커밋으로 맞춘다.
4. **Groq 모델을 바꾸면 ZDR 설정이 모델과 무관한지 확인한다.** OpenRouter는 새 모델에 무료 ZDR 엔드포인트가 있을 때만 `PRIVACY_VERIFIED`를 `true`로 올릴 수 있다. 확인 없이 올리지 않는다. 분당 토큰 한도도 모델마다 다르므로 `lib/ai/registry.js`의 `GROQ_MAX_INPUT_CHARS`(평가 10,000자)를 합성 글로 다시 재서 맞춘다.
5. 로컬 모델(llama-server) 교체는 `config\local.json`의 `modelPath`와 프로필을 바꾸고(`deploy\windows\02-configure.ps1`, `03-optimize.ps1`), `LLAMA_MODEL_ALIAS`(기본 `ntis-local-qwen4`)를 맞춘 뒤 `deploy\windows\04-benchmark.ps1`로 `MAX_CONCURRENT_REQUESTS`를 다시 정한다. 개인 PC에서 값이 달라질 수 있다.

## 5. 상태 확인과 지표

### 관리자 상태 API

```bash
curl -s -H "Authorization: Bearer $ADMIN_TOKEN" https://ntis-research-helper.onrender.com/api/admin/ai-status
```

응답: 제공자별 `enabled`, `disabledReason`, `breaker`(CLOSED/OPEN/HALF_OPEN/DISABLED)와 Render 전역 `limiter` 통계(실행 중, 대기 중). `ADMIN_TOKEN` 없이는 401, 서버에 설정이 없으면 404. Render 무료 플랜은 재시작하면 프로세스 내 통계가 사라진다.

### 로그에서 보는 값

Render 로그(대시보드)와 Gateway 로그(`gateway.out.log`)는 한 줄 JSON이다: `provider, model, task, durationMs, queueMs, inputTokens, outputTokens, schemaValid, fallback, status, errorCode, privacyMode, requestId`. 원문과 응답은 없다. Gateway 로그 집계 예(PowerShell):

```powershell
# Gateway 요청 상태별 건수 (ok / 429 / 오류 등)
$l = Get-Content "$env:USERPROFILE\NTISHelper\logs\gateway.out.log" | Where-Object { $_ -like '{*' } | ForEach-Object { $_ | ConvertFrom-Json }
$l | Group-Object status | Select-Object Name, Count
```

Render 쪽 집계는 Render 로그 검색에서 `"fallback":true`, `"errorCode":"ALL_FAILED"`를 센다.

### 한도 소진 (무료 API)

- 증상: 로그에 `errorCode":"RATE_LIMITED"`, 키워드가 휴리스틱 키워드로 떨어짐, 폴백이 `ALL_FAILED`. 기록상 Groq 무료 한도에 걸린 것으로 보이는 사례가 있었다(호출 간 20초 간격이면 12/12 성공, 정확한 한도와 원인 코드는 확인하지 못했다).
- 서버 동작: 해당 제공자를 쿨다운(Retry-After 또는 기본 60초)하고 다음 제공자로 넘어간다. 쿨다운이 끝나면 시험 요청 1건으로 복구를 확인한다.
- 대응: 로컬이 정상이면 사용자 영향이 작다. 반복되면 스펙 24장 기준("무료 API 한도 반복 소진 → 향후 유료 전환 검토")으로 사용자에게 보고한다. 유료는 자동으로 켜지 않는다(코드가 차단).

### 스펙 24장 지표별 대응

| 운영 지표 | 확인 방법 | 권장 대응 |
|---|---|---|
| 하루 AI 요청 300건 이하 | 로그의 일별 요청 수 | 현재 구성 유지 |
| 하루 300~1,000건 | 시간대별 요청 수, `queueMs` | 피크 시간대 대기열·처리량 분석 |
| 로컬 대기열 초과율 5% 이상 | Gateway 로그의 429(OVERLOADED) 비율, 관리자 API `limiter` | 동시성·컨텍스트 최적화. 벤치마크상 동시 4 이상에서 429가 50% 이상 |
| 로컬 OOM 반복 | `llama-server.err.log`, Watchdog 재시작 횟수 | 슬롯, KV 캐시 설정 재검토. 벤치마크 VRAM 최대 약 10.7 GiB(12GB 카드), OOM 0건 |
| 신청서 검토 p95 45초 초과 | Gateway 로그 `durationMs`(task=review) | 출력·입력 토큰, 배치 최적화. 현재 검토 로컬 타임아웃 55초, 벤치마크 동시 2에서 실패 포함 p95가 목표 초과 |
| Cloud 폴백 비율 10% 이상 지속 | `fallback:true` 비율 | 로컬 장애·부하 원인 분석(`watchdog.log`, `/health`) |
| 무료 API 한도 반복 소진 | `RATE_LIMITED` 빈도 | 향후 유료 전환 검토(사용자 결정) |
| Render 콜드 스타트 이탈 증가 | 첫 요청 지연 문의 | 향후 호스팅 변경 검토 |
| 개인 PC의 다른 GPU 사용(게임 등)에 지장 | 사용자 보고 | 서비스가 자동 양보한다. 필요하면 1절 유지보수 모드로 가동 시간 조정 |
| 외부 연결 중단 필요 | 사용자·기관 통보 | `LOCAL_ENABLED=false`, `enable-tunnel.ps1 -Disable`(Tunnel 서비스 제거), 필요 시 클라우드 폴백도 검토 |
| 광고 수익 발생 | AdSense | 인프라·운영 권한 재평가 |

### 타임아웃과 동시성 (측정으로 정한 값)

아래 값과 위 표의 VRAM·p95 수치는 **연구실 PC(RTX 3060 12GB)에서 측정한 값**이다. 개인 PC(RTX 3070 8GB)에서는 개인 PC 실측 대기이며, `04-benchmark.ps1` 결과로 다시 정한다.

| 항목 | 값 | 비고 |
|---|---|---|
| 로컬 타임아웃 평가/검토/키워드 | 30초/55초/5초 | 검토는 40초에서 상향 |
| 클라우드 타임아웃 | 25초/30초/10초 | |
| `AI_TOTAL_TIMEOUT_MS` | 90000 | 65000에서 상향 |
| Gateway `MAX_CONCURRENT_REQUESTS` | 2 | 스펙 규칙(검토 p95 45초 충족 최대값은 1)에 대한 **문서화된 예외**. [벤치마크](benchmarks/2026-12-14-local-concurrency.md)의 결정 절 참고 |
| Gateway 대기열 / 최대 대기 | 4 / 10초 | |

## 6. NTIS 검색 502: 허용 IP가 아닙니다

- **증상**: 검색이 502를 반환하고(`NTIS 검색 처리 중 오류가 발생했습니다.`), Render 서버 로그에 "접근 허용 IP가 아닙니다"가 보인다.
- **원인**: NTIS Open API는 등록된 IP에서 온 요청만 받는다. 허용 목록은 **단일 IP만** 받고 CIDR은 안 된다. Render 무료 플랜의 outbound IP는 고정되지 않는다. 이 서비스의 outbound 범위는 `74.220.48.0/24`와 `74.220.56.0/24`이고 그 안의 어느 주소든 쓸 수 있으며 바뀔 수 있다. 사용자는 현재 IP `74.220.48.29`를 신청했다.
- **확인**: 브라우저에서 `https://ntis-research-helper.onrender.com/api/whoami`를 연다. `{"outboundIp":"..."}`가 지금 Render가 외부로 나가는 IP이다. 이 엔드포인트는 서버가 `api.ipify.org`를 호출해 얻은 값을 그대로 돌려주는 진단용이며, 유지한다. (슬립에서 깨어난 직후와 이후의 IP가 다른지도 이 값으로 비교한다.)
- **조기 발견**: 서버는 시작할 때마다 Render 로그에 `[startup] outbound IP: <주소>`를 남긴다. Render 환경변수 `NTIS_ALLOWED_IPS`(쉼표 구분, 예: `74.220.48.29`)를 넣어 두면, 목록에 없는 IP로 시작할 때 경고 줄이 함께 남는다.
- **조치**: 그 IP가 NTIS에 등록된 IP와 다르면 NTIS OpenAPI → 정보변경 신청 화면에서 새 IP를 추가해 신청한다. 신청하면 다시 승인을 받아야 하고, 승인까지 검색이 막힐 수 있다.
- **범위 전체 등록은 불가 (2026-12-15 확인)**: NTIS 서버IP정보 입력란은 **최대 30개**, 숫자와 점만 받는다. 위 두 범위(512개)를 다 넣을 수 없으므로, 지금 쓰는 IP 하나를 등록하고 로그로 지켜보는 방식을 택했다. 등록 목록의 `74.220.48.024`·`74.220.56.024`는 범위가 아니라 단일 주소로 해석되며 쓰이지 않는다. 다음 정보변경 때 함께 지워도 된다.
- **한계와 대안**: 고정 outbound IP(전용 IP)는 Render 유료 Pro 플랜에서만 제공되어 범위에서 제외했다. NTIS가 승인한 고정 IP `165.132.82.131`은 연구실 PC의 주소라, 그 PC를 중계로 쓰려면 연구실 승인이 필요하다. 개인 PC는 집 인터넷(유동 IP)이라 NTIS 중계용으로 맞지 않는다.
- 검색이 502가 아니라 503/504면 IP 문제가 아니라 NTIS 서버 장애나 지연이다(`NTIS 서버에 연결할 수 없습니다` / `시간 초과`).

## 7. 자주 묻는 점검

| 증상 | 먼저 볼 것 |
|---|---|
| 평가·검토가 "일시적 이용 불가"(503) | 로컬이 꺼졌고 사용자가 외부 AI 허용에 체크하지 않음(개인 PC가 꺼졌거나 GPU를 양보 중일 수 있음). `/health` 확인, `05-start.ps1` |
| 동의했는데도 503 | `GROQ_ENABLED`/`GROQ_PRIVACY_VERIFIED`가 Render에서 `true`인지, 관리자 API에서 groq breaker가 OPEN인지(쿨다운 60초) |
| 검토 결과 수정본 분량 경고 | 해소됨. 검토가 고칠 문단만 돌려주도록 바뀌어 이 경고는 더 나오지 않는다 |
| Gateway 401 | `LOCAL_API_KEY`(Render)가 `<데이터 폴더>\secrets\gateway-api-key.txt`의 값과 다름 |
| llama-server 401 | `LLAMA_API_KEY`가 `llama-api-key.txt`와 다름 |
| 시작 로그에 `openrouter=disabled(PAID_MODEL)` | 모델이 유료로 바뀜. 4절 절차 |

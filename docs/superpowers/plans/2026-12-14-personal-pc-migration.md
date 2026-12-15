# 개인 PC 운영 이전 자동화 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 개인 PC(RTX 3070 8GB/16GB)에서 에이전트 없이 설치·진단·최적화·벤치·테스트·실행·업데이트·자동실행·롤백·보고가 가능한 `deploy/windows/` 패키지를 만들고, 연구실 PC에서 전체 흐름을 리허설한다.

**Architecture:** 판단 로직(설정 검증, llama 인자 생성, LoRA 정책, 후보 격자·선정, 게이트, 보고서·마스킹, 태그 선택)은 `deploy/lib/*.js` 순수 함수로 두고 `node --test`로 검증한다. OS 작업(프로세스, nvidia-smi, 작업 스케줄러, winget, git)은 `deploy/windows/*.ps1`(PowerShell 5.1)이 맡고 `node deploy/cli.js <명령>`으로 판단 로직을 호출한다. 기존 `scripts/*.ps1`·벤치·e2e는 설정 기반으로 일반화해 재사용한다.

**Tech Stack:** Node ≥18(기존), PowerShell 5.1, llama.cpp 공식 릴리스(b13171+), git, 기존 의존성만(ajv, dotenv, express…).

**Spec:** `docs/superpowers/specs/2026-12-14-personal-pc-migration-design.md` (상위: `docs/superpowers/specs/2026-12-14-llm-infra-plan-v1.md`)

## Global Constraints

- 신규 npm 의존성 금지. 유료 API·호스팅 금지.
- llama-server·Gateway는 `127.0.0.1`에만 바인딩(서비스 포트 9931/8081). 0.0.0.0·포트포워딩·방화벽 변경 금지.
- 관리자 권한 작업, 다운로드·설치, 외부 연결 활성화, 설정 적용, 업데이트·롤백은 대화형 `Y/N` 확인 후에만. `-Yes` 스위치가 있어도 관리자 작업·외부 연결은 확인 생략 불가.
- 모든 스크립트 재실행 안전. 덮어쓰기 전 `backups\<ts>\`에 백업. 사용자 기존 파일(모델, LoRA, 개인 llama.cpp, 개인 설정) 수정·삭제 금지.
- 프로세스 종료는 서비스 PID 파일 + 명령줄 검증으로 자신이 시작한 것만. `taskkill /IM`, 이름 기반 일괄 종료 금지(서비스 llama-server도 PID로).
- lab 프로필은 현 검증값 그대로: `-c 65536 -ctk q8_0 -ctv q8_0 --moe-cache-mib 1024 -ub 1024 -fa on --jinja --load-mode mmap --lazy-mode on`, `--fit` 기본, LoRA `qwen4-35b-a3b-multilingual-fix.gguf`, 별칭 `qwen4-35b-a3b,ntis-local-qwen4`, `--api-key-file`.
- 서비스 LoRA 기본 빈 배열. 허용 = 한국어 LoRA sha256 고정값 + 사용자 명시 지정. 그 외 거부.
- 저장소·ZIP·보고서·로그 금지 항목: API 키, Cloudflare 토큰, `.env`, `config/local.json`, GGUF/LoRA, 연구계획서·요청/응답 원문, `node_modules`. 보고서 경로의 사용자 홈은 `~`로 치환.
- 데이터 디렉터리 기본 `%USERPROFILE%\NTISHelper\` (`secrets\`, `logs\`, `run\`, `reports\<ts>\`, `backups\`, `llama.cpp\`, `state\`).
- 컨텍스트 우선순위: 16384(슬롯 1) → 8192(실효 입력 한도 자동 축소, "16K 미달" 표시) → 실패 보고. 16K는 지연 목표 미달이어도 우선.
- PC 사용: 로그온 자동 시작, GPU 점유(서비스 외 llama-server 또는 VRAM 부족) 시 양보, Watchdog 300초 간격 재시도, 로그만.
- 지연 목표(계획 v1): 평가 p95 ≤30s, 검토 p95 ≤45s, 키워드 p95 ≤5s.
- LoRA 유지 조건: 30건 스키마 성공 ≥29/30 AND (한자 0건 OR (한자 ≤ LoRA 없음의 절반 AND 한자 ≤ 전체의 10%)) AND LoRA 없는 설정보다 두 지표 모두 나쁘지 않음. (2026-12-15 개정: 개인 PC에서 LoRA 1/30 vs 없음 12/30인데 "한자 0건" 때문에 제거 권고가 나온 오판 수정) 시간 초과 등 모델 출력 없는 요청 실패는 두 지표에서 제외하고(응답한 요청 기준), 한쪽이라도 10% 초과면 판정 불가.
- 연구실 PC: 터널·SSH·VPN·원격접속 설치 금지. 리허설은 `D:\NTISHelper-labtest`, 종료 후 연구실 스택 원상 복구.
- `git push`·태그 푸시·main 머지는 이 계획에서 실행하지 않음(명령만 출력).

## Review Focus

1. 개인 채팅 llama-server가 9931이 아닌 다른 포트로 떠 있는 상태에서 `05-start` → 서비스가 시작을 거부하고 그 프로세스는 살아 있어야 함. → Task 3 `gpu-guard: foreign llama-server blocks start`.
2. Engram lazy-mmap은 정상적으로 SSD 페이지 인을 일으킴 → 페이지 인 속도로 후보를 제외하면 모든 후보가 탈락. 제외는 "가용 RAM < 2GB 지속" 또는 "페이지파일 사용량 증가 > 512MB"로만. → Task 7 `optimize: page-ins alone do not exclude`.
3. 8K 컨텍스트에서 9,000자 검토 요청 → 추론 전에 413 + "현재 AI 서버 기준 최대 약 N자". → Task 4 `gateway: over-context review → INPUT_TOO_LONG with limitChars`.
4. 업데이트 중 `npm ci` 실패(네트워크 끊김) → 이전 태그·`local.json`·Gateway `.env` 복구, 서비스 재시작. → Task 10 `update: failed install triggers rollback`.
5. 무검열 LoRA가 `local.json` 서비스 LoRA 목록에 수동으로 들어감(해시 불일치) → 런처가 시작 거부. → Task 2 `lora-policy: unknown hash rejected even if listed`.

---

### Task 1: 설정 계층 `deploy/lib/config.js`

**Files:**
- Create: `deploy/lib/config.js`, `deploy/cli.js`, `config/local.example.json`, `config/profiles/lab-rtx3060-12g.json`, `config/profiles/personal-rtx3070-8g.json`, `test/deploy/config.test.js`
- Modify: `.gitignore` (+ `config/local.json`)

**Interfaces:**
- Produces: `loadLocalConfig(path?: string) -> Config` (기본 `config/local.json`; 없으면 `ConfigError('NOT_CONFIGURED')`), `resolveDataDir(config) -> string`(`%USERPROFILE%` 확장), `loadProfile(name) -> Profile`, `CONFIG_VERSION = 1`.
- `Config` 필드: `version, dataDir, profile, llamaServerPath, modelPath, servicePorts:{llama:9931,gateway:8081}, serviceLoras:[] , overrides:{ctx?, parallel?, ctk?, ctv?, ub?, nCpuMoe?, moeCacheMib?}, secretsDir?`(기본 `<dataDir>\secrets`).
- `Profile` 필드: `name, ctx, parallel, ctk, ctv, ub, moeCacheMib, fit, extraArgs[], minFreeVramMib, grid?{ctx[],kv[],ub[],nCpuMoe[],parallel[]}`.
- `deploy/cli.js config --json` → 병합된 설정(JSON) 출력(비밀값 없음).

- [ ] **Step 1: 실패 테스트** — `config: missing file → NOT_CONFIGURED`, `config: unknown key rejected`, `config: ports must be 1024-65535 and host fixed loopback (no host field accepted)`, `config: dataDir expands %USERPROFILE%`, `config: overrides merge over profile`, `profile: lab values equal Global Constraints lab flags`(ctx 65536, ctk/ctv q8_0, ub 1024, moeCacheMib 1024, fit true), `profile: personal grid ctx = [16384, 8192, 4096]`.
- [ ] **Step 2:** `node --test test/deploy/config.test.js` → FAIL.
- [ ] **Step 3:** 구현. 검증은 ajv(기존 의존성)로 스키마 검사. personal 프로필 grid: `ctx [16384,8192,4096]`, `kv ["q8_0","f16"]`, `ub [512,256,1024]`, `nCpuMoe [null,8,16,24]`(null=`--fit`만), `parallel [1,2]`, `moeCacheMib 512`, `minFreeVramMib 7000`. lab `minFreeVramMib 10000`.
- [ ] **Step 4:** 테스트 PASS, `npm test` 전체 PASS.
- [ ] **Step 5:** commit `feat(deploy): PC별 설정·하드웨어 프로필`

### Task 2: llama 실행 인자와 LoRA 정책 `deploy/lib/llama-args.js`

**Files:**
- Create: `deploy/lib/llama-args.js`, `deploy/lib/lora-policy.js`, `test/deploy/llama-args.test.js`, `test/deploy/lora-policy.test.js`
- Modify: `deploy/cli.js` (+ `llama-args`)

**Interfaces:**
- Consumes: `Config`, `Profile` (Task 1).
- Produces: `buildLlamaArgs(config, profile, { apiKeyFile, loras }) -> string[]`; `KOREAN_LORA_SHA256`(연구실 파일 `C:\LocalLLM\models\lora\qwen4-35b-a3b-multilingual-fix.gguf`의 sha256 전체값을 구현 시 계산해 상수로 고정); `checkServiceLoras(entries:[{path, sha256}], config) -> {ok, rejected:[{path, reason}]}`; CLI `node deploy/cli.js llama-args --json` → `{exe, args}`(LoRA 해시는 CLI가 계산, 거부 시 exit 2 + 이유 출력).
- 항상 포함: `--host 127.0.0.1 --port <llama>`, `-a qwen4-35b-a3b,ntis-local-qwen4`, `--jinja -fa on --load-mode mmap --lazy-mode on`, `--api-key-file`, `-np <parallel>`. `nCpuMoe`가 숫자면 `--n-cpu-moe N`, null이면 생략(`--fit` 기본).

- [ ] **Step 1: 실패 테스트** — `llama-args: lab profile contains exact validated flags`(위 Global Constraints 목록 포함, `--host 127.0.0.1`), `llama-args: never 0.0.0.0 even if override tries`, `llama-args: nCpuMoe null omits flag`, `llama-args: no --lora when serviceLoras empty`, `lora-policy: korean hash accepted only when listed`, `lora-policy: unknown hash rejected even if listed`, `lora-policy: file missing → rejected`.
- [ ] **Step 2:** FAIL 확인.
- [ ] **Step 3:** 구현.
- [ ] **Step 4:** PASS + `npm test`.
- [ ] **Step 5:** commit `feat(deploy): 서비스 llama 인자 생성과 LoRA 허용 정책`

### Task 3: 설정 기반 시작·중지·Watchdog과 GPU 양보

**Files:**
- Create: `deploy/windows/lib/common.ps1`, `deploy/windows/05-start.ps1`, `deploy/windows/06-stop.ps1`, `deploy/windows/watchdog.ps1`, `deploy/lib/gpu-guard.js`, `test/deploy/gpu-guard.test.js`
- Modify: `scripts/start-local.ps1`, `scripts/stop-local.ps1`, `scripts/watchdog.ps1`, `scripts/lib-local.ps1`, `scripts/init-local-secrets.ps1` → 새 스크립트로 위임하는 얇은 래퍼(중복 로직 제거), `docs/OPERATIONS.md` 명령 갱신

**Interfaces:**
- Consumes: CLI `config --json`, `llama-args --json`.
- Produces (PS, `common.ps1`): `Get-NtisConfig`, `Get-ServiceProcess -Role llama|gateway`(PID 파일 `<dataDir>\run\<role>.pid` + CommandLine 검증), `Test-GpuAvailable -> @{ok; reason}`, `Write-NtisLog`.
- `deploy/lib/gpu-guard.js`: `decideGpu({ processes:[{pid, name, commandLine}], servicePids:[], freeVramMib, minFreeVramMib }) -> {ok, reason:'FOREIGN_LLAMA'|'LOW_VRAM'|null}` (PS가 `Get-CimInstance Win32_Process`·`nvidia-smi --query-gpu=memory.free` 결과를 JSON으로 넘김).
- `05-start.ps1 [-NoWatchdog]`: maintenance.flag 있으면 중지 상태 유지, GPU 거부 시 exit 3 + 안내 문구 "개인 채팅 서버(또는 GPU를 쓰는 프로그램)를 먼저 종료하세요". 비밀키 없으면 생성(기존 init-local-secrets 로직 이동, 데이터 디렉터리 `secrets\`, ACL 사용자 한정).
- `06-stop.ps1 [-Resume]`: 기존 의미 유지.
- `watchdog.ps1`: 기존 30초 상태 확인 + GPU 양보 상태면 300초 간격으로 `05-start` 재시도, 양보 사유 로그. `watchdog-gaveup.flag` 삭제 시 카운터 리셋(기존 결함 수정).

- [ ] **Step 1: 실패 테스트** — `gpu-guard: foreign llama-server blocks start`(다른 포트 llama-server PID가 servicePids에 없음), `gpu-guard: own service pid is not foreign`, `gpu-guard: low vram → LOW_VRAM`, `gpu-guard: ok when free`.
- [ ] **Step 2:** FAIL 확인 → **Step 3:** 구현.
- [ ] **Step 4: 연구실 실검증** — 연구실 `config/local.json`(gitignore) 작성: lab 프로필, `llamaServerPath C:\LocalLLM\llama.cpp\llama-server.exe`, 모델·LoRA 현 경로, `secretsDir C:\LocalLLM\secrets`, `dataDir C:\LocalLLM`. `05-start` → `/health` 200, Gateway 401/200 확인 → `06-stop` → 프로세스 없음. 연구실 채팅 서버(`C:\LocalLLM\scripts\qwen4-server.ps1 -NoBrowser`)를 띄운 상태에서 `05-start` → exit 3, 채팅 서버 생존 확인 → 채팅 서버는 자신이 띄운 PID로 종료. Watchdog `-MaxIterations` 짧게 실행해 양보 로그 확인.
- [ ] **Step 5:** `npm test` PASS, commit `feat(deploy): 설정 기반 시작·중지·Watchdog, GPU 양보`

### Task 4: 컨텍스트 기반 입력 한도 (Gateway → Render)

**Files:**
- Modify: `local-gateway/inference.js`, `local-gateway/server.js`, `local-gateway/health.js`, `lib/ai/providers/local-gateway.js`, `server.js`(413 문구), `test/gateway/*.test.js`, `test/server-ai.test.js`

**Interfaces:**
- Gateway 시작 시와 `/health` 호출 시 llama `GET /props`의 `default_generation_settings.n_ctx`(슬롯당) 조회·캐시(60초).
- `checkContextBudget({ task, text, nCtx, tokenize }) -> { ok, promptTokens, limitChars }`: `tokenize`는 llama `POST /tokenize`(메시지 전체를 chat template 적용 없이 system+user 결합 문자열로 근사), `promptTokens + maxOutputTokens + 64 > nCtx`이면 `ok:false`. `limitChars = floor((nCtx - maxOutputTokens - 64 - systemTokens) * charsPerToken)`, `charsPerToken`은 해당 요청 텍스트의 실측 비율.
- 초과 시 Gateway 응답 413 `{ error: { code: 'INPUT_TOO_LONG', limitChars } }`. Render 로컬 provider는 `AIError('INPUT_TOO_LONG', …, { limit: limitChars })`. `server.js` 413 문구: `현재 AI 서버 기준 최대 약 ${limit.toLocaleString()}자까지 분석할 수 있습니다.` (limit 없으면 기존 문구).
- Gateway `/health`(인증 필요) 응답에 `{ nCtx, effectiveMaxChars: { evaluation, review, keywords } }`(작업별 정적 한도와 컨텍스트 추정 중 작은 값) 추가.

- [ ] **Step 1: 실패 테스트** — `gateway: over-context review → INPUT_TOO_LONG with limitChars`(nCtx 8192, tokenize 스텁 9000토큰), `gateway: within budget passes to llama`, `gateway: /props failure → falls back to static limits (no 413 from budget)`, `provider: 413 body limitChars → AIError.limit`, `server: 413 message uses limit when present`.
- [ ] **Step 2:** FAIL → **Step 3:** 구현 → **Step 4:** PASS + `npm test`.
- [ ] **Step 5:** commit `feat(gateway): 실제 컨텍스트 기반 입력 한도와 안내 문구`

### Task 5: 진단 `00-diagnose.ps1`

**Files:**
- Create: `deploy/windows/00-diagnose.ps1`, `deploy/lib/redact.js`, `test/deploy/redact.test.js`

**Interfaces:**
- `00-diagnose.ps1 [-OutDir]`: node 없이 동작(순수 PS). 수집: CPU(Win32_Processor), GPU(`nvidia-smi --query-gpu=name,memory.total,memory.free,driver_version --format=csv,noheader`), 드라이버가 지원하는 CUDA(`nvidia-smi` 헤더), RAM 총량·가용(Win32_OperatingSystem), 메모리 속도(Win32_PhysicalMemory), 페이지파일(Win32_PageFileUsage), 디스크 여유, OS 빌드, node/git/winget 버전, GGUF·LoRA·`llama-server.exe` 탐색(사용자 지정 경로 + `%USERPROFILE%`, 각 고정 드라이브 루트 depth 4, 파일명·크기·수정일만; 해시는 LoRA만), 각 llama-server `--version`. 출력 `<dataDir>\reports\<ts>\diagnostics.json` + 콘솔 요약.
- `redact.js`: `redactReport(obj|string, { home }) -> same type` — 홈 경로 → `~`, 키 패턴(`gsk_`, `sk-or-`, `sk-`, 32자 이상 hex/base64 연속, `Bearer …`) → `[REDACTED]`. 보고서 생성(Task 9)에서 사용.

- [ ] **Step 1: 실패 테스트** — `redact: home path → ~`, `redact: api key patterns removed`, `redact: nested objects`, `redact: normal numbers/model names untouched`.
- [ ] **Step 2:** FAIL → **Step 3:** 구현 → **Step 4:** PASS.
- [ ] **Step 5: 연구실 실행** — `00-diagnose.ps1 -OutDir D:\NTISHelper-labtest\reports\diag-test` → JSON에 RTX 3060·64GB·모델 2분할·LoRA·llama-server b13171 감지 확인, 키·문서 내용 없음 확인.
- [ ] **Step 6:** commit `feat(deploy): 하드웨어·설치 환경 진단`

### Task 6: 설치·설정 `01-install.ps1`, `02-configure.ps1`

**Files:**
- Create: `deploy/windows/01-install.ps1`, `deploy/windows/02-configure.ps1`, `deploy/lib/llama-capabilities.js`, `test/deploy/llama-capabilities.test.js`, `test/fixtures/llama-help-b13171.txt`(연구실 `llama-server --help` 출력 저장)

**Interfaces:**
- `llama-capabilities.js`: `REQUIRED_FLAGS = ['--api-key-file','--jinja','--load-mode','--lazy-mode','--moe-cache-mib','--n-cpu-moe','-fa','-ctk','-ctv','-ub','-np','--fit']`, `parseHelp(text) -> Set<string>`, `missingFlags(text) -> string[]`, `parseBuild(versionText) -> number|null`, `pickCudaAsset(driverCudaVersion) -> 'cuda-12.4'|'cuda-13.x'`.
- `01-install.ps1`: node(≥18)·git 확인 → 없으면 `winget install OpenJS.NodeJS.LTS` / `Git.Git` 제안(Y/N) → 저장소 루트 `npm ci` + `local-gateway` 의존성 확인. 결과 요약.
- `02-configure.ps1`: 진단 결과를 읽어 모델 후보(분할 첫 파일 `*-00001-of-*.gguf` 또는 단일 GGUF, 이름에 `Qwen4-35B-A3B` 우선)와 llama-server 후보를 번호로 제시 → 선택. 선택한 llama-server가 `missingFlags` 비어 있지 않거나 build < 13171이면 공식 릴리스(ggml-org/llama.cpp GitHub Releases의 해당 CUDA Windows x64 zip + cudart zip) 다운로드를 Y/N 제안 → `<dataDir>\llama.cpp\b<build>\`에 압축 해제. `config/local.json` 생성/갱신(기존 파일은 `backups\<ts>\` 백업, 사용자가 고친 키 보존), 프로필은 GPU VRAM ≥11GB면 lab, 아니면 personal 제안. 서비스 LoRA는 묻기만 하고 기본 "사용 안 함". Gateway `.env`·비밀키 생성(Task 3 로직 재사용).

- [ ] **Step 1: 실패 테스트** — `capabilities: b13171 help has all required flags`, `capabilities: missing flag reported`, `capabilities: parseBuild('version: 1.1.1-dev (build 13171, commit …)') === 13171`, `capabilities: driver cuda 13.0 → cuda-12.4 asset, 13.5 → cuda-13.x`.
- [ ] **Step 2:** FAIL → **Step 3:** 구현 → **Step 4:** PASS.
- [ ] **Step 5: 연구실 실행** — 데이터 디렉터리 `D:\NTISHelper-labtest`, 별도 설정 파일 경로(`-ConfigPath D:\NTISHelper-labtest\local.json` 파라미터 지원)로 `02-configure` 실행 → 기존 연구실 llama.cpp가 요구 플래그 충족으로 다운로드 없이 통과, 설정 파일 생성, 재실행 시 변경 없음(멱등) 확인. 다운로드 경로는 "N" 응답으로 거절 동작만 확인.
- [ ] **Step 6:** commit `feat(deploy): 의존성 설치와 기존 모델·llama.cpp 연결 설정`

### Task 7: 최적화 `03-optimize.ps1`

**Files:**
- Create: `deploy/lib/optimize.js`, `deploy/windows/03-optimize.ps1`, `deploy/lib/mem-sampler.js`, `test/deploy/optimize.test.js`

**Interfaces:**
- `optimize.js`: `buildStage1(profile) -> Candidate[]`(ctx × kv, 나머지 기본), `buildStage2(passed:Result[], profile) -> Candidate[]`(상위 2개에 ub·nCpuMoe·parallel 변형), `classify(result) -> {excluded:boolean, reasons[]}`, `selectRecommended(results) -> {candidate, tier:'16K'|'8K'|'NONE', unmetTargets[]}`.
- 제외 규칙(정확히): 로드 실패/OOM, `minAvailRamMib < 2048`가 측정 구간 샘플의 50% 이상, `pagefileGrowthMib > 512`, JSON 무효(평가 또는 검토). **페이지 인 속도는 제외 근거가 아님**(Engram lazy-mmap).
- 선정: 16384 통과 후보가 있으면 그중 (검토 지연 낮은 순) → 없으면 8192 → 없으면 `NONE`. `unmetTargets`에 지연 목표 미달 항목 기록.
- `mem-sampler.js`: `sampleOnce() -> {availRamMib, pagefileUsedMib, vramUsedMib}`(PS 한 번 호출로 CIM 두 개 + nvidia-smi), `startSampler(intervalMs=1000)`.
- `03-optimize.ps1 [-Quick] [-MaxMinutes 120] [-Resume] [-ModelPath <다른 GGUF>]` (`-ModelPath`: tier NONE일 때 사용자가 가진 더 작은 모델을 같은 절차로 비교, 결과는 별도 runid): 각 후보를 서비스 포트에 기동(런처 = Task 2 인자 + 후보 오버라이드) → `/health` 대기(최대 10분) → 합성 평가 1건·검토 1건(`test/fixtures/proposals`) → 측정 → PID로 종료. 결과를 `<dataDir>\state\optimize-<runid>.json`에 즉시 누적(재개 가능). `-Quick` = stage1에서 kv q8_0만 + stage2 생략. 끝에 `recommended-config.json` 저장, 적용 여부 Y/N → 적용 시 `local.json` `overrides` 갱신(백업). GPU 양보 상태면 시작하지 않음.

- [ ] **Step 1: 실패 테스트** — `optimize: page-ins alone do not exclude`, `optimize: low RAM in ≥50% samples excludes`, `optimize: pagefile growth >512MB excludes`, `optimize: 16K preferred over faster 8K`, `optimize: 8K selected when no 16K passes → tier 8K`, `optimize: none passes → NONE`, `optimize: stage1 personal = 3 ctx × 2 kv = 6 candidates`, `optimize: quick stage1 = 3`.
- [ ] **Step 2:** FAIL → **Step 3:** 구현 → **Step 4:** PASS.
- [ ] **Step 5: 연구실 실행** — lab 프로필로 `03-optimize -Quick -MaxMinutes 30`(데이터 디렉터리 labtest) → 상태 파일·`recommended-config.json` 생성, 중간 중단 후 `-Resume` 재개 확인, 종료 후 서비스 프로세스 없음.
- [ ] **Step 6:** commit `feat(deploy): 하드웨어별 추론 설정 탐색`

### Task 8: 벤치·테스트 일반화 `04-benchmark.ps1`, `07-test.ps1`

**Files:**
- Modify: `scripts/benchmark-local.js`, `scripts/e2e-local.js`, `scripts/diagnose-review.js` (하드코딩 `C:\LocalLLM` 제거 → `deploy/lib/config.js`의 데이터 디렉터리·비밀키 경로·로그 경로·포트 사용; `--out <file>` 인자)
- Create: `deploy/windows/04-benchmark.ps1`, `deploy/windows/07-test.ps1`, `deploy/lib/lora-gate.js`, `test/deploy/lora-gate.test.js`

**Interfaces:**
- `04-benchmark.ps1 [-Quick]` → `benchmark-local.js`(direct 1·2, gateway 1·2, `-Quick`은 각 1) → `reports\<ts>\benchmark-results.json`(PP/TG 속도, p50/p95, VRAM/RAM, JSON 성공률, 429 비율, OOM).
- `07-test.ps1 [-Quick] [-WithLoraGate]` → e2e 시나리오 중 로컬 전용 항목(정상 3기능, 무인증 401, 잘못된 키 401, 경로 404, model 필드 400, 입력 초과 413, 인젝션, abort→/slots idle, 로그 누출 검사) + 품질(30건 평가·검토 스키마 성공·한자·수정본 분량; `-Quick` 6건) → `test-results.json`. 클라우드 폴백 시나리오는 `-IncludeCloud` 지정 시에만.
- `lora-gate.js`: `evaluateLoraGate(withLora:{schemaOk, total, hanzi}, without:{…}) -> {keep:boolean, reasons[]}` — Global Constraints의 LoRA 유지 조건 그대로.
- `-WithLoraGate`: 서비스 LoRA 있음/없음 두 번 품질 실행 → 게이트 결과를 `test-results.json`에 기록, keep=false면 `local.json`에서 LoRA 제거 제안(Y/N).

- [ ] **Step 1: 실패 테스트** — `lora-gate: 29/30 and 0 hanzi and not worse → keep`, `lora-gate: hanzi 1 → drop`, `lora-gate: worse schema than without → drop`.
- [ ] **Step 2:** FAIL → **Step 3:** 구현(스크립트 경로 일반화 포함) → **Step 4:** PASS + `npm test`.
- [ ] **Step 5: 연구실 실행** — `04-benchmark -Quick`, `07-test -Quick` (labtest 데이터 디렉터리, 연구실 local.json) → 두 JSON 생성, 기존 연구실 `C:\LocalLLM\bench`에 쓰지 않음 확인.
- [ ] **Step 6:** commit `feat(deploy): 설정 기반 벤치마크·통합 테스트와 LoRA 품질 게이트`

### Task 9: 보고서와 통합 `setup.ps1`

**Files:**
- Create: `deploy/lib/report.js`, `deploy/windows/make-report.ps1`, `deploy/windows/setup.ps1`, `test/deploy/report.test.js`

**Interfaces:**
- `report.js`: `buildMigrationReport({ diagnostics, benchmark, tests, recommended, optimizeState }) -> string`(Markdown; 섹션: 하드웨어·버전, 모델·크기, 추천 설정과 tier, PP/TG·p50/p95 표, 메모리·페이지파일, JSON·한국어 품질, 동시 처리, 오류/OOM, 미통과·미측정 항목, "연구실 Claude에게 전달할 것"). 모든 입력은 `redactReport` 통과. 누락 파일은 "미실행"으로 표시(추정값 금지).
- `make-report.ps1` → `reports\<ts>\migration-report.md` + `reports\<ts>-bundle.zip`(해당 폴더의 JSON·md만).
- `setup.ps1 [-Quick] [-From <step>]`: 00 → 01 → 02 → 03 → 04 → 07 → make-report 순서, 단계 상태 `state\setup.json`(완료 단계 건너뜀, `-From`으로 재시작), 각 단계 실패 시 중단하고 다음 명령 안내. 자동실행·터널은 포함하지 않음(끝에 안내만).

- [ ] **Step 1: 실패 테스트** — `report: missing benchmark → "미실행" not numbers`, `report: tier 8K shows "16K 미달"`, `report: home path and key redacted`, `report: no fixture text in output`(입력에 문서 텍스트 필드가 있어도 출력 안 됨).
- [ ] **Step 2:** FAIL → **Step 3:** 구현 → **Step 4:** PASS.
- [ ] **Step 5:** commit `feat(deploy): 이전 보고서 생성과 통합 setup`

### Task 10: 업데이트·롤백·자동실행·패키지

**Files:**
- Create: `deploy/lib/release.js`, `deploy/lib/secret-scan.js`, `deploy/windows/08-update.ps1`, `deploy/windows/10-rollback.ps1`, `deploy/windows/09-autostart.ps1`, `deploy/windows/make-package.ps1`, `scripts/release-tag.ps1`, `test/deploy/release.test.js`, `test/deploy/secret-scan.test.js`
- Modify: `scripts/install-autostart.ps1`, `scripts/uninstall-autostart.ps1` → `09-autostart.ps1` 래퍼(S4U 제거)

**Interfaces:**
- `release.js`: `TAG_PATTERN = /^v\d{8}\.\d+$/`, `pickLatestVerifiedTag(tags:string[]) -> string|null`, `planUpdate({ currentTag, latestTag }) -> 'UP_TO_DATE'|'UPDATE'|'NO_TAGS'`.
- `secret-scan.js`: `scanFiles(paths) -> [{file, line, kind}]` — 키 패턴, `.env` 파일명, `.gguf`, `config/local.json`.
- `08-update.ps1`: ZIP 설치본(.git 없음)이면 git 있을 때 같은 폴더를 git 체크아웃으로 전환(`git init` → origin 추가 → fetch tags → 사용자 파일 보존), git 없으면 안내 후 종료. 절차: 현재 태그·`config/local.json`·`local-gateway/.env` → `backups\<ts>\` → `06-stop` → `git fetch --tags` → 최신 검증 태그 checkout → `npm ci` → `npm test` + `07-test -Quick` → 성공 시 `05-start`, 실패 시 `10-rollback -Auto`. Y/N 1회.
- `10-rollback.ps1 [-Auto] [-To <backupTs>]`: 직전 백업의 태그 checkout + 설정 파일 복원 + `npm ci` + `05-start`.
- `09-autostart.ps1 -Enable|-Disable`: 작업 스케줄러 "NTIS-AI-Local", 트리거 현재 사용자 로그온, 대화형 실행(관리자 불필요), 동작 = `05-start.ps1` 후 `watchdog.ps1`.
- `scripts/release-tag.ps1`(연구실): `npm test` 통과 확인 → 태그 `vYYYYMMDD.n` 생성(로컬) → 푸시 명령을 출력만.
- `make-package.ps1`: `git archive --format=zip <tag>` → `secret-scan` 통과 시에만 `ntis-helper-<tag>.zip`.

- [ ] **Step 1: 실패 테스트** — `release: picks highest vYYYYMMDD.n`, `release: ignores non-matching tags`, `release: up to date`, `secret-scan: gsk_ key detected`, `secret-scan: .gguf detected`, `secret-scan: clean tree passes`.
- [ ] **Step 2:** FAIL → **Step 3:** 구현 → **Step 4:** PASS.
- [ ] **Step 5: 연구실 리허설** — 로컬 저장소에서 `D:\NTISHelper-labtest\app`으로 `git clone`(로컬 경로 원격), 연구실에서 로컬 태그 2개 생성(푸시 안 함) → labtest 앱에서 `08-update`로 최신 태그 → 고의 실패(`npm test` 실패 커밋 태그)로 자동 롤백 확인 → `make-package` ZIP 생성·스캔 통과. `09-autostart -Enable`은 실행하지 않고 `-WhatIf`(작업 정의 출력)만 확인.
- [ ] **Step 6:** commit `feat(deploy): 태그 기반 업데이트·롤백, 로그온 자동실행, 비밀 제외 패키지`

### Task 11: 외부 연결 게이트와 문서

**Files:**
- Create: `deploy/lib/tunnel-gate.js`, `deploy/windows/enable-tunnel.ps1`, `test/deploy/tunnel-gate.test.js`, `START-HERE.md`
- Modify: `docs/CLOUDFLARE.md`, `docs/OPERATIONS.md`, `DEPLOYMENT.md`, `README.md`, `docs/superpowers/reports/2026-12-14-llm-infra-report.md`(개인 PC 이전 절 추가)

**Interfaces:**
- `tunnel-gate.js`: `checkTunnelGate({ benchmark, tests, cloudflaredTokenPresent, ageLimitDays=7 }) -> {ok, missing:string[]}` — 조건: 최근 7일 내 benchmark 통과, tests의 gateway 인증·무인증 차단·서비스 모델 출력 검증 통과, cloudflared 토큰 파일 존재. 사용자 승인은 스크립트의 Y/N.
- `enable-tunnel.ps1`: 게이트 실패 시 `missing` 출력 후 exit 4. 통과 시 Y/N → 관리자 권한 확인 → `cloudflared service install`(토큰 파일에서 읽음, 화면 출력 금지).
- `START-HERE.md`(개인 PC용, 명령과 정상 완료 조건만): 0) 준비물, 1) `git clone` 또는 ZIP, 2) `setup.ps1`(소요 시간·중간 Y/N 안내), 3) 보고서 번들을 연구실로 가져오기, 4) `05-start`/`06-stop`, 5) `09-autostart -Enable`(선택), 6) 업데이트 `08-update`, 7) 문제 시 `10-rollback`, 8) 외부 연결은 Cloudflare 문서 + `enable-tunnel`. 각 단계 "성공하면 이렇게 보입니다".

- [ ] **Step 1: 실패 테스트** — `tunnel-gate: missing benchmark → not ok`, `tunnel-gate: stale (>7 days) → not ok`, `tunnel-gate: auth test failed → not ok`, `tunnel-gate: all pass → ok`.
- [ ] **Step 2:** FAIL → **Step 3:** 구현 + 문서 → **Step 4:** PASS + 문서 속 명령 경로가 실제 파일과 일치하는지 확인(`Test-Path`).
- [ ] **Step 5:** commit `feat(deploy): 외부 연결 게이트, START-HERE와 운영 문서 개인 PC 기준 갱신`

### Task 12: 연구실 전체 리허설

**Files:**
- Create: `docs/benchmarks/2026-12-14-lab-setup-rehearsal.md`

- [ ] **Step 1:** 연구실 스택 상태 기록 → 정지(자신의 스크립트로).
- [ ] **Step 2:** `D:\NTISHelper-labtest\app`(Task 10 클론)에서 `setup.ps1 -Quick`을 labtest 설정으로 끝까지 실행 → 모든 단계 완료, `reports\<ts>\` 5종 파일 + 번들 ZIP 생성.
- [ ] **Step 3:** 번들 ZIP 내용 검사: `secret-scan` 0건, 합성 문서 고유 문자열 0건, 홈 경로 `~` 치환.
- [ ] **Step 4:** `05-start` → Render 대신 로컬 `server.js`(LOCAL_API_URL=labtest Gateway)로 평가 1건 → 200 `X-AI-Provider: local` → `06-stop`.
- [ ] **Step 5:** 연구실 스택 원상 복구(Step 1 기록 기준), labtest 디렉터리는 유지(삭제는 사용자 판단).
- [ ] **Step 6:** 문서에 단계별 결과·소요 시간·실패와 수정 사항·개인 PC에서 다를 수 있는 점(8GB/16GB 미재현) 기록. 실패 항목은 해당 Task 파일 수정 + 테스트 추가 후 재실행.
- [ ] **Step 7:** commit `test: 연구실 setup 전체 리허설 결과`

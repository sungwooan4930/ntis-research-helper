# 개인 PC 운영 이전 자동화 — 설계

- 날짜: 2026-12-14
- 요구사항 원문: 사용자가 붙여넣은 "NTIS 과제 도우미 운영 환경 변경 및 이전 자동화" (이 문서 부록 A에 요지 보존)
- 기반: 브랜치 `feat/llm-infra-v1` (계획 v1 15개 Task 완료, 최종 리뷰 보류), 스펙 `2026-12-14-llm-infra-plan-v1.md`
- 승인된 접근: **A안** — 현재 저장소에 개인 PC용 설치·운영 패키지(`deploy/windows/`) 추가

## 1. 의도와 이유

대학 네트워크 보안정책과 연구실 자산 사용 문제 때문에, 실제 서비스용 로컬 AI 추론 서버를 연구실 PC에서 **개인 데스크톱**으로 옮긴다. 연구실 PC는 개발·검증 환경으로만 남고 운영 인프라에서 제외된다.

개인 PC에서는 AI 코딩 에이전트 없이 사용자가 정해진 명령 몇 개만 실행해 설치·최적화·실행·업데이트·진단·복구를 할 수 있어야 한다. 개인 PC에서 생성된 진단·벤치마크 보고서를 연구실 Claude에게 가져오면, 그 결과로 코드를 개선하고 다시 개인 PC가 업데이트로 반영하는 순환 구조를 만든다.

## 2. 목표 / 비목표 / 반목표

**목표**
- 코드·설정을 특정 컴퓨터에서 분리(절대경로 제거, PC별 설정 파일, 하드웨어 프로필).
- 개인 PC(RTX 3070 8GB, RAM 16GB DDR4-2666, Ryzen 5 5600X, Win11 Pro)용 자동 설치·진단·최적화·벤치마크·테스트·업데이트·자동실행·롤백 스크립트와 통합 `setup.ps1`.
- 진단·결과 파일 자동 생성: `diagnostics.json`, `benchmark-results.json`, `test-results.json`, `recommended-config.json`, `migration-report.md`.
- GitHub(공개 저장소, 사용자 결정) 기반 업데이트 + 비밀정보 제외 ZIP 패키지.
- Cloudflare Named Tunnel + Access 설정 템플릿·가이드(활성화는 조건 충족 + 사용자 승인 후).
- 개인 PC용 `START-HERE.md`, 운영·롤백 매뉴얼.

**비목표**
- 개인 PC 성능의 추정치 보고(실측 스크립트로 대체).
- 연구실 PC에 터널·SSH·VPN·원격접속 설치.
- 이번 단계의 운영 배포(main 머지·Render 변경) — 별도 승인.

**반목표 (기술적으로 돌아가도 실패로 보는 것)**
- 개인 PC의 기존 개인 채팅 환경(모델, llama.cpp, 무검열 LoRA, 설정)을 덮어쓰거나 삭제.
- 무검열 LoRA가 서비스 응답에 적용됨.
- 비밀정보·연구계획서·요청/응답 원문이 저장소, ZIP, 로그, 보고서에 들어감.
- 개인 채팅 서버를 서비스 스크립트가 임의로 종료.
- 지속적인 SSD 페이징으로 PC가 사실상 사용 불가해지는 설정이 추천됨.
- 이전 완료 전에 현재 운영 서비스(Render, main `3006c0a`)가 중단됨.

## 3. 제약 (계획 v1에서 이어짐 + 이번 요구)

- 유료 API·호스팅·DB 금지, 신규 npm 의존성 금지(ajv 외). Groq/OpenRouter 무료만, 조건부 폴백(동의 + `*_PRIVACY_VERIFIED`).
- llama-server·Gateway는 `127.0.0.1`에만 바인딩. 0.0.0.0·포트포워딩·방화벽 변경 금지.
- 관리자 권한이 필요하거나 외부 연결을 활성화하는 작업은 사용자 승인(대화형 Y/N) 없이 실행 금지. 다운로드·설치도 승인 후.
- 스크립트는 여러 번 실행해도 안전(idempotent). 기존 파일은 덮어쓰기 전 백업, 사용자 소유 파일은 수정 금지.
- 연구실 PC의 검증된 서비스 실행값(`-c 65536 -ctk q8_0 -ctv q8_0 --moe-cache-mib 1024 -ub 1024 -fa on --load-mode mmap --lazy-mode on`, `--fit`, LoRA, alias)은 "lab" 프로필로 그대로 보존.
- 저장소에 올리지 않는 것: API 키, Cloudflare 토큰, Claude 인증, `.env`, `config/local.json`, GGUF/LoRA, 실제 연구계획서, 개인정보, 민감 로그, `node_modules`.
- 실행 프로세스 종료는 자신이 시작한 PID(명령줄 검증)만. `taskkill /IM`류 금지.

## 4. 접근 (Approaches)

| 안 | 내용 | 판단 |
|---|---|---|
| **A. 현재 저장소에 `deploy/windows/` 패키지 추가** | 번호 스크립트 + `setup.ps1`, PC별 `config/local.json`(gitignore)과 하드웨어 프로필, 기존 Gateway·벤치·e2e 코드 재사용 | **선택** — Gateway가 `lib/ai`(프롬프트·스키마·검증)를 공유하므로 한 저장소가 자연스럽고 업데이트 경로가 하나 |
| B. 로컬 서버만 별도 저장소 | `lib/ai` 중복 또는 서브모듈, 업데이트 두 곳 | 기각 — 코드 분기, 유지보수 이중화 |
| C. ZIP 배포만 | 업데이트·롤백 자동화 어려움 | 보조 수단으로만(GitHub 불가 시) |

## 5. 결정된 설계 (사용자 결정 + 승인된 A안)

### 5.1 설정 계층
- `config/local.example.json`(커밋) → `config/local.json`(gitignore, PC별). 항목: 데이터 디렉터리, llama-server 경로, 모델 경로(분할 GGUF 첫 파일), 서비스 LoRA 목록(기본 빈 배열), 하드웨어 프로필 이름, 포트(9931/8081), 추론 파라미터 오버라이드.
- 하드웨어 프로필(커밋): `config/profiles/lab-rtx3060-12g.json`(현 검증값 그대로), `config/profiles/personal-rtx3070-8g.json`(탐색 시작점·후보 격자). 최종값은 `03-optimize`가 `recommended-config.json`으로 산출하고 사용자 확인 후 `local.json`에 반영.
- 데이터 디렉터리(저장소 밖): 기본 `%USERPROFILE%\NTISHelper\` — `secrets\`(ACL 사용자 한정), `logs\`, `run\`, `reports\<타임스탬프>\`, `backups\`, `llama.cpp\`(필요 시 별도 설치본).
- 기존 `scripts/*.ps1`의 `C:\LocalLLM` 하드코딩 제거 → 공통 설정 로더 사용. 연구실 PC는 `local.json`에 현 경로를 지정해 기존과 동일하게 동작(`C:\LocalLLM\scripts\qwen4-server.ps1`·바탕화면 채팅 바로가기는 연구실 개인 채팅용으로 그대로 둠). 서비스용 llama-server 실행 인자는 저장소 안의 설정 기반 런처가 생성.

### 5.2 기존 개인 환경 보호
- `00-diagnose`가 GGUF·LoRA·llama-server 실행 파일을 탐색해 목록화(읽기만). `02-configure`가 후보를 제시하고 사용자가 번호로 선택.
- 기존 llama.cpp는 재사용하되 `--version`과 `--help`로 필수 기능(서비스 프로필이 쓰는 플래그, `--api-key-file`, `--jinja`, json_schema)을 확인. 부족하면 승인 후 공식 릴리스(연구실 검증 빌드 b13171 CUDA 12.4 계열)를 데이터 디렉터리에 별도 설치. 기존 설치는 건드리지 않음.
- **서비스 LoRA 정책**: `local.json`의 서비스 LoRA는 기본 빈 배열. `configure`는 어떤 LoRA도 자동 선택하지 않는다. 한국어 개선 LoRA는 사용자가 명시적으로 지정하고 `07-test`의 품질 검사(한자 혼입·JSON 유효성)를 통과해야 유지. 그 밖의 LoRA(무검열 포함)는 서비스 런처가 거부(허용 목록 = 한국어 LoRA sha256 `b126f7b3…` 고정 + 사용자 명시 지정).
- **GPU 충돌 방지**: 서비스 시작 전, 서비스 PID 파일에 없는 `llama-server`(또는 기타 대형 GPU 프로세스)가 실행 중이거나 VRAM 여유가 프로필 요구량 미만이면 시작을 거부하고 "개인 채팅 서버를 먼저 종료하세요" 안내. 서비스 스크립트는 남의 프로세스를 종료하지 않는다.

### 5.3 컨텍스트와 입력 한도
- 개인 PC는 컨텍스트 4K/8K/16K 탐색. 현재 입력 한도(검토 20,000자 ≈ 1만+ 토큰 + 출력 2,560)는 작은 컨텍스트에 안 들어갈 수 있음.
- Gateway가 llama-server `/tokenize`로 실제 프롬프트 토큰을 세고, `프롬프트 + max_tokens > 슬롯당 컨텍스트`이면 추론 전에 `INPUT_TOO_LONG`(413)으로 거절. Render 측 기존 정책(INPUT_TOO_LONG = 폴백 없음) 유지.
- Gateway `/health`(인증 필요)가 작업별 실효 최대 입력(대략 문자 수)을 노출하고, Render가 413 응답 문구에 반영("현재 AI 서버 기준 최대 약 N자"). 프런트 글자 수 카운터 변경은 하지 않음.

### 5.4 스크립트 (`deploy/windows/`)
| 스크립트 | 역할 | 승인 필요 |
|---|---|---|
| `00-diagnose.ps1` | CPU/GPU/드라이버/VRAM/RAM/페이지파일/디스크, node·git 버전, GGUF·LoRA·llama.cpp 탐색 → `diagnostics.json` | – |
| `01-install.ps1` | node(LTS)·git 확인, 없으면 winget 설치 제안, `npm ci` | 설치 시 Y/N |
| `02-configure.ps1` | `local.json` 생성/갱신(백업 후), 모델·llama.cpp 선택, 비밀키 생성(기존 `init-local-secrets` 일반화) | 다운로드 시 Y/N |
| `03-optimize.ps1` | 후보 격자 탐색(아래 5.5) → `recommended-config.json` | 적용 시 Y/N |
| `04-benchmark.ps1` | 기존 `benchmark-local.js` 재사용(설정 기반) → `benchmark-results.json` | – |
| `05-start.ps1` / `06-stop.ps1` | 기존 start/stop-local 일반화(유지보수 모드 포함) | – |
| `07-test.ps1` | 기존 `e2e-local.js` 재사용 + 서비스 LoRA 품질 검사 → `test-results.json` | – |
| `08-update.ps1` | 검증 태그로 업데이트(5.6) | Y/N |
| `09-autostart.ps1` | 로그온 시 시작(현재 사용자, 대화형 세션 → 관리자 불필요, S4U GPU 문제 회피) 등록/해제 | Y/N |
| `10-rollback.ps1` | 직전 버전·설정 복구 | Y/N |
| `setup.ps1` | 00→01→02→03→04→07 순서 실행, 단계별 상태 기록, 실패 시 중단·재실행 가능 | 단계별 |
| `make-report.ps1`(또는 setup 마지막) | `migration-report.md` 생성 + `reports\<ts>\` 번들 ZIP | – |
| `enable-tunnel.ps1` | 5.7 게이트 확인 후에만 cloudflared 설정 진행 | 관리자 Y/N |

PowerShell 5.1 호환(Win11 기본). 로그·보고서는 UTF-8.

### 5.5 최적화 탐색
- 탐색 축: 컨텍스트 {4096, 8192, 16384}, 병렬 슬롯 1(통과 시 2 시험), GPU 오프로딩(`--fit` 기본 및 명시 `-ngl`), MoE CPU 오프로딩(`--n-cpu-moe` 값 몇 개), KV 캐시(q8_0 / f16), Flash Attention on, `-b`/`-ub` {256, 512, 1024}, mmap(기본), 서비스 LoRA 유무, JSON grammar(json_schema) 적용.
- 각 후보: 서버 기동 → 로드 성공·VRAM/RAM/커밋/페이지파일 사용량 샘플 → 짧은 평가 1건·검토 1건(합성 문서) → 지표 기록 → 종료.
- 제외 기준: OOM/로드 실패, 여유 RAM < 2GB 지속, 페이지파일 사용량 지속 증가(측정 구간 동안 하드 페이지 폴트율 임계 초과), JSON 무효.
- 선정 기준: 계획 v1 목표(평가 p95 ≤30s, 검토 p95 ≤45s, 키워드 ≤5s)를 만족하는 후보 중 컨텍스트가 크고 지연이 낮은 것. 아무것도 만족하지 않으면 "가장 나은 후보 + 미달 사실"을 보고하고, 사용자가 가진(또는 config에 지정한) 더 작은 모델을 별도 후보로 비교할 수 있게 한다(다운로드는 승인 후, 모델 선정 자체는 보고서를 본 연구실 Claude/사용자 몫).
- Engram 파트는 SSD에서 lazy mmap되므로 RAM 16GB에서도 로드 가능성이 있으나 미확인 — 실측으로 판단.

### 5.6 업데이트·롤백·릴리스
- 연구실에서 전체 테스트 통과 후 `v<날짜>.<n>` 태그를 만들어 푸시(푸시는 매번 사용자 승인). 개인 PC는 태그만 받는다.
- `08-update`: 현재 커밋·`local.json`·Gateway `.env` 백업 → `git fetch --tags` → 최신 검증 태그 체크아웃 → `npm ci` → 단위 테스트 + 빠른 `07-test` → 실패 시 자동 `10-rollback`. 모델·LoRA·비밀키·Cloudflare 설정·`local.json`은 건드리지 않음(스키마 변경 시 새 키만 기본값으로 추가).
- ZIP: `git archive` 기반 패키지 스크립트(추적 파일만 → 비밀·모델 자동 제외) + 내용 검사(키 패턴 grep).

### 5.7 외부 연결 게이트
`enable-tunnel.ps1`은 다음을 모두 확인한 뒤 사용자 Y/N을 받아야 진행: 최근 `benchmark-results.json` 통과, `test-results.json`의 Gateway 인증·무인증 차단·서비스 모델 출력 검증 통과, cloudflared 인증정보(토큰 파일) 등록, 사용자 승인. 하나라도 없으면 무엇이 빠졌는지 출력하고 종료. 가이드는 기존 `docs/CLOUDFLARE.md`를 개인 PC 기준으로 갱신.

### 5.8 보고서 순환
- 모든 결과 파일은 `reports\<ts>\`에 저장, `migration-report.md`가 요약(하드웨어, 버전, 모델 크기, PP/TG 속도, p50/p95, VRAM/RAM/페이지파일, JSON 유효성, 한국어 품질(한자 혼입률·스키마 성공률), 동시 처리, 오류/OOM, 추천 설정, 미통과 항목).
- 비밀정보·문서 원문·요청 원문 미포함. 경로의 사용자 이름은 `~`로 치환.
- 사용자는 번들 ZIP을 연구실로 가져와 Claude에게 전달 → 연구실에서 개선 → 태그 → 개인 PC `08-update`.

### 5.9 연구실 PC에서의 검증 범위
- 연구실 PC에서 별도 데이터 디렉터리(예: `D:\NTISHelper-labtest`)와 lab 프로필로 setup 전체 흐름을 실제 실행(진단→설정→짧은 최적화→벤치→테스트→업데이트/롤백 리허설). 기존 `C:\LocalLLM`과 바탕화면 채팅 환경은 변경하지 않음.
- 8GB VRAM 환경은 연구실에서 재현하지 않는다. 개인 PC 결과는 실측 보고서로만 판단하고 "완료"로 보고하지 않는다.

### 5.10 빌더 점검 후 확정 사항

**사용자 결정 (2026-12-14)**
- **컨텍스트 우선순위**: 16K(슬롯 1)를 최우선 목표로 한다. 16K가 제외 기준에 걸리면 8K를 허용하되, 그 경우 작업별 실효 입력 한도를 Gateway가 자동으로 낮추고(5.3, 대략 검토 약 4천 자) 보고서에 "16K 미달"로 표시해 연구실에서 판단한다. 8K도 안 되면 추천 없이 실패 보고 + 더 작은 모델 비교 단계로 넘어간다. 16K/슬롯 1이 지연 목표를 넘더라도 컨텍스트를 우선하며 미달 사실을 보고한다.
- **PC 사용 방식**: "켜져 있을 때만 서비스". 로그온 시 자동 시작. 개인 채팅 서버·게임 등이 GPU를 쓰고 있으면 서비스가 양보(시작 거부, 남의 프로세스 종료 안 함). Watchdog은 GPU가 비면 5분 간격으로 재시도해 자동 복귀하고, 양보·재시도 상태는 로그로만 남긴다(알림 없음). 양보 중 사이트 동작은 기존 정책대로(동의 없으면 503 안내, 동의 + 검증된 Groq면 폴백).

**이미 답이 있는 것**
- llama.cpp: 연구실 검증본은 ggml-org **공식 GitHub 릴리스** b13171(version 1.1.1-dev, commit 88405c1af) Windows CUDA 12.4 빌드다. 서비스 프로필의 플래그(`--moe-cache-mib`, `--load-mode`, `--lazy-mode`, `--fit`)는 이 공식 빌드에 있다. 개인 PC는 드라이버가 지원하는 CUDA 버전(12.4 또는 13.x)의 같은 빌드 번호 이상 공식 릴리스를 사용.
- 저장소: `https://github.com/sungwooan4930/ntis-research-helper`(공개). 추적 파일에 비밀정보 없음(`.env`, `local-gateway/.env`는 gitignore 확인). 개인 PC는 `git clone`(인증 불필요)으로 설치.

**내 판단 (빌더 재량으로 정함)**
- ZIP 설치본은 `08-update` 실행 시 git이 있으면 같은 폴더를 git 체크아웃으로 전환(원격 추가 → 태그 체크아웃, 사용자 파일 보존)하고, git이 없으면 설치 안내 후 종료.
- 연구실 검증 시 연구실 스택(`C:\LocalLLM` 기반 llama-server/Gateway)은 테스트 동안 정지했다가 원래 상태로 복구한다(자신이 시작한 프로세스·스크립트로만). 충돌 거부 로직은 연구실 채팅 서버를 띄운 상태에서 별도로 검증.
- `03-optimize`는 단계적 탐색: 1단계(로드 가능성: 컨텍스트 3종 × KV 2종, `--fit` 기본) → 2단계(통과 후보에 `-ub`·`--n-cpu-moe`·슬롯 2 미세 조정). 기본 상한 2시간, `-Quick`(약 30분) 제공, 무인 실행 가능, 단계별 결과 즉시 저장해 중단 후 재개.
- 한국어 LoRA 유지 조건: 합성 문서 30건 기준 스키마 성공 ≥29/30 **그리고** 한자 혼입 0건(또는 LoRA 없는 설정의 절반 이하이면서 전체의 10% 이하), **그리고** LoRA 없는 설정보다 두 지표 모두 나쁘지 않을 것. (2026-12-15 개정: 개인 PC에서 LoRA 켬 1/30, 끔 12/30인데 "0건" 조건 때문에 제거 권고가 나온 오판을 고침) 시간 초과 등 모델 출력 없이 실패한 요청은 PC 부하 신호이지 LoRA 품질이 아니므로 두 지표 계산에서 빼고, 어느 쪽이든 10%를 넘으면 판정 불가로 기록한다. sha256 전체값은 연구실 파일에서 읽어 허용 목록에 고정.

## 6. 빌더 재량
- 스크립트 내부 구조, 공통 모듈 분리 방식, JSON 필드 세부 이름, 후보 격자의 구체 값(위 축 안에서), 측정 시간·샘플 수.
- 기존 `scripts/*.ps1`을 `deploy/windows/`로 옮길지 래퍼로 둘지(단, 중복 로직 금지).

## 부록 A. 요구사항 요지 (사용자 원문 기준)
대상: 연구실 PC(i5-12400, RTX 3060 12GB, 64GB) = 개발, 개인 PC(Ryzen 5 5600X, RTX 3070 8GB, 16GB DDR4-2666, Win11 Pro, SSD 여유 약 440GB, Qwen4-35B-A3B GGUF·llama.cpp 설치됨, 무검열 LoRA 이력) = 운영. Render 무료 유지, NTIS API 유지, 로컬 LLM 주력, Groq/OpenRouter 무료 조건부 폴백, Cloudflare Named Tunnel + Access, localhost 바인딩, 연구실 PC 운영 제외. 스크립트 00~10 + setup.ps1, 결과 파일 5종, GitHub 기반 업데이트(백업·자동 테스트·실패 시 복구), 최종 산출물(소스, Gateway, 설치 패키지, 진단·최적화, 벤치, 테스트, env 템플릿, 업데이트, Cloudflare 가이드, START-HERE.md, 운영·롤백 매뉴얼, 비밀 제외 패키지). 원칙: 연구실에서 가능한 것 최대한 완료, 개인 PC 결과 추정 금지, 사용자 작업 최소화와 정확한 명령·완료 조건 문서화, 이전 완료 전 운영 서비스 중단 금지, 최종적으로 에이전트 없이 운영 가능.

# 연구실 setup 전체 리허설 (2026-12-14)

START-HERE.md를 사용자가 따라 하는 순서 그대로 연구실 PC에서 `setup`을 끝까지 돌려 본 기록입니다.

**이 문서의 수치는 연구실 PC의 것입니다. 개인 PC(RTX 3070 8GB, RAM 16GB, Windows 11)의 결과가 아닙니다.** 개인 PC 실측값은 아직 없으며, 이 문서의 어떤 숫자도 개인 PC 성능의 근거로 쓰면 안 됩니다.

## 1. 환경

| 항목 | 연구실(리허설) | 개인 PC(대상, 미측정) |
|---|---|---|
| OS | Windows 10 Pro (build 19045) | Windows 11 |
| GPU | RTX 3060 12GB, 드라이버 581.15 | RTX 3070 8GB |
| RAM | 약 64GB | 16GB |
| llama.cpp | b13171 (기존 설치 재사용, 다운로드 없음) | 같은 빌드가 보장되지 않음 |
| 모델 | Qwen4-35B-A3B-UD-IQ2_XXS (기존 파일 재사용) | 같은 파일을 쓸지 미정 |
| 프로필 | `lab-rtx3060-12g` | `personal-rtx3070-8g` |
| Node / Git | v22.17.0 / 2.53.0 | setup이 확인 |

- 코드: `git clone D:\ntis-research-helper D:\NTISHelper-labtest\rehearsal` 후 `feat/llm-infra-v1`(리허설 시작 커밋 `63d6533`)을 사용했습니다. 이전 리허설 폴더 `app`은 쓰지 않았습니다.
- 데이터 폴더: `D:\NTISHelper-labtest\rehearsal-data` (새 폴더). 기본값 `%USERPROFILE%\NTISHelper`에는 아무것도 쓰지 않았습니다.
- 연구실 서비스 스택은 리허설 시작 전에 이미 정지 상태였습니다(llama-server, Gateway, watchdog 프로세스 없음, `C:\LocalLLM\run`은 비어 있음, NTIS 예약 작업 없음, 점검 모드 플래그 `C:\LocalLLM\maintenance.flag` 존재). 그래서 `06-stop`을 실행하지 않았고, 종료 시점에도 같은 상태(플래그 해시 동일, 프로세스 없음)임을 확인했습니다. 리허설의 모든 서비스는 리허설용 데이터 폴더와 포트(llama 9931, Gateway 8081)로만 시작·종료했습니다.

## 2. 데이터 폴더를 리허설용으로 바꾼 방법 (발견 사항)

setup은 설정 파일이 생기기 전(00, 01단계)에는 데이터 폴더를 `%USERPROFILE%\NTISHelper`로 가정합니다. 02단계에서 `-DataDir`을 줄 수 있지만 `setup.ps1`은 그 값을 넘기지 않습니다. 그래서 리허설에서는 클론의 `config\local.json`에 `{ "version": 1, "dataDir": "D:\\NTISHelper-labtest\\rehearsal-data" }` 한 줄만 미리 만들어 두었습니다. 이 방식이면 00단계부터 모든 출력이 그 폴더로 갑니다(02는 기존 `dataDir`을 보존하며 병합). 개인 PC 사용자는 이 작업이 필요 없습니다(기본 위치 사용). 고급 옵션으로만 의미가 있어 START-HERE에는 넣지 않았습니다.

## 3. 단계별 결과 (`state\setup.json`)

명령은 `.\setup.cmd -Quick`(1회차), 이어서 `.\setup.cmd -From 02 -Quick`(2회차, LoRA 선택을 위해)였습니다. 모든 단계 종료 코드 0, 실패·재시도 없음.

| 단계 | 상태 | 종료 코드 | 소요 |
|---|---|---:|---|
| 00 진단 (2회차 재실행) | done | 0 | 약 50초 (1회차도 약 48초) |
| 01 설치 | done | 0 | 약 3초 |
| 02 설정 | done | 0 | 약 1초 (입력 대기 제외) |
| 03 최적화 (-Quick) | done | 0 | 약 2분 56초 |
| 04 벤치마크 (-Quick) | done | 0 | 약 2분 47초 |
| 07 테스트 (-Quick) | done | 0 | 약 7분 53초 |
| report | done | 0 | 1초 미만 |

- 2회차 setup 전체 14분 28초. 1회차는 02의 첫 질문에서 입력이 없어 중단(종료 코드 2, "Not written")되었고 그 뒤 `-From 02`로 이어갔습니다. 이 중단은 의도된 리허설 절차(LoRA 선택 번호를 확인하려고 목록을 먼저 본 것)이며 버그가 아닙니다.
- `-From 02`가 00을 자동으로 다시 실행해 새로 복사한 LoRA를 찾는 동작을 확인했습니다(START-HERE의 설명과 일치).
- 결과 요약(연구실 -Quick, 참고용): 추천 tier 16K, 벤치마크 통과, 통합 테스트 통과(Gateway 인증, 무인증 차단, 출력 검증, 품질 한자 0건), LoRA 게이트는 유지 판정(빠른 실행이라 참고용). LoRA 없이 돌렸을 때는 12건 중 6건에서 한자가 나와, 한국어 LoRA의 필요성이 다시 관측되었습니다.

## 4. 질문과 답

setup의 `Read-Host`는 표준 입력으로 보낸 줄을 받습니다(`"..." | .\setup.cmd`). 입력은 아래처럼 한 줄씩 보냈습니다.

| 단계 | 질문 | 답 |
|---|---|---|
| 01 | `Run "npm ci" ...?` | Y (Node, Git는 이미 있어 winget 질문 없음) |
| 02 | Select model | Enter (후보 1개) |
| 02 | Select llama-server | Enter (b13171 선택, 필요한 플래그를 모두 지원해 다운로드 질문 자체가 나오지 않음, 즉 N 경로) |
| 02 | Select profile | Enter (제안값 `lab-rtx3060-12g`) |
| 02 | LoRA 선택 | `2` (리허설 데이터 폴더에 복사한 승인된 한국어 LoRA) |
| 02 | Write config? | Y |
| 02 직후 | Continue without Korean LoRA? | 나오지 않음(LoRA 설정됨) |
| 03 끝 | Apply the recommended settings? | Y. 표준 입력으로 받아 실제로 적용됨(백업 생성, `overrides` 기록). `-Yes` 단독으로는 제한 질문이라 응답하지 않는 설계 |

- 한국어 LoRA는 `C:\LocalLLM\models\lora\...`에서 복사(이동 아님)했고, SHA-256이 START-HERE의 값(b126f7b3...9554)과 일치했습니다.
- 연구실 PC는 `C:\LocalLLM\models\lora`와 리허설 폴더 두 곳의 LoRA가 모두 목록에 나왔습니다. 개인 PC에서는 한 곳만 보일 것입니다.

## 5. 번들 검사 (`reports\<ts>-bundle.zip`)

임시 폴더에 풀어 확인했습니다. 번들은 7개 파일입니다.

- 요구된 5종: `diagnostics.redacted.json`, `benchmark-results.redacted.json`, `test-results.redacted.json`, `recommended-config.redacted.json`, `migration-report.md`
- 추가 2종: `optimize-<ts>.redacted.json`, `quality-without-lora.redacted.json`

| 검사 | 결과 |
|---|---|
| `secret-scan`(`scanFiles` API) | 7개 파일, 발견 0건 |
| `test/fixtures/proposals/*`의 고유 한국어 구절 10개 | 0건 |
| 계정 이름 | 0건 |
| `C:\Users\` 문자열 | 2건. 둘 다 시스템 가상 폴더(`All Users`, `Default User`)의 이름이며 계정 경로가 아님 |
| 홈 경로 표기 | `~`로 치환됨(`~\AppData\Local\...` 등) |

## 6. Render 쪽 확인 (로컬 server.js)

1. `05-start`를 리허설 설정으로 실행: llama-server, Gateway(8081), watchdog 시작. `/health` 응답 확인.
2. 리허설 클론의 `server.js`를 포트 3299에서 자식 프로세스로 시작. 환경변수는 프로세스에만 전달(`.env` 수정 없음): `LOCAL_ENABLED=true`, `LOCAL_API_URL=http://127.0.0.1:8081`, `LOCAL_API_KEY`(비밀 폴더의 파일에서 읽음), `GROQ_ENABLED=false`, `OPENROUTER_ENABLED=false`.
3. `/api/evaluate`에 합성 문서 1건(`{ content: ... }`, `scripts/e2e-local.js`와 같은 본문 형태) 전송.
4. 결과: **상태 200, `X-AI-Provider: local`, 지연 13.9초.** 키와 응답 본문은 출력·기록하지 않았습니다.
5. server.js를 PID로 종료한 뒤 `06-stop` 실행: watchdog, Gateway, llama 모두 종료, 남은 프로세스 없음.

## 7. 추가로 실행한 것

| 명령 | 결과 |
|---|---|
| `09-autostart.ps1 -WhatIf` | 종료 코드 0. 작업 이름 `NTIS-AI-Local`, 로그온 시 30초 지연, 관리자 권한 불필요, 등록 안 됨(`-Enable`은 실행하지 않음) |
| `08-update.ps1 -CheckOnly` | 종료 코드 1. `no release tags (vYYYYMMDD.n) found ... Nothing to update.` 로컬 원본 저장소에 태그가 없어서 나오는 정상 경로이며, START-HERE 6절의 "그 밖의 오류, 아무것도 바뀌지 않음"에 해당합니다. 태그가 올라오면 10(최신) 또는 업데이트 가능 경로로 바뀝니다. |
| `enable-tunnel` | 실행하지 않음 |

> **이후 바뀐 점 (2026-12-15):** 위 `08-update.ps1 -CheckOnly`의 "종료 코드 1"은 리허설 당시 기록입니다. 지금은 릴리스 태그가 없을 때도 **종료 코드 10**(업데이트할 것 없음, 아무것도 바뀌지 않음)을 돌려줍니다. 현재 의미는 [START-HERE.md](../../START-HERE.md) 6절 표를 따릅니다.

### 시험 전용 자동 응답 (`NTIS_TEST_MODE`)

`08-update`, `09-autostart`, `10-rollback`은 바꾸기 전에 Y/N을 묻습니다. 자동 시험에서 이 질문을 건너뛰려면 **두 가지를 함께** 줘야 합니다. 하나만 주면 아무것도 바꾸지 않고 거부합니다.

```powershell
$env:NTIS_TEST_MODE = '1'
.\deploy\windows\08-update.ps1 -AllowDownload
Remove-Item Env:NTIS_TEST_MODE
```

- 시험용입니다. 실제 개인 PC에서는 쓰지 말고 Y/N에 직접 답합니다.
- 끝나면 위처럼 환경변수를 지웁니다. 같은 창에 남아 있으면 이후 `-AllowDownload`도 자동으로 진행됩니다.

## 8. 발견한 문제와 수정

| # | 내용 | 수정 | 커밋 |
|---|---|---|---|
| 1 | `report.js`(tier NONE 안내)와 `setup.ps1`(`[NONE]` 안내)가 `setup.cmd -From 03`을 `.\` 없이 출력. PowerShell은 `.\` 없이는 현재 폴더 명령을 실행하지 않음 | 두 곳에 `.\` 추가. `doc-paths.test.js`에 `report.js`와 `setup.ps1`의 모든 `setup.cmd -From` 문자열이 `.\`를 갖는지 검사하는 테스트 추가 | `63d6533` |
| 2 | START-HERE 1절이 `dir`에 `.\setup.cmd`가 보인다고 썼음. 실제로는 `setup.cmd`로 보임 | 문구를 "`setup`으로 시작하는 `.cmd` 파일"로 변경, 회귀 테스트 추가 | `63d6533` |
| 3 | `npm test`의 `test/ai/concurrency.test.js` 첫 테스트(`queueMs>0`)가 약 4회 중 1회 간헐 실패. 원인은 벽시계(`Date.now`) 차이로 대기 시간을 재던 것으로 추정(확정 증거 없음) | `performance.now()` 단조 시계로 측정, 대기한 요청은 최소 1ms. 수정 후 연속 7회 모두 통과 | `2c7beed` |

setup 자체(00~report)는 실패 없이 한 번에 끝났습니다. 1회차 PS 5.1 크래시(Task 11에서 발견)는 재발하지 않았습니다.

### 리허설 방식에서 생긴 현상 (제품 버그 아님)

- `05-start`를 `... 2>&1 | Out-String`으로 파이프해서 실행하면 watchdog이 파이프를 물고 있어 명령이 끝나지 않습니다(`Invoke-NtisChildScript` 주석에 있는 알려진 현상). START-HERE는 콘솔에서 직접 실행하도록 안내하므로 해당 없음.
- 표준 출력을 `cmd` 경유로 파일에 리다이렉트하면 07의 JSON 줄 속 한글 항목 이름이 깨져 보입니다(콘솔 코드 페이지 문제로 추정). 실제 콘솔 화면에서는 확인하지 못했습니다. 결과 JSON 파일과 보고서(`migration-report.md`)는 정상입니다.

## 9. 개인 PC에서 다를 수 있는 점 (연구실이 재현하지 못한 것)

- **VRAM 8GB / RAM 16GB.** 모델 파일만 약 22GB(IQ2_XXS 2분할)라 VRAM 8GB에 다 올라가지 않고, RAM 16GB로는 나머지가 부족할 수 있습니다. 연구실은 VRAM 12GB, RAM 64GB라 여유가 컸습니다. 페이지 파일 사용, 디스크 page-in으로 인한 첫 요청 지연, 적재 시간(연구실은 1~3분 이내)이 크게 달라질 수 있고, `-Quick`의 03에서 후보가 전부 제외되어 tier NONE이 될 수도 있습니다.
- **프로필 차이.** 연구실은 `lab-rtx3060-12g`로 돌렸고 `personal-rtx3070-8g` 경로는 이 리허설이 검증하지 못했습니다.
- **llama.cpp 빌드, 모델 양자화.** 연구실은 b13171과 IQ2_XXS를 재사용했습니다. 개인 PC가 다른 빌드를 받으면(02의 다운로드 경로, 연구실은 N 경로였음) 플래그 호환과 속도가 달라질 수 있습니다. 02의 다운로드와 SHA 검증 경로는 이 리허설에서 실행되지 않았습니다.
- **개인 채팅 서버와 GPU 경합.** 연구실에는 경합 상대가 없었습니다(GPU 사용 약 0.3GB). 개인 PC에서 채팅용 llama-server나 게임이 VRAM을 쓰면 03에서 종료 코드 3(`[YIELD]`)이 나옵니다. 이 경로는 단위 테스트로만 검증되었고 실기에서 겪어 보지 않았습니다.
- **Windows 11 대 Windows 10.** 연구실은 Windows 10(19045)입니다. winget, PowerShell 5.1 동작, 예약 작업 로그온 트리거는 Windows 11에서 달리 보일 수 있습니다. `09-autostart -Enable`은 실행하지 않았으므로 실제 등록과 로그온 후 자동 시작은 미검증입니다.
- **기본 데이터 폴더가 C: 드라이브.** 연구실은 D:의 별도 폴더를 썼습니다. 개인 PC는 `%USERPROFILE%\NTISHelper`(C:)에 보고서, 백업, 모델 외 파일이 쌓이므로 C: 여유 공간을 확인해야 합니다. 이 경로가 setup 전체에서 동작하는지는 이 리허설에서 쓰지 않았습니다(2절).
- **Restricted 실행 정책.** 연구실 PC는 정책을 바꾸지 않은 채 `setup.cmd`(프로세스 한정 우회)로 실행해 문제없이 통과했습니다. 새 Windows 11의 기본 Restricted 상태에서의 실제 동작은 `setup.cmd`가 이 경우를 덮도록 설계되어 있다는 근거까지만 확인됩니다.
- **원격 저장소.** 개인 PC는 GitHub에서 clone하고 태그 기반 업데이트(08)를 씁니다. 리허설의 원본은 태그 없는 로컬 저장소라 업데이트 성공 경로(종료 코드 0, 4, 5)는 이 리허설에서 실행되지 않았습니다.

## 10. 남긴 것

- `D:\NTISHelper-labtest\rehearsal`, `D:\NTISHelper-labtest\rehearsal-data`(복사한 LoRA 포함)는 삭제하지 않고 남겨 두었습니다. 지우는 판단은 사용자가 합니다.
- 연구실 서비스 스택은 리허설 전과 같은 정지 상태입니다. 이 리허설이 시작한 프로세스는 남아 있지 않습니다.

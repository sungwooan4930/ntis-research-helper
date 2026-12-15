# START-HERE: 개인 PC에서 NTIS 과제 도우미 AI 서버 설치와 운영

이 문서는 **개인 PC(Windows 11, RTX 3070 8GB, RAM 16GB)** 에서 AI 코딩 도우미 없이 혼자 따라 하기 위한 것입니다. 명령과 "성공하면 이렇게 보입니다"만 적었습니다. 모든 명령은 **일반 PowerShell**(관리자 아님)에서 실행합니다. 단, 8절의 `enable-tunnel`만 관리자 PowerShell이 필요합니다.

이 PC에서의 성능 수치는 아직 없습니다(개인 PC 실측 대기). `setup`이 처음 측정합니다. 문서에 숫자를 적어 두지 않은 이유입니다.

## 0. 준비물

| 항목 | 확인 방법 | 성공하면 이렇게 보입니다 |
|---|---|---|
| NVIDIA 드라이버 | `nvidia-smi` | GPU 이름(RTX 3070)과 표가 나옵니다 |
| 인터넷 | 브라우저로 github.com 열기 | 열립니다 |
| Node.js 18 이상, Git | `node --version`, `git --version` | 버전이 나옵니다. 없으면 `setup`이 설치 여부를 물어봅니다 |
| 한국어 LoRA 파일 + USB | 아래 "한국어 LoRA 준비" | 연구실 PC에서 USB로 복사해 옵니다 |

**GPU를 쓰는 프로그램을 모두 끄세요.** 개인 AI 채팅 서버(llama-server 창), 게임, 영상 편집 등입니다. 켜져 있으면 setup은 00~02단계는 그대로 진행하지만, GPU를 실제로 쓰는 03단계(최적화)에서 시작을 거부하고 종료 코드 3으로 멈춥니다(작업 관리자에서 남의 프로세스를 대신 끄지는 않습니다). 미리 끄면 중간에 멈추지 않습니다.

## 1. 내려받기

**반드시 최신 릴리스 태그를 받습니다.** 태그 없이 받으면 웹사이트용 기본 브랜치(`main`)가 내려오는데, 거기에는 이 문서의 `setup`과 `deploy` 폴더가 아직 없을 수 있습니다.

**최신 태그 찾기:** 브라우저로 저장소 페이지(`https://github.com/sungwooan4930/ntis-research-helper`)를 열고 **Tags**(파일 목록 위의 브랜치 선택 버튼을 눌러 Tags 탭, 또는 주소 뒤에 `/tags`)를 봅니다. `v20261215.1`처럼 `v` + 날짜 8자리 + `.` + 번호 모양의 이름 중 **날짜가 가장 늦은 것(같은 날짜면 번호가 가장 큰 것)** 이 최신입니다. 연구실에서 알려 준 태그가 있으면 그것을 씁니다.

PowerShell을 열고(시작 메뉴에서 "PowerShell" 검색), 설치할 폴더로 이동해 받습니다. 아래는 `C:\` 예시이고, `<최신 릴리스 태그>` 자리에 찾은 이름(예: `v20261215.1`)을 넣습니다(꺾쇠 `< >`는 빼고).

```powershell
cd C:\
git clone --branch <최신 릴리스 태그> https://github.com/sungwooan4930/ntis-research-helper.git
cd C:\ntis-research-helper
```

성공하면 이렇게 보입니다: `Cloning into 'ntis-research-helper'...` 뒤에 `done.`이 나오고(태그를 받았기 때문에 `You are in 'detached HEAD' state` 안내가 함께 나올 수 있습니다. 정상입니다), `dir`에 `START-HERE.md`, `deploy` 폴더, 그리고 `setup`으로 시작하는 `.cmd` 파일이 보입니다. `fatal: Remote branch ... not found`가 나오면 태그 이름을 잘못 쓴 것입니다. Tags 페이지의 이름을 그대로 다시 넣으세요.

git이 없으면: 같은 Tags 페이지에서 최신 태그 옆의 **zip**을 눌러 받아 풀고 그 폴더로 `cd` 합니다(Code, Download ZIP은 `main`을 받으므로 쓰지 않습니다). (나중에 업데이트하려면 git이 필요합니다. 6절)

이후 명령은 모두 이 폴더(`C:\ntis-research-helper`)에서 실행합니다.

## 한국어 LoRA 준비

**왜 필요한가:** 이 LoRA 없이 서비스를 돌리면 한국어 응답에 한자가 섞입니다. 연구실 테스트에서 직접 관측된 현상입니다. 그래서 setup의 품질 점검(한자 0건 기준)도 LoRA가 없으면 실패할 가능성이 높습니다. setup을 시작하기 **전에** 준비해 두는 것을 권합니다.

**1) 연구실 PC에서 USB로 복사.** 연구실 PC의 파일 위치는 다음과 같습니다.

```text
C:\LocalLLM\models\lora\qwen4-35b-a3b-multilingual-fix.gguf
```

USB 드라이브 문자(아래 `E:`는 예시)에 복사합니다.

```powershell
Copy-Item C:\LocalLLM\models\lora\qwen4-35b-a3b-multilingual-fix.gguf E:\
```

**2) 개인 PC에 폴더를 만들고 복사.**

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\NTISHelper\models\lora"
Copy-Item E:\qwen4-35b-a3b-multilingual-fix.gguf "$env:USERPROFILE\NTISHelper\models\lora\"
```

**3) 파일이 같은 파일인지 확인.**

```powershell
(Get-FileHash "$env:USERPROFILE\NTISHelper\models\lora\qwen4-35b-a3b-multilingual-fix.gguf" -Algorithm SHA256).Hash
```

성공하면 이렇게 보입니다: 64자리 값이 한 줄 나오고 그 값이 아래와 **완전히 같습니다**(대소문자 무시).

```text
b126f7b39ce909caab34ba9ab9eb5eb5d69d360bbd56f5367326f49e48979554
```

다르면 복사가 깨졌거나 다른 파일입니다. 다시 복사하세요. 다르면 setup이 그 파일을 사용하지 않습니다.

**4) setup에서 선택.** 2절의 setup이 `02` 단계에서 LoRA 목록을 보여 줍니다. `[approved Korean-fix LoRA]`라고 표시된 번호를 입력하세요. 이미 setup을 한 번 돌렸다면 02부터 다시 실행합니다.

```powershell
.\setup.cmd -From 02
```

**주의:** `-From 02`는 먼저 00(진단, 약 1~2분)을 **자동으로 다시** 실행해 방금 복사한 LoRA를 찾고, 02 이후의 03(최적화, 최대 120분)도 다시 실행합니다. 시간이 부족하면 `.\setup.cmd -From 02 -Quick`(짧은 점검, 결과는 참고용)을 쓰세요. 그래서 setup을 처음 돌리기 **전에** LoRA를 복사해 두는 것이 가장 빠릅니다.

**규칙:** 이 파일(위 해시) 하나만 허용됩니다. 다른 LoRA는 무검열 LoRA를 포함해 정책상 거부되며(`[REJECTED]`), 자동 선택되지도 않습니다. 개인 채팅용 LoRA는 건드리지 않습니다.

## 2. 설치·최적화·테스트: setup

```powershell
.\setup.cmd
```

(`.\setup.cmd`는 이 실행 한 번에만 PowerShell 실행 정책을 우회합니다. 시스템 설정은 바뀌지 않습니다.) 시간이 부족하면 짧은 점검용으로 `.\setup.cmd -Quick`도 있습니다. -Quick 결과는 참고용이며 외부 연결 판단 근거로 부족할 수 있습니다. **처음에는 -Quick 없이 한 번 전체를 돌리는 것을 권합니다.**

### 예상 소요 시간

| 단계 | 하는 일 | 시간 |
|---|---|---|
| 00 진단 | 하드웨어·모델·llama.cpp 탐색(읽기만) | 약 1~2분(디스크가 크면 최대 5분) |
| 01 설치 | Node.js·Git 확인, `npm ci` | 수 분 |
| 02 설정 | 모델·llama-server·프로필·LoRA 선택, 필요하면 llama.cpp 다운로드 | 질문에 답하는 시간 + 다운로드 시간 |
| 03 최적화 | 설정 후보를 하나씩 시험 | 최대 120분. `-Quick`이면 짧음 |
| 04 벤치마크 | 속도 측정 | 수 분~수십 분 |
| 07 테스트 | 인증·보안·품질 점검 | 수 분~수십 분 |
| 보고서 | `migration-report.md`와 번들 ZIP 생성 | 1분 이내 |

03은 PC를 쓰지 않을 때(자기 전 등) 돌리세요. 도중에 GPU와 CPU를 많이 쓰기 때문에 다른 작업이 느려집니다.

### 중간에 물어보는 Y/N과 입력

| 언제 | 질문(영어 원문 일부) | 답 |
|---|---|---|
| 01 | `Install Node.js (또는 Git) with winget now ...?` | 없을 때만 나옵니다. **Y**. 관리자 승인 창이 뜨면 허용 |
| 01 | `Run "npm ci" ...?` | **Y** |
| 02 | `Select model` | 보이는 모델 중 Qwen4-35B-A3B 항목 번호(기본값 그대로 Enter) |
| 02 | `Select llama-server` | 기존 llama.cpp 후보가 보이면 번호 선택(기본값 Enter). 개인 채팅용 설치를 그대로 두고 **재사용만** 하며 수정하지 않습니다 |
| 02 | `Download about N MB now?` | 쓸 수 있는 llama-server가 없을 때만 나옵니다. 공식 GitHub 릴리스입니다. **Y**를 직접 입력해야만 받습니다 |
| 02 | `Select profile` | 이름에 `personal-rtx3070-8g`가 있는 번호 |
| 02 | `Use for service? Enter number(s) ...` | LoRA 선택: `[approved Korean-fix LoRA]` 표시된 번호. 비워 두면 LoRA 없음(`[REJECTED]` 표시 파일은 쓸 수 없음) |
| 02 | `Write config to ... ?` | **Y** |
| 02 직후 | `Continue without Korean LoRA? 07 quality check will likely fail.` | LoRA가 없을 때만 나옵니다. 준비했다면 **N**(멈춤. 위 "한국어 LoRA 준비" 후 `.\setup.cmd -From 02`). 먼저 속도만 보려면 **Y** |
| 03 끝 | `Apply the recommended settings to ... (a backup is kept)?` | 보고서에 "서비스 가능한 설정"이 나왔으면 **Y**. 추천이 없다고 나오면 N |

성공하면 이렇게 보입니다: 마지막에 `[DONE] setup finished.`와 함께 아래 두 줄이 나옵니다.

```text
Report: ...\reports\<타임스탬프>\migration-report.md
Bundle: ...\reports\<타임스탬프>-bundle.zip
```

### 중간에 멈추면

각 단계가 실패하면 `[STOP] step XX: ...`가 나오고, **그대로 복사해 쓸 수 있는 재시작 명령**을 출력합니다. 화면에 나온 **첫 번째 명령(`powershell`로 시작하는 줄)을 그대로 복사해서** 실행하세요. 같은 뜻의 짧은 형태는 `.\setup.cmd -From 03`입니다(PowerShell은 현재 폴더의 명령을 `.\` 없이는 실행하지 않습니다). 끝난 단계는 자동으로 건너뜁니다. 원인을 고치고 그 명령을 실행하면 됩니다. 종료 코드 3이면 GPU 사용 중입니다(위 "GPU를 쓰는 프로그램을 모두 끄세요").

**예외: 04(벤치마크)나 07(테스트)이 실패하면** setup은 그 단계를 실패로 기록한 채 **보고서와 번들까지 만든 뒤** `[STOP]`과 재시작 명령을 출력하고 오류 코드로 끝납니다(04가 실패하면 07은 건너뜁니다). 실패한 결과도 연구실 판단에 필요하니 그 번들을 3절대로 가져가세요.

`03`이 "서비스 가능한 설정 없음"(tier NONE)으로 끝나는 것은 실패가 아닙니다. 04와 07은 건너뛰고 보고서는 만들어집니다. 그 보고서를 3절의 방법대로 연구실에 가져가세요.

## 3. 보고서 번들을 연구실로 가져오기

setup이 끝나면 데이터 폴더에 ZIP이 생깁니다.

```powershell
explorer "$env:USERPROFILE\NTISHelper\reports"
```

가장 최근 시간의 `<타임스탬프>-bundle.zip`을 USB에 복사하거나 자신에게 이메일로 보내 연구실 PC로 가져가 연구실 Claude에게 전달하세요.

- **들어 있는 것:** 비밀정보를 지운 `.json`과 `.md` 파일뿐입니다(진단, 벤치마크, 테스트, 추천 설정, `migration-report.md`). 경로의 사용자 이름은 `~`로 바뀌어 있습니다.
- **절대 들어 있지 않은 것:** API 키, `secrets` 폴더, Cloudflare 토큰, `.env`, `config\local.json`, 모델·LoRA 파일, 연구계획서나 요청·응답 원문. 비밀이 남아 있으면 번들 생성 자체가 거부됩니다(`[REFUSED]`).

연구실에서 Claude가 결과를 보고 코드를 개선하면 새 버전 태그가 올라옵니다. 그러면 6절로 반영합니다.

## 4. 서비스 시작과 중지

### 가장 간단한 방법: 더블클릭

저장소 폴더(`C:\ntis-research-helper`)의 파일 세 개를 더블클릭하면 됩니다. 창은 끝나면 "계속하려면 아무 키나 누르십시오"에서 멈추므로 결과를 읽고 닫으세요.

| 파일 | 하는 일 | 언제 |
| --- | --- | --- |
| `ntis-on.cmd` | 서비스 켜기 (끄기로 멈춘 상태도 풀고 켬, 1~3분) | 다른 작업을 마쳤을 때, 자리를 비울 때 |
| `ntis-off.cmd` | 서비스 끄기 (감시 프로그램도 다시 켜지 않음) | 게임, 영상, 개인 AI 채팅, 브라우저 탭 여러 개 등 무거운 작업 전에 |
| `ntis-status.cmd` | 켜짐/꺼짐 확인 (아무것도 바꾸지 않음) | 궁금할 때 |

바탕화면 바로가기가 편하면 한 번만 실행하세요(묻고 나서 바탕화면에 "NTIS AI 켜기/끄기/상태" 바로가기 3개만 만듭니다. 지우려면 바로가기를 삭제하면 됩니다):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File deploy\windows\make-shortcuts.ps1
```

서비스가 켜져 있으면 RAM 약 11GB와 GPU 메모리 약 7GB를 차지하고, 켜진 뒤에는 다른 프로그램에 GPU를 양보하지 않습니다. 무거운 작업 전에는 꺼 두세요. 꺼져 있는 동안 사이트의 과제 검색은 그대로 되고, AI 평가·검토는 "운영자 AI 서버가 꺼져 있습니다" 안내가 나옵니다(외부 무료 AI 허용에 체크하면 외부 AI로 처리).

### 명령으로 하는 방법

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File deploy\windows\05-start.ps1
```

성공하면 이렇게 보입니다: `[OK] llama-server /health 200`, `[OK] Gateway /health 200`이 나옵니다(모델 적재에 1~3분). 확인:

```powershell
curl.exe -s http://127.0.0.1:8081/health
```

`{"status":"ok"}`가 나오면 정상입니다. 이 명령은 감시 프로그램(watchdog)도 함께 시작합니다. 종료 코드 3과 `[YIELD]`가 나오면 다른 프로그램이 GPU를 쓰는 중이니 그 프로그램을 끄고 다시 실행하세요.

중지(점검 모드):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File deploy\windows\06-stop.ps1
```

성공하면 이렇게 보입니다: `[OK] maintenance.flag 생성`, 그리고 `watchdog`, `gateway`, `llama` 각각 `종료` 또는 `실행 중 아님`. 중지하는 동안 감시 프로그램은 다시 시작하지 않습니다. 다시 켜려면 `06-stop.ps1 -Resume`(점검 모드 해제 후 시작)을 실행합니다.

## 5. 로그온 때 자동 시작 (선택)

PC를 켜서 로그인하면 서비스가 자동으로 뜨게 합니다. 관리자 권한은 필요 없습니다. 먼저 무엇이 등록될지만 보려면:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File deploy\windows\09-autostart.ps1 -WhatIf
```

등록:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File deploy\windows\09-autostart.ps1 -Enable
```

Y/N에 **Y**. 성공하면 이렇게 보입니다: `[OK] task 'NTIS-AI-Local' registered`. 다음 로그온 후 2~3분 뒤 4절의 `curl.exe` 확인이 `{"status":"ok"}`면 정상입니다. (개인 PC 실측 대기: 로그온 자동 시작은 아직 이 PC에서 확인되지 않았습니다.)

해제:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File deploy\windows\09-autostart.ps1 -Disable
```

게임 등으로 GPU를 쓸 때는 서비스가 양보합니다. watchdog이 5분마다 다시 시도하고, GPU가 비면 자동으로 돌아옵니다.

## 6. 업데이트

연구실에서 새 버전을 올렸다고 알려 주면 실행합니다. 먼저 새 버전이 있는지만 확인:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File deploy\windows\08-update.ps1 -CheckOnly
```

실제 업데이트(Y/N을 물어봅니다. **Y**):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File deploy\windows\08-update.ps1
```

모델, LoRA, 비밀키, Cloudflare 설정, `config\local.json`은 건드리지 않습니다. 업데이트가 실패하면 자동으로 되돌립니다. 종료 코드:

| 코드 | 뜻 | 할 일 |
|---:|---|---|
| 0 | 업데이트 성공 | 4절의 `/health` 확인 |
| 10 | 업데이트할 것이 없음: 이미 최신이거나, 아직 릴리스 태그가 하나도 없음(`[INFO] no release tags`) | 없음. 아무것도 바뀌지 않았습니다 |
| 2 | Y/N에서 거부 | 아무것도 바뀌지 않았습니다 |
| 3 | GPU 사용 중 또는 03-optimize 실행 중 | GPU 프로그램을 끄고(또는 최적화가 끝난 뒤) 다시 실행. 아무것도 바뀌지 않았습니다 |
| 4 | 업데이트 실패, **자동 복구 성공** | 이전 버전으로 돌아와 있습니다. 화면의 실패 이유를 복사해 연구실에 전달 |
| 5 | 업데이트 실패, **복구도 실패** | 화면에 복구 방법이 출력됩니다. 그대로 따르고(7절 `10-rollback`도 시도) 연구실에 알리세요 |
| 1 | 그 밖의 오류 | 아무것도 바뀌지 않았습니다. 메시지를 연구실에 전달 |

## 7. 문제가 생겼을 때: 되돌리기

가장 최근 업데이트를 되돌립니다(Y/N에 **Y**).

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File deploy\windows\10-rollback.ps1
```

특정 백업으로 되돌리려면 `-To <백업 폴더 이름>`(`%USERPROFILE%\NTISHelper\backups\` 아래 폴더 중 안에 `update.json`이 들어 있는 폴더의 이름)을 붙입니다. `update.json`이 없는 폴더(설정 백업만 있는 폴더)는 쓸 수 없습니다. 성공하면 이렇게 보입니다: 마지막 줄이 `[OK] rolled back to ... (backup <타임스탬프> kept)`이고, 4절의 `/health`가 `{"status":"ok"}`입니다.

**백업 폴더 주의:** `%USERPROFILE%\NTISHelper\backups\<타임스탬프>\`에는 `.env`와 `local.json`의 **복사본**이 들어 있습니다(비밀키가 포함될 수 있음). 이 폴더를 다른 사람에게 주거나 메일·클라우드에 올리지 마세요. 오래된 백업은 롤백이 더 필요 없다고 확신할 때 손으로 지워도 됩니다(자동으로 지우지 않습니다).

## 8. 외부 연결 (Cloudflare 터널, 선택)

이 단계는 **연구실에서 보고서를 보고 승인한 뒤에만** 합니다. 승인 전에는 하지 마세요.

**먼저 알아 둘 것:** `enable-tunnel`의 조건 확인은 벤치마크 통과, 테스트 3개 항목(Gateway 인증, 무인증 차단, 출력 검증), 토큰 파일, 7일 이내 결과만 봅니다. **한자 혼입 같은 한국어 품질과 `-Quick` 여부는 확인하지 않습니다.** 품질 판단은 연구실의 승인이 대신합니다. 07 품질 점검이 실패한 상태(예: 한국어 LoRA 없음)에서는 연결하지 마세요.

순서는 다음과 같습니다([docs/CLOUDFLARE.md](docs/CLOUDFLARE.md)의 단계 번호).

1. Cloudflare 쪽 1~8단계(계정, Zero Trust, 애플리케이션, Service Token, 정책, 터널 만들기)를 CLOUDFLARE.md대로 합니다.
2. 이 PC에서 토큰 파일을 만들고 `enable-tunnel`을 실행합니다(아래 1~3).
3. 대시보드에서 10단계(Public Hostname)와 11단계(Access 보호)를 설정합니다.
4. 13단계(무인증 접근 차단 테스트)를 통과시킵니다.
5. 마지막으로 12단계와 14단계(Render 환경변수, `LOCAL_ENABLED=true`는 맨 끝)를 합니다.

**1) 토큰 파일 만들기.** 터널을 만들면 대시보드가 `cloudflared.exe service install eyJ...` 같은 **전체 명령**을 보여 줍니다. **그 명령은 실행하지 마세요**(조건 확인을 건너뛰게 됩니다). 그 안에서 `eyJ`로 시작하는 **긴 문자열만** 복사합니다. 토큰은 명령줄이나 채팅에 쓰지 않습니다. 아래 명령으로 메모장을 열면 "파일을 만들겠습니까?"라고 물으니 **예**를 누르고, 복사한 문자열만(다른 글자, 따옴표, 빈 줄 없이 한 줄) 붙여 넣고 저장합니다.

```powershell
notepad "$env:USERPROFILE\NTISHelper\secrets\cloudflared-token.txt"
```

**2) cloudflared 설치.** 자동 설치되지 않습니다. 실행하면 관리자 승인(UAC) 창이 뜹니다.

```powershell
winget install --id Cloudflare.cloudflared
```

**3) 연결.** 관리자 PowerShell(시작 메뉴에서 PowerShell 우클릭, 관리자 권한으로 실행)에서 저장소 폴더로 이동해 실행합니다.

```powershell
cd C:\ntis-research-helper
powershell -NoProfile -ExecutionPolicy Bypass -File deploy\windows\enable-tunnel.ps1
```

스크립트는 먼저 위 조건을 확인합니다. 하나라도 빠지면 빠진 항목을 한국어로 출력하고 **종료 코드 4**로 끝납니다(아무것도 바뀌지 않음). 통과하면 무엇을 할지 알려 주고 Y/N을 묻습니다.

| 종료 코드 | 뜻 |
|---:|---|
| 0 | 완료 |
| 1 | 오류(토큰 파일을 읽을 수 없음, 토큰 형식이 이상함: 한 줄 문자열만 있어야 함 등). 화면의 `[FAIL]` 메시지 확인 |
| 2 | Y/N에서 거부 |
| 3 | 설정 파일(`config\local.json`) 없음. 먼저 `.\setup.cmd` |
| 4 | 조건 미충족(빠진 항목 출력). 항목을 해결(예: `.\setup.cmd -From 04`로 새 결과 만들기) 후 재실행 |
| 5 | 관리자 권한 아님. 관리자 PowerShell에서 다시 실행 |
| 6 | cloudflared 미설치. 위 2)의 winget 명령 실행 |
| 7 | cloudflared 명령 실패 |

성공하면 이렇게 보입니다: `[OK] cloudflared service installed`. 확인:

```powershell
Get-Service cloudflared
```

`Status`가 `Running`이고, Cloudflare 대시보드의 Zero Trust, Networks, Tunnels에서 터널이 HEALTHY면 정상입니다.

**토큰이 어디에 남는가:** 스크립트는 토큰을 화면과 로그에 출력하지 않습니다. 그러나 `cloudflared service install`은 Windows 서비스를 `tunnel run --token <토큰>` 형태로 등록하므로, 토큰은 **서비스 등록 정보(`sc qc cloudflared`로 보임)와 실행 중인 서비스의 명령줄에 계속 남습니다.** 이 PC를 혼자 쓰는 환경에서는 허용할 수 있는 수준입니다. 다른 사람이 관리자로 접속하는 PC에서는 하지 마세요. 토큰이 유출됐을 수 있다면 Cloudflare 대시보드에서 토큰을 새로 만들고(롤) 서비스를 다시 설치하세요(`-Disable` 후 새 토큰 파일로 재실행).

그다음 3~5번(대시보드 10, 11단계 → 13단계 → Render 12, 14단계)은 [docs/CLOUDFLARE.md](docs/CLOUDFLARE.md)와 [DEPLOYMENT.md](DEPLOYMENT.md)를 따릅니다.

연결 해제(관리자 PowerShell, Y/N):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File deploy\windows\enable-tunnel.ps1 -Disable
```

## 문제 해결

| 증상 | 원인 | 명령 |
|---|---|---|
| `setup`/`05-start`가 종료 코드 3, `[YIELD] ... FOREIGN_LLAMA` | 다른 llama-server(개인 채팅 서버)가 실행 중 | 그 프로그램을 끈 뒤 같은 명령 다시. setup이면 화면에 나온 `.\setup.cmd -From XX` |
| 종료 코드 3, `[YIELD] ... LOW_VRAM: free GPU memory N MiB < required M MiB` (watchdog이면 `watchdog.log`에 5분마다 같은 줄) | GPU 여유 메모리(N)가 서비스 시작 기준(M)보다 적음. 개인 PC 프로필의 기준 7000 MiB는 아직 이 PC에서 재 보지 않은 추정값입니다. 화면 관리자, 하드웨어 가속을 쓰는 브라우저, 채팅·영상 앱도 GPU 메모리를 씁니다 | 아래 "GPU 여유 메모리 기준 낮추기" |
| `05-start`가 `llama-server /health N초 내 응답 없음` | 모델 적재가 대기 시간보다 오래 걸림(첫 적재, 느린 디스크) | `config\local.json`의 `"overrides"`에 `"llamaWaitSec": 540`(60~540초)을 넣고 다시 실행. 03 최적화를 끝냈다면 측정한 적재 시간의 2배(최소 180초)를 자동으로 씁니다 |
| 응답에 한자가 섞임, 07 품질 점검 실패 | 한국어 LoRA가 적용되지 않음 | 위 "한국어 LoRA 준비" 후 `.\setup.cmd -From 02` |
| setup이 중간에 멈춤(`[STOP] step XX`) | 그 단계 실패. 원인은 화면 위쪽 `[FAIL]` 줄 | 화면에 출력된 `.\setup.cmd -From XX` 그대로 실행 |
| 업데이트가 되돌려짐(종료 코드 4) | 새 버전이 테스트에 실패해 자동 복구됨 | 서비스는 이전 버전. 실패 이유를 연구실에 전달 |
| 업데이트 후 서비스가 이상함 | 새 버전의 문제 | `powershell -NoProfile -ExecutionPolicy Bypass -File deploy\windows\10-rollback.ps1` |
| "서비스가 응답 없음" (`/health`가 안 나옴) | 서비스가 꺼졌거나, 적재 중이거나, 점검 모드이거나, GPU 양보 중 | 1) `06-stop.ps1`로 정리 2) `05-start.ps1` 3) 로그: `%USERPROFILE%\NTISHelper\logs\` 의 `llama-server.err.log`, `gateway.err.log`, `watchdog.log` |
| `05-start`가 "점검 모드" 메시지로 아무것도 안 함 | `06-stop`으로 중지해 둔 상태 | `powershell -NoProfile -ExecutionPolicy Bypass -File deploy\windows\06-stop.ps1 -Resume` |
| `watchdog-gaveup.flag`가 생김 | watchdog이 5번 연속 복구 실패 후 멈춤 | 로그 확인 후 원인을 고치고 `05-start.ps1`이 성공하면 `logs\watchdog-gaveup.flag` 삭제 |
| 디스크가 모자람 | 보고서·백업이 쌓임 | `%USERPROFILE%\NTISHelper\reports`, `backups`의 오래된 폴더를 손으로 삭제(최근 것은 남기세요) |

### GPU 여유 메모리 기준 낮추기

1) 먼저 GPU를 쓰는 프로그램(게임, 영상, 브라우저 등)을 닫고 같은 명령을 다시 실행합니다.

2) 아무것도 켜 두지 않았는데도 `LOW_VRAM`이 계속되면, 지금 여유 메모리를 봅니다.

```powershell
nvidia-smi --query-gpu=memory.free --format=csv
```

3) 메모장으로 `config\local.json`을 엽니다(`notepad config\local.json`). `"overrides": {` 안에 `"minFreeVramMib"` 한 줄을 넣습니다. 값은 2)에서 본 숫자보다 **조금 낮게**(예: 6812가 보이면 6500) 합니다. 이미 다른 항목이 있으면 앞 줄 끝에 쉼표가 있어야 합니다. 예:

```json
  "overrides": {
    "ctx": 16384,
    "minFreeVramMib": 6500
  }
```

저장한 뒤 같은 명령을 다시 실행합니다. 이 파일은 업데이트(6절)가 건드리지 않으므로 값이 유지됩니다. 너무 낮추면 모델 적재가 실패하거나 느려질 수 있습니다. 03 최적화가 시작할 때 본 여유 메모리와 기준은 보고서(`migration-report.md`의 "최적화 시작 시 GPU 여유 메모리")에 기록되니, 정한 값과 함께 연구실에 알려 주세요.

그래도 해결되지 않으면 `.\setup.cmd -From report`로 보고서 번들을 새로 만들어 연구실 Claude에게 가져가세요.

운영 절차의 자세한 설명(Watchdog 동작, 모델 교체, 지표별 대응)은 [docs/OPERATIONS.md](docs/OPERATIONS.md)에 있습니다.

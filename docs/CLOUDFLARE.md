# Cloudflare Tunnel 연결 가이드

**상태: 활성화하지 않았다(보류).** 이 문서는 나중에 연결할 때 따를 절차이다. 구현된 코드(`lib/ai/providers/local-gateway.js`)는 `LOCAL_ENABLED=true`와 URL, 키, Service Token이 있으면 바로 쓸 수 있게 준비되어 있다.

**운영 기준은 개인 PC이다.** 서비스(llama-server, Gateway)와 이 문서의 cloudflared는 개인 PC에서 돌린다. 연구실 PC는 개발·검증 전용이라 **연구실 PC에는 cloudflared, 터널, SSH 서버, VPN, 원격접속 서비스를 설치하거나 켜지 않는다.** 개인 PC에서의 연결은 `deploy\windows\enable-tunnel.ps1`이 조건을 확인하고 사용자 승인(Y/N)과 관리자 권한을 거쳐서만 진행한다(아래 "개인 PC에서 연결" 절).

## 보류 이유와 선행 조건

- **승인**: 개인 PC에서 연구 지원 서비스를 외부에 연결해도 되는지 사용자가 판단하고, 연구실에서 개인 PC의 보고서 번들(벤치마크·테스트 결과)을 검토해 연결을 승인한다. 대학 네트워크·연구실 자산은 쓰지 않는다. 승인이 없으면 이 단계는 진행하지 않는다.
- **도메인**: Named Tunnel과 Access 앱에는 Cloudflare가 관리하는 호스트 이름이 필요하다. 도메인을 새로 사면 연 1~2만원 정도이고, 기관이 하위 도메인을 위임해 주는 방법도 있다. 도메인이 없으면 이 단계는 보류한다.
- **Quick Tunnel 사용 금지**: `trycloudflare.com` 임시 주소는 Access 인증을 붙일 수 없고 재시작할 때마다 URL이 바뀐다. 인증 없는 공개 추론 엔드포인트가 되므로 운영에서 쓰지 않는다.

그동안(또는 개인 PC가 꺼져 있거나 GPU를 양보하는 동안) 평가·검토는 동의한 사용자의 클라우드(Groq) 폴백으로만 동작한다. 영향은 [DEPLOYMENT.md](../DEPLOYMENT.md) 0절 참고.

## 구성도

```text
Render ──HTTPS + CF-Access-Client-Id/Secret + Gateway API Key──▶ Cloudflare Access
   ──▶ Cloudflare Named Tunnel ──▶ cloudflared(개인 PC) ──▶ 127.0.0.1:8081 (Gateway) ──▶ 127.0.0.1:9931 (llama-server)
```

Tunnel은 개인 PC가 Cloudflare로 먼저 연결하므로 포트포워딩이 필요 없다. 대신 공개 호스트 이름에 인증이 걸려 있지 않으면 누구나 접근할 수 있으므로 Tunnel과 Access를 반드시 함께 구성한다.

## 14단계 (스펙 7.2)

| 순서 | 작업 | 세부 사항 |
|---:|---|---|
| 1 | 연결 승인 확인 | 연구실이 보고서 번들을 검토해 승인. 개인 PC 사용 |
| 2 | Cloudflare 계정 설정 | 무료 플랜 |
| 3 | 도메인 확인 | 보유 도메인 또는 위임받은 하위 도메인 |
| 4 | Zero Trust 구성 | 무료 플랜. 팀 이름(team name)을 기록해 둔다 |
| 5 | Self-hosted Application 생성 | Gateway 전용 호스트 이름(예: `ai-api.example.com`). 생성 후 Application Audience(AUD) 태그를 기록 |
| 6 | Service Token 생성 | Render 서버 전용. Client ID와 Secret은 한 번만 표시되므로 바로 안전한 곳에 보관 |
| 7 | Access Policy 설정 | Action을 `Service Auth`로 하고 위 Service Token만 포함. 다른 허용 규칙(Everyone 등)은 두지 않는다 |
| 8 | Named Tunnel 생성 | NTIS Gateway 전용. 대시보드(Zero Trust, Networks, Tunnels)에서 만들고 **터널 토큰**을 받는다(원격 관리형). 로컬 관리형(`cloudflared tunnel create`)을 쓰려면 아래 설정 파일 절 참고 |
| 9 | cloudflared 설치 | **개인 PC**: `winget install --id Cloudflare.cloudflared`(자동 설치되지 않음). 연구실 PC에는 설치하지 않는다 |
| 10 | Public Hostname 설정 | `ai-api.example.com` → `http://127.0.0.1:8081`(대시보드의 Public Hostname. **`enable-tunnel` 실행 뒤에** 설정). 입력란이 둘로 나뉜다: Type=`HTTP`, URL=`127.0.0.1:8081`(앞에 `http://`를 붙이지 않는다). 최신 대시보드에서는 "Published application routes"라고 부를 수 있다. 로컬 관리형이면 `local-gateway/cloudflared.example.yml`을 복사해 사용 |
| 11 | JWT 검증 활성화 | 설정 파일의 `originRequest.access.required: true`(+ `teamName`, `audTag`) 또는 대시보드의 "Protect with Access" |
| 12 | Render 환경변수 등록 | `LOCAL_API_URL`, `LOCAL_API_KEY`, `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET`, 마지막에 `LOCAL_ENABLED=true` |
| 13 | 무인증 접근 테스트 | 아래 명령. 모든 무인증 추론 요청이 차단되어야 한다 |
| 14 | 실제 연결 테스트 | 합성 데이터(`test/fixtures/proposals`)만 사용 |

## cloudflared 설정 템플릿

`local-gateway/cloudflared.example.yml`의 핵심은 ingress 규칙 2개이다.

```yaml
ingress:
  - hostname: ai-api.example.com
    service: http://127.0.0.1:8081
    originRequest:
      access:
        required: true
        teamName: <ZERO_TRUST_TEAM_NAME>
        audTag:
          - <ACCESS_APPLICATION_AUD_TAG>
  - service: http_status:404
```

`example.com`과 `<...>` 자리는 실제 값으로 바꾼다. UUID, credentials 파일, AUD 태그가 들어간 파일은 커밋하지 않는다.

로컬 관리형으로 실행하는 예(개인 PC, 값 자리는 직접 채운다):

```powershell
cloudflared tunnel --config <CONFIG_PATH> run <TUNNEL_NAME>
```

운영 경로는 대시보드에서 만든 **원격 관리형 터널 + Windows 서비스**이다. `enable-tunnel.ps1`이 이 서비스를 설치한다. 서비스는 Windows가 관리하므로 `watchdog.ps1`은 cloudflared를 감시하지 않는다(필요 없음). 서비스 상태는 `Get-Service cloudflared`로 본다.

## 개인 PC에서 연결: enable-tunnel

**순서:** 1~8단계(Cloudflare 쪽, 터널 생성과 토큰 확보) → 토큰 파일 → `enable-tunnel`(아래) → 대시보드에서 **10단계(Public Hostname)와 11단계(Access 보호)** → 13단계(무인증 차단 테스트) → 12단계와 14단계(Render 환경변수, `LOCAL_ENABLED=true`는 맨 마지막). 절차는 [START-HERE.md](../START-HERE.md) 8절과 같다.

1. **토큰 파일 만들기.** 대시보드는 `cloudflared.exe service install eyJ...` 전체 명령을 보여 주는데, **그 명령은 실행하지 않는다**(게이트를 건너뛰게 된다). `eyJ`로 시작하는 긴 문자열만 복사한다. 토큰은 명령줄이나 채팅에 쓰지 않는다. 메모장(새 파일 생성 질문에는 예)에 붙여 넣고 `<데이터 폴더>\secrets\cloudflared-token.txt`(기본 `%USERPROFILE%\NTISHelper\secrets\`)로 저장한다(한 줄, 다른 글자 없이).
2. **cloudflared 설치**: `winget install --id Cloudflare.cloudflared`(UAC 창이 뜬다).
3. **관리자 PowerShell**에서 저장소 폴더로 이동해 실행한다.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File deploy\windows\enable-tunnel.ps1
```

스크립트는 다음 **게이트**를 모두 확인한다. 하나라도 빠지면 항목을 출력하고 종료 코드 4로 끝나며 아무것도 바꾸지 않는다.

| 조건 | 근거 |
|---|---|
| 최근 7일 이내의 `benchmark-results.json`이 통과(`passed`) | `04-benchmark` |
| 최근 7일 이내의 `test-results.json`에서 `gatewayAuth`, `unauthBlocked`, `outputValid`가 모두 `true`(건너뜀 `null`은 통과가 아님) | `07-test` |
| 토큰 파일 존재 | 위 1번 |
| 사용자 승인 | 스크립트의 Y/N. 무엇을 하는지(cloudflared Windows 서비스 설치, 터널 연결) 알려 준다 |

이후 관리자 권한을 확인하고(아니면 안내 후 종료 코드 5. 자동으로 권한을 올리지 않는다), cloudflared가 없으면 winget 명령을 알려 주고 종료 코드 6, 있으면 `cloudflared service install <토큰>`을 실행한다. 토큰은 화면과 로그에 나오지 않는다. 다만 `cloudflared service install`은 서비스를 `tunnel run --token <토큰>`으로 등록하므로 토큰은 **서비스 등록 정보(`sc qc cloudflared`로 보임)와 실행 중인 서비스의 명령줄에 계속 남는다.** 혼자 쓰는 개인 PC에서는 허용할 수 있는 수준이며, 다른 사람이 관리자로 접속하는 PC에서는 하지 않는다. 유출이 의심되면 대시보드에서 토큰을 새로 만들고 `-Disable` 후 새 토큰 파일로 다시 설치한다.

확인과 해제:

```powershell
Get-Service cloudflared    # Status가 Running
powershell -NoProfile -ExecutionPolicy Bypass -File deploy\windows\enable-tunnel.ps1 -Disable    # 관리자, Y/N 후 서비스 제거
```

대시보드의 터널 상태가 HEALTHY이면 **10단계와 11단계를 대시보드에서 설정한 뒤** 13단계(무인증 접근 테스트)로 넘어간다. **Render의 `LOCAL_ENABLED`는 12, 13, 14단계가 끝난 뒤 맨 마지막에만 `true`로 바꾼다.**

**게이트가 보지 않는 것:** 게이트는 위 표의 조건만 본다. 한국어 품질(한자 혼입, `qualityOk`)과 `-Quick` 여부는 확인하지 않는다. 품질 판단은 연구실의 승인(보고서 검토)이 대신하므로, 07 품질 점검이 실패하는 동안에는 활성화하지 않는다.

## 무인증 접근 테스트 (13단계)

아래 요청은 모두 **차단**되어야 한다. 키 값은 입력하지 않고 환경변수 이름으로 둔다. `ai-api.example.com`은 실제 호스트로 바꾼다.

```bash
# 1) 아무 헤더 없음: Access가 로그인 페이지로 리다이렉트(302)하거나 403. 200이면 실패
curl -s -o /dev/null -w "%{http_code}\n" https://ai-api.example.com/health

# 2) 추론 요청, 인증 없음: 200이면 실패
curl -s -o /dev/null -w "%{http_code}\n" -X POST https://ai-api.example.com/v1/tasks \
  -H "Content-Type: application/json" \
  -d '{"requestId":"t","task":"keywords","input":{"text":"테스트"},"schemaVersion":"1"}'

# 3) Service Token만 있고 Gateway 키 없음: Gateway가 401. 200이면 실패
curl -s -o /dev/null -w "%{http_code}\n" -X POST https://ai-api.example.com/v1/tasks \
  -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"requestId":"t","task":"keywords","input":{"text":"테스트"},"schemaVersion":"1"}'
```

통과 조건의 정상 경로(Service Token + Gateway 키 둘 다, 합성 입력)는 200이어야 한다.

```bash
curl -s -X POST https://ai-api.example.com/v1/tasks \
  -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" \
  -H "Authorization: Bearer $LOCAL_API_KEY" -H "Content-Type: application/json" \
  -d '{"requestId":"t","task":"keywords","input":{"text":"딥러닝 기반 의료영상 판독 보조 기술 연구"},"schemaVersion":"1"}'
```

추가 확인: 개인 PC 밖(예: 휴대폰 데이터)에서 `http://<PC 공인 IP>:8081`이 열리지 않아야 한다(Gateway는 `127.0.0.1` 전용).

## 연결 후 점검

- `GET /api/admin/ai-status`(Bearer `ADMIN_TOKEN`)에서 `local`이 enabled이고 breaker가 CLOSED인지 확인한다.
- 개인 PC를 꺼서(또는 GPU 프로그램을 켜 서비스를 양보시켜) 폴백이 설계대로 동작하는지(동의 없음 503, 동의 있음 Groq) 확인한다. 순서는 [DEPLOYMENT.md](../DEPLOYMENT.md) 3절.
- Service Token은 만료일이 있다. 갱신 시 Render의 `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET`을 함께 바꾼다.

## 대안 메모: NTIS 호출을 개인 PC로 우회

Tunnel 연결이 끝나면, NTIS Open API의 허용 IP 문제([OPERATIONS.md](OPERATIONS.md) 6절)를 해결하는 대안으로 NTIS 호출 자체를 개인 PC(공인 IP가 고정이거나 등록 가능한 경우에 한함. 가정용 회선은 보통 유동 IP)로 보내는 방법을 검토할 수 있다. 구현되어 있지 않다. **2026-12-15 결론:** 이 개인 PC는 집 인터넷(유동 IP)이라 이 대안은 쓰지 않는다. 현재 Render IP를 등록해 두고 서버 시작 로그로 지켜본다(OPERATIONS.md 6절).

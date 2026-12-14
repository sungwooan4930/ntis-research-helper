# Cloudflare Tunnel 연결 가이드

**상태: 활성화하지 않았다(보류).** 이 문서는 나중에 연결할 때 따를 절차이다. 구현된 코드(`lib/ai/providers/local-gateway.js`)는 `LOCAL_ENABLED=true`와 URL, 키, Service Token이 있으면 바로 쓸 수 있게 준비되어 있다.

## 보류 이유와 선행 조건

- **기관 승인**: 연구실 PC의 연산을 외부 서비스에 쓰고 외부 네트워크와 연결하는 것에 대한 승인이 필요하다. 승인이 없으면 이 단계는 진행하지 않는다.
- **도메인**: Named Tunnel과 Access 앱에는 Cloudflare가 관리하는 호스트 이름이 필요하다. 도메인을 새로 사면 연 1~2만원 정도이고, 기관이 하위 도메인을 위임해 주는 방법도 있다. 도메인이 없으면 이 단계는 보류한다.
- **Quick Tunnel 사용 금지**: `trycloudflare.com` 임시 주소는 Access 인증을 붙일 수 없고 재시작할 때마다 URL이 바뀐다. 인증 없는 공개 추론 엔드포인트가 되므로 운영에서 쓰지 않는다.

그동안 평가·검토는 동의한 사용자의 클라우드(Groq) 폴백으로만 동작한다. 영향은 [DEPLOYMENT.md](../DEPLOYMENT.md) 0절 참고.

## 구성도

```text
Render ──HTTPS + CF-Access-Client-Id/Secret + Gateway API Key──▶ Cloudflare Access
   ──▶ Cloudflare Named Tunnel ──▶ cloudflared(연구실 PC) ──▶ 127.0.0.1:8081 (Gateway) ──▶ 127.0.0.1:9931 (llama-server)
```

Tunnel은 연구실 PC가 Cloudflare로 먼저 연결하므로 포트포워딩이 필요 없다. 대신 공개 호스트 이름에 인증이 걸려 있지 않으면 누구나 접근할 수 있으므로 Tunnel과 Access를 반드시 함께 구성한다.

## 14단계 (스펙 7.2)

| 순서 | 작업 | 세부 사항 |
|---:|---|---|
| 1 | 기관 승인 확인 | 연구실 PC 외부 서비스 연산 활용 및 네트워크 연결 |
| 2 | Cloudflare 계정 설정 | 무료 플랜 |
| 3 | 도메인 확인 | 보유 도메인 또는 위임받은 하위 도메인 |
| 4 | Zero Trust 구성 | 무료 플랜. 팀 이름(team name)을 기록해 둔다 |
| 5 | Self-hosted Application 생성 | Gateway 전용 호스트 이름(예: `ai-api.example.com`). 생성 후 Application Audience(AUD) 태그를 기록 |
| 6 | Service Token 생성 | Render 서버 전용. Client ID와 Secret은 한 번만 표시되므로 바로 안전한 곳에 보관 |
| 7 | Access Policy 설정 | Action을 `Service Auth`로 하고 위 Service Token만 포함. 다른 허용 규칙(Everyone 등)은 두지 않는다 |
| 8 | Named Tunnel 생성 | NTIS Gateway 전용 (`cloudflared tunnel create <이름>`) |
| 9 | cloudflared 설치 | 연구실 PC |
| 10 | Public Hostname 설정 | `ai-api.example.com` → `http://127.0.0.1:8081`. 로컬 관리형이면 `local-gateway/cloudflared.example.yml`을 복사해 사용 |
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

실행 예(연구실 PC, 값 자리는 직접 채운다):

```powershell
cloudflared tunnel --config <CONFIG_PATH> run <TUNNEL_NAME>
```

cloudflared를 Windows 서비스로 등록할지, `watchdog.ps1`과 함께 둘지는 연결 후 정한다(현재 `watchdog.ps1`은 cloudflared를 감시하지 않는다).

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

추가 확인: 연구실 PC 밖(예: 휴대폰 데이터)에서 `http://<PC 공인 IP>:8081`이 열리지 않아야 한다(Gateway는 `127.0.0.1` 전용).

## 연결 후 점검

- `GET /api/admin/ai-status`(Bearer `ADMIN_TOKEN`)에서 `local`이 enabled이고 breaker가 CLOSED인지 확인한다.
- 연구실 PC를 꺼서 폴백이 설계대로 동작하는지(동의 없음 503, 동의 있음 Groq) 확인한다. 순서는 [DEPLOYMENT.md](../DEPLOYMENT.md) 3절.
- Service Token은 만료일이 있다. 갱신 시 Render의 `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET`을 함께 바꾼다.

## 대안 메모: NTIS 호출을 연구실 PC로 우회

Tunnel 승인이 나면, NTIS Open API의 허용 IP 문제([OPERATIONS.md](OPERATIONS.md) 6절)를 해결하는 대안으로 NTIS 호출 자체를 연구실 PC(고정 공인 IP로 등록 가능한 경우)로 보내는 방법을 검토할 수 있다. 구현되어 있지 않다.

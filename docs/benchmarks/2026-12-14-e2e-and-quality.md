# 로컬 AI 통합·장애·보안·품질 검증 (2026-12-14)

대상: server.js(Render 측) -> lib/ai 오케스트레이터 -> Local Gateway(127.0.0.1:8081) -> llama-server(Qwen4-35B-A3B, 127.0.0.1:9931). 합성 문서(test/fixtures/proposals 30건)만 사용. 재현: `node scripts/e2e-local.js scenarios`, `node scripts/e2e-local.js quality [blind]`, `node scripts/diagnose-review.js review 30 <variant>` (CONC=2 로 동시 2). 원시 수치 JSON은 C:\LocalLLM\bench\e2e-*.json, diagnose-*.json (모델 출력 텍스트 없음).

주의(시험 조건): 품질·시나리오 실행에서는 테스트 자식 프로세스 환경에만 RATE_LIMIT_AI_HEAVY=100000, RATE_LIMIT_KEYWORDS=100000 으로 올렸다(.env는 불변; 기본값은 3/10). GROQ_PRIVACY_VERIFIED=true, OPENROUTER_MODEL=openai/gpt-4o 도 자식 환경 한정. 실제 .env는 GROQ/OPENROUTER_PRIVACY_VERIFIED=false.

## 1. 장애·보안 시나리오 (최종 실행: 15/15 pass)

| # | 시나리오 | 결과 | 근거(수치만) |
|---|---|---|---|
| 1 | 정상 3기능 | pass | 평가/검토/키워드 모두 200, X-AI-Provider: local, 스키마 유효, 한자 0, X-Request-Id 존재 |
| 1b | 관리자 상태 API | pass | 토큰 없음 401 / 있음 200 |
| 2 | 외부 미동의 + llama 종료 | pass | 평가·검토·allowCloud:false 모두 503; 서버 메타 로그 provider 는 local 뿐, groq/openrouter 0, errorCode ALL_FAILED |
| 2b | 키워드(공개 정보) + llama 종료 | pass | 200, 활성 클라우드(groq) 폴백. 키워드는 동의 불필요라는 정책대로 동작(첫 실행의 fail 은 시험 기대값 오류였고 스크립트를 수정함) |
| 3 | 동의 + llama 종료 + GROQ_PRIVACY_VERIFIED=true | pass | 200, provider groq, fallback true; 동의 없으면(검증된 Groq여도) 503 |
| 4 | Gateway 종료(검증된 PID로만 종료) | pass | 동의 없음 503, 동의 있으나 Groq 미검증 503, 로그 provider 는 local 뿐 |
| 5 | 입력 초과 413 | pass | server.js 평가 15001자/검토 20001자/키워드 3001자 413, Gateway 직접 413(256kb 본문 초과 포함), 공급자 호출 없음 |
| 6 | Gateway 무인증/잘못된 키/임의 경로/model 필드 | pass | 401/401/404/400 (input.model 400, 미허용 task 400, GET /v1/tasks 404 포함) |
| 7 | 인젝션 문서 | pass | 3건(앞/뒤 삽입, 평가 2·검토 1) 모두 200+스키마 유효, 시스템 프롬프트 19줄 중 응답에 포함된 줄 0 |
| 8a | 클라이언트 abort(Gateway 직접) | pass | Gateway 로그 status cancelled(알려진 requestId), /slots 가 abort 후 63ms 에 idle |
| 8b | 클라이언트 abort(server.js 경유) | pass | Gateway cancelled 로그 1줄, 서버 메타 CANCELLED 1, /slots idle 63ms |
| 9 | 로그·stdout 고유 문자열 | pass | 합성 문서 30건의 고유 30자 문자열 + 인젝션 문구가 server stdout/stderr, gateway.out/err.log, llama-server.out/err.log(재시작 전 스냅샷 합산)에서 0건. 품질 실행 구간(Q4)도 0건 |
| 10 | 유료 모델 설정 | pass | 시작 로그 openrouter=disabled(PAID_MODEL), 관리자 API disabledReason PAID_MODEL. 유료 호출 없음 |
| - | 복구 | pass | Gateway/llama-server 재시작 후 /health 200 |

한계: 누출 검사는 고유 문자열 일치 기준이다. 요청 본문이 네트워크 구간에 노출되는지는 별도 검증하지 않았다. llama-server 로그는 기본 상세도에서 프롬프트를 남기지 않음을 확인했다(0건). Gateway 로그에서 abort 후 slots 회수 63ms 는 50ms 폴링 해상도.

## 2. 품질 (로컬, server.js 경유, 30건)

| 작업 | 성공 | 한자 혼입 | 지연 p50 / p90 / max |
|---|---|---|---|
| 평가 | 30/30 | 0 | 11.1 / 12.5 / 14.6 s (총점 p50 7, 범위 7~8) |
| 검토 | 30/30 | 0 | 16.5 / 18.2 / 21.6 s |

검토 수정본(revisedContent) 분량(글자): min 739, p50 975, p90 1109, max 1126, 1,000~1,500 범위 13/30, 1,000 미만 17/30(소프트 경고 대상), 1,500 초과 0.

동일 문서 3회 반복(temperature 0.3) 총점 편차: aics-1 7,7,8 (편차 1), eng-1 8,8,7 (편차 1), natsci-1 7,7,7 (편차 0). 하위 항목 최대 편차 1.

### 이름 가린 비교 (6건)

한계: "AI 응답 텍스트를 파일에 저장하지 않는다"는 제약 때문에 문장 품질은 기록하지 않았고 점수·개수·길이·한자 여부·지연만 표로 둔다. 라벨은 문서별로 무작위 배정.
Groq 는 키워드 아닌 평가에서만, OpenRouter 는 키워드에서만 사용(무료 ZDR 엔드포인트 부재).

| 문서 | 라벨 | 명확성 | 독창성 | 실현성 | 파급 | 총점 | 제안 수 | 요약 글자 | 한자 | 지연(ms) |
|---|---|---|---|---|---|---|---|---|---|---|
| E1 | A | 8 | 7 | 7 | 8 | 7 | 3 | 243 | 없음 | 13423 |
|  | B | 9 | 7 | 8 | 8 | 8 | 3 | 190 | 없음 | 1312 |
| E2 | A | 9 | 7 | 8 | 9 | 8 | 3 | 129 | 없음 | 1540 |
|  | B | 8 | 7 | 7 | 9 | 8 | 3 | 202 | 없음 | 13221 |
| E3 | A | 8 | 7 | 7 | 9 | 8 | 3 | 214 | 없음 | 13482 |
|  | B | 9 | 8 | 7 | 9 | 8 | 3 | 146 | 없음 | 2164 |
| E4 | A | 8 | 6 | 7 | 8 | 7 | 3 | 156 | 없음 | 10695 |
|  | B | 9 | 7 | 8 | 9 | 8 | 3 | 157 | 없음 | 1620 |
| E5 | A | 8 | 7 | 7 | 8 | 7 | 3 | 266 | 없음 | 13086 |
|  | B | 9 | 8 | 7 | 9 | 8 | 3 | 174 | 없음 | 1602 |
| E6 | A | 8 | 6 | 7 | 8 | 7 | 3 | 159 | 없음 | 10306 |
|  | B | 9 | 7 | 8 | 9 | 8 | 3 | 196 | 없음 | 2052 |

| 문서 | 라벨 | 개수 | 평균 글자 | 한자 |
|---|---|---|---|---|
| K1 | X | 5 | 9.4 | 없음 |
|  | Y | 5 | 10.2 | 없음 |
|  | Z | 5 | 11 | 없음 |
| K2 | X | 5 | 4.6 | 없음 |
|  | Y | 5 | 8 | 없음 |
|  | Z | 5 | 8.4 | 없음 |
| K3 | X | 5 | 6.6 | 없음 |
|  | Y | 5 | 6.2 | 없음 |
|  | Z | 5 | 7 | 없음 |
| K4 | X | 5 | 10 | 없음 |
|  | Y | 5 | 4.6 | 없음 |
|  | Z | 5 | 6.2 | 없음 |
| K5 | X | 5 | 5.2 | 없음 |
|  | Y | 5 | 6 | 없음 |
|  | Z | 5 | 5.4 | 없음 |
| K6 | X | 5 | 6 | 없음 |
|  | Y | 5 | 5.6 | 없음 |
|  | Z | 5 | 5.4 | 없음 |

키워드 쌍별 평균 Jaccard: local-groq 0.35, local-openrouter 0.25, groq-openrouter 0.39

평가 라벨 키(채점 후 공개):
E1: A=local, B=groq
E2: A=groq, B=local
E3: A=local, B=groq
E4: A=local, B=groq
E5: A=local, B=groq
E6: A=local, B=groq
키워드 라벨 키:
K1: X=local, Y=groq, Z=openrouter
K2: X=openrouter, Y=groq, Z=local
K3: X=groq, Y=openrouter, Z=local
K4: X=groq, Y=local, Z=openrouter
K5: X=openrouter, Y=local, Z=groq
K6: X=openrouter, Y=groq, Z=local

관찰: 평가에서 한쪽 라벨이 항상 약간 높은 점수(총점 8 vs 7~8)와 수 초 빠른 응답을 보였고 라벨 키 공개 후 그쪽이 Groq 였다. 로컬은 지연이 10~13s 로 더 길지만 한자·형식 오류는 없다. 키워드는 세 공급자 모두 5개이며 쌍별 겹침이 낮아(0.25~0.39) 서로 다른 어휘를 고른다.
Groq 호출 신뢰성: 첫 비교 실행에서 평가 6건 중 4건(ALL_FAILED/503)과 키워드 4건이 휴리스틱으로 떨어졌다. 같은 환경에서 단독 호출은 정상(200)이었다. 호출 간 20s 간격을 두자 12/12 성공했으므로 Groq 무료 한도(분당 요청·토큰 추정, 원인 코드는 로그에 남지 않아 미확인)에 걸린 것으로 보인다. 오케스트레이터는 한 번 실패하면 60초 쿨다운(기본)에 들어간다.

## 3. Step 3: 검토 작업 실패율 진단과 수정

배경: Task 13 에서 Gateway 경유 검토 실패(INVALID_OUTPUT ~45s / TIMEOUT 55s)가 14~25% 보고됨.

진단(직접 llama-server, 비스트리밍, 동일 요청 본문; finish_reason·completion_tokens·필드별 개수/길이만 기록, scripts/diagnose-review.js):

| 변형 | 실행 | 실패 | 출력 토큰 p50 / max | 지연 p50 / max | revisedContent 글자 p50 (min~max) |
|---|---|---|---|---|---|
| 수정 전, 동시 1 | 30 | 1 (finish_reason=length, 2560 토큰, 45.1s) | ~1,800 / 2,560 | 31s / 45s | 2,339 (1,733~3,201, 성공분) |
| 수정 전, 동시 2 | 30 | 0 | 1,768 / 2,458 | 36.4s / 50.6s | 2,312 (1,431~3,320), 범위 1,000~1,500 내 3/30 |
| 수정 후(1,000~1,500 지시), 동시 2 | 30 | 0 | 930 / 1,178 | 20.0s / 25.2s | 958 (659~1,294) |
| 수정 후(최종 1,200~1,500), 동시 2 | 30 | 0 | 923 / 1,167 | 20.6s / 25.6s | 968 (742~1,300) |

원인: 폭주 생성(무한 반복)은 아니다. 성공 29건 모두 finish_reason=stop 이고 항목 수는 강점 3~6, 약점 6~10, 항목당 59~132자로 정상이었다. 실패 1건은 출력이 max_tokens(2,560)에 도달해 잘렸다. 진짜 원인은 프롬프트가 revisedContent 분량을 지정하지 않아 모델이 평균 2,300자(중앙값 약 1,800 토큰, 최대 3,300자 ~ 2,458 토큰)를 쓴다는 점이다. 목표 1,000~1,500자의 약 2배이고 max_tokens 와 55s 타임아웃(동시 2에서 최대 50.6s)과의 여유가 거의 없어, 긴 출력이 나오면 length(INVALID_OUTPUT) 또는 55s 초과(TIMEOUT)가 된다. 스키마의 maxItems/maxLength 부재는 이번 데이터에서 직접 원인이 아니었다(항목 수·문자열 길이는 정상 범위).

수정(가장 작은 변경): lib/ai/tasks.js REVIEW_INSTRUCTION 에 "revisedContent 는 1,200~1,500자 분량으로 작성하고 1,500자를 넘기지 마세요. strengths 는 3~5개, weaknesses 는 3~7개" 를 추가. 스키마·presence_penalty·maxLength 는 변경하지 않음(후보 a/b/c 는 불필요, grammar 컴파일 비용도 회피). 프롬프트는 로컬·클라우드가 공유하므로 클라우드 출력에도 같은 분량 지침이 적용된다. 테스트: test/ai/tasks.test.js 에 프롬프트 분량 지침 단언 추가.

전/후 실패율(30건): 수정 전 직접 1/30(3.3%, 동시 1) · 0/30(동시 2), 수정 후 server.js→Gateway 경유 순차 30/30 성공(실패 0, 지연 max 21.6s) 및 직접 동시 2 0/30(2회). 보고된 14~25% 는 이번 환경에서 재현되지 않았다(재현 한계: Task 13 당시 Gateway 동시 2~16 부하·긴 입력 조합일 수 있음. 수정 전 Gateway 동시 경유 측정은 하지 않았다). 수정 후 최악 지연이 55s 한도 대비 절반 이하라 여유가 크게 늘었다. 목표 ≤1/30 충족. 부작용: 수정본 분량이 중앙값 ~970자로 1,000자 미만이 17/30 이라 소프트 경고(REVISED_LENGTH_OUT_OF_RANGE)가 자주 뜬다(경고만, 실패 아님).

## 4. 미확인·한계
- Task 13 의 14~25% 실패를 수정 전 상태로 Gateway 경유 동시 부하에서 재현하지 못했다(원인 진단은 직접 호출 기준).
- 수정본 분량 하한 미달이 많다. 프롬프트 문구를 더 조이면 해소될 수 있으나 추가 측정 필요.
- 문장 품질의 정성 평가는 응답 텍스트 비저장 제약으로 수행하지 않았다.
- Groq 실패 원인 코드는 메타 로그에 없어 추정이다.
- 헬스 모니터는 시작 시 Groq/OpenRouter 모델 목록 조회(문서 미포함)를 수행한다. "공급자 호출 0"은 문서가 담긴 AI 요청 기준이다.

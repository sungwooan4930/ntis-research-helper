# 신청서 검토: 고칠 문단만 교체 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 20,000자 신청서의 수정본에 원문 전체가 남고, 고친 문단마다 이유를 보고 적용·되돌리기를 할 수 있게 한다.

**Architecture:** 브라우저가 원문을 문단→구간으로 나눠 `POST /api/review`를 구간마다 차례로 부르고, 마지막에 `POST /api/review/summary`로 종합 의견을 받는다. 서버는 상태 없이 검증·프롬프트 구성·후처리만 한다. 수정본은 브라우저가 "원문 문단 + 적용된 제안"으로 조립한다.

**Tech Stack:** Node/Express, 바닐라 JS/CSS, Ajv, `node --test`. 새 패키지 없음.

**Spec:** `docs/superpowers/specs/2026-12-22-review-paragraph-edits-design.md`

## Global Constraints

- 유료 API·DB·Redis·LangChain·벡터DB 금지, `ALLOW_PAID_MODELS=false`, 새 npm 패키지 금지.
- 제안서 본문, AI 응답, 구간 요지·지적, 키, 인증 헤더는 로그·파일에 남기지 않는다. 벤치마크도 수치만 남긴다.
- `allowCloud===true`와 `*_PRIVACY_VERIFIED=true`가 모두 있을 때만 외부 AI로 보낸다. 두 경로 모두 적용한다. 자동 동의 금지.
- `CLOUD_CONSENT_LABEL`과 화면 체크박스 문구는 바꾸지 않는다.
- 로컬 서비스는 127.0.0.1:9931, 127.0.0.1:8081만. 내가 띄운 프로세스는 확인한 PID로만 종료한다. `taskkill /IM`, `Stop-Process -Name` 금지. 한국어 보정 LoRA만 사용.
- 키, `.env`, `config/local.json`, 모델 파일, 실제 계획서, 루트의 NTIS PDF는 커밋하지 않는다. `git add`는 파일 이름으로만 한다.
- `main`·태그 push 금지(먼저 묻는다).
- 글자 수는 모두 코드포인트. 구간 ≤5,000자, 문단 1~600자, `parts` ≤10, 제안 ≤5개.
- 커밋 메시지 끝: `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`

**설계에서 정하지 않아 여기서 정한 것**
- 모델에 보내는 글에는 `[문단 12]` 같은 표시가 붙으므로 `TASKS.review.maxInputChars`는 6,500, `review_summary`는 7,000이다. 사용자에게 보이는 한도(본문 합계 5,000 / 6,000)는 `lib/review.js`가 먼저 검사한다.
- DOCX 표는 칸마다 빈 줄이 생긴다. 문단이 500개를 넘으면 이웃한 짧은 문단을 300자까지 합친다. 구간당 문단은 최대 100개다. 이러면 20,000자에서 항상 10구간 이하가 된다.
- 목록이 정한 개수보다 길면(강점 3개 등) 앞에서부터 잘라 쓴다. 개수만 어긋난 응답을 통째로 버리지 않기 위해서다.
- 숫자 비교는 `수 + 조/억/만/천/%`를 한 단위로, 등장 횟수까지 센다. `5억`→`5만`, `3명·3년`→`3년`을 잡는다.

## Review Focus

1. 모델이 `revised` 앞에 `[문단 12]`를 그대로 붙여 돌려줌 → 표시를 떼고 쓴다. (Task 2)
2. DOCX 표처럼 짧은 문단이 수천 개 → 10구간 이하로 묶이고 원문은 그대로 보존된다. (Task 1)
3. 한도 대기가 풀린 직후 다른 사용자의 시험 요청이 진행 중 → 503이 아니라 짧은 `Retry-After`의 429. (Task 3)
4. 검토 도중 입력창을 고치거나 새 검토를 시작 → 결과는 요청 당시 원문 기준이고, 이전 실행이 새 결과를 덮지 않는다. (Task 5, 6)
5. 종합 요청만 실패하거나 도중에 취소 → 끝난 문단 제안과 적용 상태가 남는다. (Task 5)

---

### Task 1: 문단 나누기·조립·검사 (`public/segments.js`)

**Files:** Create `public/segments.js`, `test/segments.test.js`

**Interfaces — Produces** (UMD: Node는 `module.exports`, 브라우저는 `window.Segments`):
- `LIMITS = { total: 20000, paragraph: 600, section: 5000, perSection: 100, parts: 10 }`
- `count(s) → number`
- `split(text) → { paragraphs: [{id, text}], seps: string[] }` — `seps.length === paragraphs.length + 1`, `seps[0]`은 맨 앞 공백
- `join(doc, revisedById = {}) → string` — `revisedById[id]`가 있으면 그 문단을 바꿔 넣는다
- `pack(paragraphs) → [{ part, parts, paragraphs }]`
- `checkEdit(original, revised, fullText) → { apply: boolean, warnings: [{type:'lost'|'invented'|'short', values?: string[]}], blanks: number }`
- `countBlanks(text, fullText) → number`
- `summarySections(sections, max = 6000) → sections` — 합계가 넘으면 같은 비율로 줄인다

- [ ] **Step 1: 실패하는 테스트.** 이름과 단언:
  - `split/join은 원문을 그대로 복원한다`: 합성 문서 30건 + `['', '  \n', 'a\r\n\r\nb', 'a\n\n\n\nb\n', '가'.repeat(20000), '😀'.repeat(700), '문장이다. '.repeat(500), '줄\n'.repeat(3000), ' \n앞뒤 공백\n ']` 각각 `join(split(t)) === t`, 모든 문단 `1 ≤ count ≤ 600`이고 `trim() !== ''`, 번호는 1..N
  - `긴 덩어리는 줄 끝, 문장 끝 순으로 자른다`: 한 줄 문장 반복 입력에서 강제 자르기 없이 모든 문단이 `다.`로 끝남
  - `강제 자르기도 이모지를 깨지 않는다`: 모든 문단에 짝 없는 서로게이트 없음
  - `pack`: 20,000자 보통 문서 → 4~5구간, 각 합계 ≤5,000, 순서·번호 보존, `part`는 1부터
  - `짧은 문단 수천 개도 10구간 이하` (Review Focus 2): `'칸\n\n'.repeat(6000)`을 20,000자로 자른 입력 → `pack().length ≤ 10`, 구간당 문단 ≤100, 복원 일치
  - `제안을 넣어도 나머지는 그대로다`: 문단 2만 바꾸면 결과가 `원문.replace(문단2, 제안)`과 같음
  - `checkEdit`: `5억`→없음 = lost·apply false / `5억`→`5만` = lost+invented / `3명, 3년`→`3년` = lost / `1,000`→`1000` = 정상 / 전각 `５억`→`5억` = 정상 / 문서 다른 곳의 숫자 = 정상 / `90%` 신규 = invented / 59% 길이 = short, 60% = 정상 / `[목표 수치 입력]` 신규 = blanks 1·apply true / 원문에 있던 `[별첨]` = blanks 0
  - `summarySections`: 합계 12,000 → ≤6,000이고 구간·항목 수 유지, 넘지 않으면 그대로
- [ ] **Step 2:** `node --test test/segments.test.js` → 모듈 없음으로 FAIL
- [ ] **Step 3: 구현.** 빈 줄 정규식 `/(?:[^\S\r\n]*(?:\r\n|\r|\n)){2,}[^\S\r\n]*/`로 나누고, 문단 앞뒤 공백은 `seps`로 옮긴다. 600자 초과는 600자 창 안의 마지막 줄바꿈 → 마지막 `[.!?。]` 뒤 공백 → 코드포인트 600에서 자른다.
- [ ] **Step 4:** 같은 명령 → PASS
- [ ] **Step 5:** Commit `feat(review): lossless paragraph split, packing and edit checks`

### Task 2: 작업·스키마·요청 검증 (`lib/ai`, `lib/review.js`, Gateway)

**Files:** Modify `lib/ai/tasks.js`, `lib/ai/schemas/review.json`, `lib/ai/validator.js`, `lib/ai/registry.js:13`, `local-gateway/server.js:39`, `local-gateway/.env.example`; Create `lib/ai/schemas/review_summary.json`, `lib/review.js`, `test/review.test.js`; Test `test/ai/{tasks,validator,registry,routing}.test.js`, `test/gateway/*.test.js`

**Interfaces — Consumes:** `Segments.split/pack/count` (Task 1). **Produces** (`lib/review.js`):
- `parseReviewBody(body) → { paragraphs, part, parts, text }`, `parseSummaryBody(body) → { sections, text }` — 어긋나면 `ReviewInputError`(`.status` 400|413, `.message` 사용자 문구)
- `cleanEdits(result, paragraphs) → result`
- `sampleReviewText(rawText) → string` — 스크립트용, 첫 구간을 요청 형식으로 만든다
- 작업 `review`(6,500자/2,560토큰/55s·30s), `review_summary`(7,000자/1,024토큰/30s·25s), `PROMPT_VERSION='2'`

- [ ] **Step 1: 실패하는 테스트.**
  - 한도와 `PROMPT_VERSION==='2'`. review 시스템 프롬프트에 `GUARD_TAIL` 3줄, `최대 5개`, `빈 배열`, `요약하거나 줄이지`, `[목표 수치 입력]`, `다른 구간` 포함, `1,500자` 없음. summary에는 `확인되지 않는다`, `새로 만들지` 포함
  - validator: 제안 7개·강점 4개 → 5개·2개로 잘려 통과 / `edits: []` 통과 / `id: "3"`이면 `INVALID_OUTPUT` / `gist` 없음 → `INVALID_OUTPUT` / summary 빈 배열 통과 / 경고 `REVISED_LENGTH_OUT_OF_RANGE`는 어디에도 없음
  - `parseReviewBody`: 정상 → `text`가 `[전체 4구간 중 2구간]`으로 시작하고 `[문단 12] …` 포함. `{content}` → 400 `페이지를 새로고침한 뒤 다시 시도해 주세요.` / 빈 배열·중복 id·0·`"1"`·601자·공백뿐인 문단·`part>parts`·`parts 11`·문단 101개 → 400 / 합계 5,001자 → 413
  - `parseSummaryBody`: 11구간·문자열 아닌 항목 → 400, 합계 6,001자 → 413
  - `cleanEdits`: 모르는 번호, 중복, 공백만 다른 제안을 버림. `[문단 12] 본문` → `본문` (Review Focus 1). 원본 객체를 바꾸지 않음
  - 최악 입력(문단 100개, 합계 5,000자, 큰 번호)의 `text`가 6,500자 이하. summary도 7,000자 이하
  - `selectProviders`: `review_summary`가 `local_only`면 로컬만, `cloud_allowed`면 검증된 클라우드만
  - Gateway 한도 `{evaluation:15000, review:6500, review_summary:7000, keywords:3000}`, 환경변수 `MAX_REVIEW_SUMMARY_INPUT_CHARS`
- [ ] **Step 2:** `node --test test/review.test.js test/ai test/gateway` → FAIL
- [ ] **Step 3: 구현.** 배열 자르기는 `validator.js`에서 Ajv 전에 한다(`review`: strengths 2, weaknesses 3, edits 5 / `review_summary`: 5, 7). 스키마에도 같은 `maxItems`를 둬 llama 문법이 개수를 지키게 한다.
- [ ] **Step 4:** 같은 명령 → PASS
- [ ] **Step 5:** Commit `feat(review): paragraph-edit and summary tasks with request validation`

### Task 3: 한도 대기 정보와 차단기 (`circuit-breaker.js`, `orchestrator.js`)

**Files:** Modify `lib/ai/circuit-breaker.js`, `lib/ai/orchestrator.js`; Test `test/ai/circuit-breaker.test.js`, `test/ai/orchestrator.test.js`

**Interfaces — Produces:**
- `breaker.rateLimitWaitMs(id) → number|null` — 한도 때문에 열렸으면 남은 ms, 풀렸지만 시험 요청이 진행 중이면 5000, 그 외 null
- `breaker.releaseProbe(id)` — 결과를 세지 않고 시험 자리만 돌려준다
- `ALL_FAILED` 오류의 `err.retryAfterMs`(가장 이른 대기)

- [ ] **Step 1: 실패하는 테스트.**
  - 차단기: `cooldown(id, 20000)` → 20000, 5초 뒤 15000 / 실패 3회로 열림 → null / 풀린 뒤 시험 중 → 5000 (Review Focus 3) / 성공 뒤 null / `releaseProbe` 뒤 `canRequest` 다시 true
  - 오케스트레이터: 로컬 UNAVAILABLE + groq 429(20초) → `ALL_FAILED`, `retryAfterMs===20000` / 이미 대기 중이라 호출하지 않은 경우도 같음 / 모두 UNAVAILABLE → `retryAfterMs` 없음 / 후보에 없는(동의 안 한) groq의 대기는 무시하고 `cloudConsentAvailable` 유지
  - `review`·`review_summary`의 `INVALID_OUTPUT` 3회 → 차단기 CLOSED, `evaluation` 3회 → OPEN / `review` TIMEOUT 3회 → OPEN
  - HALF_OPEN에서 취소하면 다음 요청이 바로 가능
- [ ] **Step 2:** `node --test test/ai` → FAIL
- [ ] **Step 3:** 구현. `state()`의 기존 필드 모양은 유지한다.
- [ ] **Step 4:** PASS
- [ ] **Step 5:** Commit `feat(ai): report rate-limit wait and keep review format errors out of the breaker`

### Task 4: 서버 경로와 업로드 (`server.js`)

**Files:** Modify `server.js`, `.env.example`, `render.yaml`; Create `test/server-upload.test.js`; Test `test/server-ai.test.js`, `test/ai/log.test.js`

**Interfaces — Consumes:** Task 2의 `parseReviewBody/parseSummaryBody/cleanEdits`, Task 3의 `err.retryAfterMs`. **Produces:** `POST /api/review`, `POST /api/review/summary`, `/api/upload` 응답 `{ text, fileName, length, truncated, totalLength }`

- [ ] **Step 1: 실패하는 테스트.**
  - review: 정상 응답이 `{gist,strengths,weaknesses,edits}`이고 모르는 번호는 빠짐, 오케스트레이터가 받은 `task==='review'`와 `text` / 옛 `{content}` → 400, 호출 0회 / summary 정상, `task==='review_summary'`
  - 동의 없는 두 경로는 실제 오케스트레이터 + 가짜 groq에서 groq 호출 0회, 503 `LOCAL_OFF_CLOUD_CONSENT`. 동의 문구 테스트는 세 경로로 넓힌다
  - `ALL_FAILED`+`retryAfterMs 19200` → 429, `Retry-After: 20`, `code:"AI_RATE_LIMITED"`. 동의 안내가 있으면 그것이 우선
  - 제한 분리: evaluate 3회 뒤 4번째 429, 그 뒤에도 review 200. review+summary 합쳐 10회 성공, 11번째 429 + `Retry-After`
  - 로그: review·summary 실행 뒤 로그에 본문·요지 표식 문자열 없음
  - 업로드: 25,000자 TXT → `length 20000, truncated true, totalLength 25000`, `이하 생략` 없음 / 짧은 파일 → `truncated false` / 이모지 경계 / 두 쪽 PDF에 `-- 1 of 2 --` 없음
- [ ] **Step 2:** `node --test test/server-ai.test.js test/server-upload.test.js test/ai/log.test.js` → FAIL
- [ ] **Step 3:** 구현. `RATE_LIMIT_REVIEW` 기본 10, `parser.getText({ pageJoiner: '' })`.
- [ ] **Step 4:** PASS. 이어서 `npm test`
- [ ] **Step 5:** Commit `feat(review): section and summary routes, separate limit, 20k upload`

### Task 5: 구간 진행기 (`public/review-run.js`)

**Files:** Create `public/review-run.js`, `test/review-run.test.js`

**Interfaces — Consumes:** `Segments`. **Produces** (UMD, `window.ReviewRun`):
- `create(text) → run` — `{ text, doc, sections:[{part, parts, paragraphs, status:'pending'|'done'|'failed', result, error}], edits:[{id, reason, original, revised, check, applied}], summary, summaryStatus:'none'|'done'|'failed'|'stale', summaryParts, stop }`
- `advance(run, { post, sleep, isCancelled, onChange, only }) → Promise<run>` — `pending`(또는 `only`로 고른 구간)을 차례로 처리하고, 멈춤 없이 끝났으면 종합까지 한다. `run.stop`은 `null|'consent'|'failures'|'rate'|'cancelled'`
- `summarize(run, deps)`, `revisedText(run)`, `toggle(run, id)`, `localSummary(run)`(중복 없는 구간별 강점·지적)
- `post(path, body) → Promise<{ok, status, data, retryAfterSec}>`

- [ ] **Step 1: 실패하는 테스트** (가짜 `post`·`sleep`):
  - 3구간 정상 → 요청 순서 part 1,2,3,summary, 원문은 summary에 없음, 경고 제안만 `applied:false`
  - 429 + 20초 → `sleep(20)` 후 같은 구간. 헤더 없으면 20초. 3회 재시도 뒤 실패. 91초 → 기다리지 않고 `stop:'rate'`
  - 502·504 한 번 재시도, 503·400은 재시도 안 함
  - 1구간 실패 → 나머지 진행 후 종합 전송(`summaryParts` = 끝난 구간 수) / 2연속 실패 → `stop:'failures'`, 종합 없음
  - 도중 consent → `stop:'consent'`, 다시 `advance`하면 끝난 구간은 보내지 않음
  - 취소·종합 실패 → 끝난 제안과 `applied`가 남음 (Review Focus 5)
  - 종합 뒤 실패 구간만 다시 성공 → `summaryStatus:'stale'`, 종합 자동 재요청 없음
  - `create` 뒤 원래 문자열 변수를 바꿔도 `revisedText`는 처음 글 기준 (Review Focus 4)
  - `revisedText`: 적용 0개 → 원문과 같음
- [ ] **Step 2:** `node --test test/review-run.test.js` → FAIL
- [ ] **Step 3:** 구현
- [ ] **Step 4:** PASS
- [ ] **Step 5:** Commit `feat(review): sequential section runner with resume and rate-limit waits`

### Task 6: 화면

**Files:** Create `public/review.js`; Modify `public/app.js`(기존 `renderReview`·`submitReview`·`formatReviewText`를 옮기고 삭제, 업로드 안내), `public/index.html`, `public/style.css`, `scripts/ui-dev-server.js`, `scripts/ui-shots.js`

**Interfaces — Consumes:** `Segments`, `ReviewRun`, `app.js`의 `$`, `escapeHtml`, `requestJSON`, `stateHtml`, `aiErrorHtml`, `copyText`, `downloadText`, `sendToEvaluate`, `diffWords`. `requestJSON`은 `retryAfterSec`도 돌려준다.

- [ ] **Step 1:** `ui-dev-server.js`의 가짜 AI를 새 형식으로 바꾼다. 시나리오: `#구간오류`(그 구간만 502), `#한도`(그 구간 첫 요청만 `Retry-After` 5초 429), `#누락`(숫자가 빠진 제안), 기존 `#오류`·`#지연` 유지.
- [ ] **Step 2:** 설계 7절 화면을 만든다. 문구는 설계의 글자 그대로 쓴다. 새 검토를 시작하면 이전 실행을 취소하고, 오래된 `onChange`는 무시한다(Review Focus 4). 모든 모델 출력은 `escapeHtml`. 스크립트 순서: `ann, diff, segments, review-run, app, review`. 캐시 버전 문자열은 `20261222a`.
- [ ] **Step 3:** `node scripts/ui-dev-server.js --port 4310`으로 확인: 정상, 되돌리기·적용, 누락 경고, 구간 실패 후 재시도, 429 대기, 취소 후 이어서, 동의 안내, 수정본 전체 보기, 15,000자 초과 시 평가 버튼 비활성, 잘린 업로드 안내, 375px 폭, 키보드 조작, 콘솔 오류 없음.
- [ ] **Step 4:** `npm test` → PASS
- [ ] **Step 5:** Commit `feat(ui): per-paragraph review cards with apply and undo`

### Task 7: 스크립트와 문서

**Files:** Modify `scripts/{e2e-local,diagnose-review,benchmark-local}.js`, `deploy/lib/optimize.js`, `public/guide-ai-review.html`, `public/about.html`, `README.md`, `DEPLOYMENT.md`, `SECURITY.md`

- [ ] **Step 1:** 검토 본문을 직접 보내는 곳을 모두 `sampleReviewText(fixture)`(Gateway·llama) 또는 `{paragraphs, part:1, parts:1}`(server.js)로 바꾼다. `revisedChars` 지표는 제안 수로 바꾼다. 한도 초과 시험은 5,001자 구간 → 413으로 바꾼다.
- [ ] **Step 2:** 문서의 한도·제한·동작 설명을 맞춘다. 안내 페이지는 신청서 검토 설명만 고친다.
- [ ] **Step 3:** `grep -rn "revisedContent" --include=*.js --include=*.html . --exclude-dir=node_modules`에 결과 없음, `npm test` PASS
- [ ] **Step 4:** Commit `chore(review): align scripts and docs with paragraph edits`

### Task 8: 전후 비교

**Files:** Create `scripts/compare-review.js`, `docs/benchmarks/2026-12-22-review-paragraph-edits.md`

- [ ] **Step 1:** 5,000·10,000·20,000자 합성 신청서를 코드로 만든다(고정 시드, 문장마다 구별되는 수치). 새 브랜치는 `ReviewRun`을 실제 서버에 붙여 실행하고, `main` 쪽은 `git show main:`으로 꺼낸 옛 작업 정의를 스크래치 폴더에서 실행한다. 출력은 메모리에서만 다루고 수치만 쓴다.
- [ ] **Step 2:** 로컬 모델을 켜고 GPU·포트를 확인한 뒤 실행한다. 목표: 문장 보존 100%, 숫자 보존 100%, 구간 스키마 통과 ≥95%(20구간 이상). 못 미치면 제안 5→3개, 그다음 구간 5,000→4,000자.
- [ ] **Step 3:** Groq는 `.env`에 키와 `GROQ_PRIVACY_VERIFIED=true`가 있을 때만 합성 20,000자 1건을 보낸다. 키 값은 출력하지 않는다.
- [ ] **Step 4:** 화면의 예상 시간 문구를 실측에 맞추고, 결과 문서를 쓰고, 띄운 서버를 PID로 종료한다.
- [ ] **Step 5:** `npm test` PASS, Commit `docs(bench): before/after comparison for long-document review`
- [ ] **Step 6:** 새 에이전트 하나에게 브랜치 전체 검토를 맡기고, 확인된 문제를 고친 뒤 다시 `npm test`.

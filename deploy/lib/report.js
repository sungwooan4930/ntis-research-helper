'use strict';
// Migration report: Markdown for the lab Claude + a redacted bundle. Nothing here guesses: a missing file or field is
// printed as "미실행" (never ran / absent), an explicit null or a notMeasured entry as "미측정". Only whitelisted fields
// of the inputs are ever printed, so document text, prompts and response bodies cannot reach the output.
const fs = require('node:fs');
const path = require('node:path');
const { redactReport } = require('./redact');
const { KOREAN_LORA_SHA256, sha256File } = require('./lora-policy');

const NOT_RUN = '미실행';
const NOT_MEASURED = '미측정';
const KOREAN_SEC = '한국어 LoRA 준비'; // START-HERE heading (written in Task 11)

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const arr = (v) => (Array.isArray(v) ? v : []);

// undefined/absent -> 미실행, null -> 미측정, else formatted. nm=true: the field is listed in notMeasured.
function val(v, fmt, nm) {
  if (nm) return NOT_MEASURED;
  if (v === undefined) return NOT_RUN;
  if (v === null) return NOT_MEASURED;
  if (typeof v === 'number' && !Number.isFinite(v)) return NOT_MEASURED;
  return fmt ? fmt(v) : String(v);
}
const num = (v, unit = '', d = 0) => val(v, (x) => (isNum(x) ? `${Number(x.toFixed(d))}${unit}` : NOT_MEASURED));
const pct = (v) => val(v, (x) => (isNum(x) ? `${Math.round(x * 1000) / 10}%` : NOT_MEASURED));
// Free text from an input: single line, no table breaks, bounded.
const txt = (s, max = 160) => {
  if (s === undefined) return NOT_RUN;
  if (s === null) return NOT_MEASURED;
  const t = String(s).replace(/[\r\n|]+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max)}...` : t;
};
const sha12 = (h) => (typeof h === 'string' && h ? h.slice(0, 12) : null);
const table = (head, rows) => [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');

// ---- Korean LoRA ----
// entries: [{ name, sha256|null }] -> status for the report and for setup.ps1 (via the CLI).
function loraStatus(entries) {
  const configured = arr(entries).map((e) => ({
    name: e && e.name,
    sha256Prefix: sha12(e && e.sha256),
    fileMissing: !(e && e.sha256),
    koreanMatch: !!(e && e.sha256 && String(e.sha256).toLowerCase() === KOREAN_LORA_SHA256),
  }));
  return { count: configured.length, configured, koreanConfigured: configured.some((c) => c.koreanMatch) };
}

const LORA_WARNING = `서비스 LoRA가 없거나 한국어 LoRA가 아니면 Qwen4가 한국어 응답에 한자를 섞을 수 있습니다(연구실에서 LoRA 없이 실행했을 때 한자 혼입이 관측되었습니다). 연구실 PC의 한국어 LoRA 파일을 USB로 이 PC의 폴더에 복사하세요. 정확한 순서는 START-HERE.md의 "${KOREAN_SEC}" 절에 있습니다. 그 뒤 ".\\setup.cmd -From 02"를 실행하고 해당 LoRA를 선택하세요(진단 00이 자동으로 다시 실행되어 새 파일을 찾으며, 03 최적화도 다시 실행됩니다). LoRA가 없으면 07-test의 품질 점검(한자 0건 기준)은 실패할 가능성이 높습니다.`;

const SETUP_TEXT = {
  'lora-missing': `[주의] 한국어 LoRA가 설정되지 않았습니다. ${LORA_WARNING}`,
  'next-steps': [
    '다음 단계 (안내만 하며 자동 실행하지 않습니다):',
    '  1. 연구실로 가져가기: 위에 표시된 bundle.zip 파일을 연구실 Claude에게 전달하세요 (키와 전체 경로는 들어 있지 않습니다).',
    '  2. 자동 시작: 부팅 때 서비스가 뜨게 하려면 deploy\\windows\\09-autostart.ps1을 실행하세요.',
    '  3. 외부 접속(터널): 연구실에서 승인이 난 뒤에만 deploy\\windows\\enable-tunnel.ps1을 실행하세요.',
  ].join('\n'),
};

function loraSection(R, serviceLoras) {
  const L = ['## 한국어 LoRA 상태', ''];
  if (serviceLoras === null || serviceLoras === undefined) {
    L.push(`- 서비스 LoRA 설정을 확인하지 못했습니다 (${NOT_RUN}: 설정 파일을 읽지 못함).`);
    return L.join('\n');
  }
  const st = loraStatus(serviceLoras);
  if (st.count === 0) {
    L.push('- 서비스 LoRA: 미설정 (설정에 serviceLoras 없음).');
  } else {
    for (const c of st.configured) {
      const h = c.fileMissing ? '파일 없음 또는 읽기 실패 (해시 없음)' : `해시 ${c.sha256Prefix}... ${c.koreanMatch ? '— 한국어 LoRA와 일치' : '— 한국어 LoRA와 불일치 (허용 목록 아님)'}`;
      L.push(`- 서비스 LoRA ${txt(c.name)}: ${h}`);
    }
  }
  const found = arr(R.diagnostics && R.diagnostics.loras).filter((l) => l && typeof l.sha256 === 'string' && l.sha256.toLowerCase() === KOREAN_LORA_SHA256);
  if (!st.koreanConfigured) {
    L.push('', `> 경고: ${LORA_WARNING}`);
    if (found.length) L.push(`> 이 PC에서 한국어 LoRA 파일(${txt(found[0].name)})은 발견되었습니다. 02-configure에서 서비스 LoRA로 지정하세요.`);
  } else {
    L.push('- 한국어 LoRA가 서비스에 설정되어 있고 해시가 일치합니다.');
  }
  return L.join('\n');
}

// ---- sections ----
function firstFinite(...vals) {
  for (const v of vals) if (isNum(v)) return v;
  return null;
}

function hardwareSection(R) {
  const d = R.diagnostics;
  const L = ['## 하드웨어·버전', ''];
  if (!isObj(d)) {
    L.push(`- 진단(diagnostics.json): ${NOT_RUN}`);
  } else {
    const os = d.os || {};
    const gpu = d.gpu || {};
    const cpu = arr(d.cpu)[0];
    L.push(`- OS: ${txt(os.caption)} ${txt(os.version)} (빌드 ${txt(os.build)})`);
    L.push(`- CPU: ${cpu ? `${txt(cpu.name)} (${num(cpu.cores)}코어/${num(cpu.logicalProcessors)}스레드)` : NOT_RUN}`);
    L.push(`- RAM: ${d.ram ? `${num(d.ram.totalGB, 'GB', 1)} (진단 시점 여유 ${num(d.ram.freeGB, 'GB', 1)})` : NOT_RUN}`);
    L.push(`- GPU: ${txt(gpu.name)}, VRAM ${num(gpu.vramTotalMiB, ' MiB')} (진단 시점 여유 ${num(gpu.vramFreeMiB, ' MiB')}), 드라이버 ${txt(gpu.driverVersion)}, CUDA ${txt(gpu.driverCudaVersion)}`);
    const pf = arr(d.pageFile);
    L.push(`- 페이지파일: ${pf.length ? pf.map((p) => `${txt(p.path)} 할당 ${num(p.allocatedMB, ' MB')}`).join('; ') : NOT_RUN}`);
    const tools = d.tools || {};
    L.push(`- 도구: node ${txt(tools.node && tools.node.version)}, git ${txt(tools.git && tools.git.version)}`);
    for (const s of arr(d.llamaServers)) L.push(`- llama-server: ${txt(s.path)} — ${txt(s.version)}`);
  }
  const build = firstFinite(R.recommended && R.recommended.llamaBuild, R.benchmark && R.benchmark.llamaBuild, R.tests && R.tests.llamaBuild, R.optimizeState && R.optimizeState.llamaBuild);
  L.push(`- 측정에 사용한 llama.cpp 빌드: ${build === null ? NOT_RUN : build}`);
  return L.join('\n');
}

function modelSection(R) {
  const d = R.diagnostics;
  const L = ['## 모델·크기', ''];
  const used = (R.recommended && R.recommended.modelFile) || (R.benchmark && R.benchmark.modelFile) || (R.tests && R.tests.modelFile);
  L.push(`- 측정에 사용한 모델 파일: ${used ? txt(used) : NOT_RUN}`);
  if (!isObj(d)) {
    L.push(`- 이 PC의 모델 목록: ${NOT_RUN}`);
  } else {
    for (const m of arr(d.models)) L.push(`- 모델 ${txt(m.name)}: ${num(m.sizeGB, ' GB', 2)} (${txt(m.path)})`);
    for (const l of arr(d.loras)) L.push(`- LoRA ${txt(l.name)}: ${num(l.sizeGB, ' GB', 3)}, 해시 ${sha12(l.sha256) ? `${sha12(l.sha256)}...` : NOT_MEASURED}${l.sha256 && String(l.sha256).toLowerCase() === KOREAN_LORA_SHA256 ? ' (한국어 LoRA와 일치)' : ''}`);
  }
  return L.join('\n');
}

function candLabel(c) {
  if (!isObj(c)) return NOT_RUN;
  return `${txt(c.id)} (ctx ${num(c.ctx)}, KV ${txt(c.kv)}, ub ${num(c.ub)}, n-cpu-moe ${c.nCpuMoe === null ? '자동' : num(c.nCpuMoe)}, 병렬 ${c.parallel === null ? '자동' : num(c.parallel)})`;
}

function recommendSection(R) {
  const r = R.recommended;
  const o = R.optimizeState;
  const L = ['## 추천 설정과 tier', ''];
  if (!isObj(r)) {
    L.push(`- 최적화 추천(recommended-config.json): ${NOT_RUN}`);
    if (!isObj(o)) return L.join('\n');
  } else {
    const nm = new Set(arr(r.notMeasured));
    if (r.tier === 'NONE') {
      L.push('> **서비스 가능한 설정 없음** — 제외 규칙을 통과한 후보가 하나도 없습니다. 더 작은 모델로 ".\\setup.cmd -From 03"(또는 03-optimize -ModelPath)을 다시 시도해야 합니다.', '');
    } else if (r.tier === '8K') {
      L.push('> 16K 미달: 요청당 컨텍스트가 8K 수준입니다. Gateway가 유효 입력 한도를 낮춥니다.', '');
    }
    L.push(`- tier: **${txt(r.tier)}**${r.tier === '8K' ? ' (16K 미달)' : ''}`);
    L.push(`- 추천 후보: ${r.candidate ? candLabel(r.candidate) : '없음'}`);
    L.push(`- 요청당 컨텍스트(Gateway /health nCtx): ${num(r.perRequestCtx)}`);
    L.push(`- 미달 목표: ${r.unmetTargets === undefined ? NOT_RUN : arr(r.unmetTargets).length ? arr(r.unmetTargets).map((x) => txt(x, 60)).join(', ') : '없음'}`);
    const g = r.gpuAtStart;
    if (isObj(g)) {
      const low = isNum(g.freeVramMib) && isNum(g.minFreeVramMib) && g.freeVramMib < g.minFreeVramMib;
      L.push(`- 최적화 시작 시 GPU 여유 메모리: ${num(g.freeVramMib, ' MiB')} (양보 기준 minFreeVramMib ${num(g.minFreeVramMib, ' MiB')}${low ? ', 기준 미달' : ''})`);
    }
    if (isNum(r.loadMs)) L.push(`- 추천 후보 모델 적재 시간: ${num(r.loadMs / 1000, '초')} (05-start 대기 시간 계산에 사용)`);
    if (r.truncated === true) L.push('- 부분 결과: 시간 상한으로 일부 후보만 측정됨 (추천은 잠정).');
    for (const k of nm) L.push(`- ${txt(k, 60)}: ${NOT_MEASURED}`);
  }
  if (isObj(o)) {
    L.push('', `### 후보별 측정 (${o.quick === true ? '빠른 실행 — 참고용' : '전체 실행'})`, '');
    const rows = arr(o.results).map((x) => {
      const cl = x.classification || {};
      const reasons = x.aborted ? ['aborted'] : arr(cl.reasons);
      const state = x.aborted ? '중단됨' : x.loadFailed ? '로드 실패' : cl.excluded ? '제외' : cl.excluded === false ? '통과' : NOT_RUN;
      return [txt(x.candidate && x.candidate.id), num(x.perRequestCtx), num(x.evalMs, ' ms'), num(x.reviewMs, ' ms'), state, reasons.length ? reasons.map((s) => txt(s, 60)).join(', ') : '-'];
    });
    L.push(rows.length ? table(['후보', '요청당 ctx', '평가', '검토', '판정', '제외 사유'], rows) : `- 후보 결과: ${NOT_RUN}`);
  }
  return L.join('\n');
}

function perfRow(s) {
  return [txt(s.mode), txt(s.task), num(s.concurrency), num(s.requests), num(s.p50LatencyMs, ' ms'), num(s.p95LatencyMs, ' ms'), num(s.ppTpsAvg, '', 1), num(s.tgTpsAvg, '', 1), num(s.aggregateTps, '', 1), pct(s.jsonSuccessRate)];
}

function levelsOf(b) {
  return arr(b && b.levels).map((l) => (l && l.summary) || {});
}

function perfSection(R) {
  const b = R.benchmark;
  const L = ['## 성능 (PP/TG, p50/p95)', ''];
  if (!isObj(b)) {
    L.push(`- 벤치마크(benchmark-results.json): ${NOT_RUN}`);
    return L.join('\n');
  }
  const lv = levelsOf(b);
  if (b.quick === true) {
    const reqs = lv.map((s) => s.requests);
    const n = reqs.length && reqs.every(isNum) ? reqs.reduce((a, c) => a + c, 0) : null;
    L.push(`> 빠른 실행${n === null ? '' : `(요청 ${n}건)`} — 참고용: 동시 1만, 요청 수 최소. 정식 성능 판정에 쓰지 마세요.`, '');
  }
  if (b.error !== undefined) L.push(`- 벤치마크 실패 기록: ${txt(b.error, 200)}`, '');
  if (b.truncated === true) L.push('- 시간 상한으로 일부 레벨만 측정됨(truncated).', '');
  L.push('PP/TG는 tokens/s. direct = llama-server 직접, gateway = Local Gateway 경유 (gateway는 PP/TG가 없을 수 있음 → 미측정).', '');
  L.push(lv.length ? table(['구분', '과제', '동시', '요청', 'p50', 'p95', 'PP', 'TG', '합산 tok/s', 'JSON 성공률'], lv.map(perfRow)) : `- 레벨 결과: ${NOT_RUN}`);
  const sk = arr(b.skippedLevels).filter((x) => isObj(x) && isNum(x.concurrency));
  if (sk.length) {
    const cs = [...new Set(sk.map((x) => x.concurrency))].sort((x, y) => x - y).join(', ');
    L.push('', `- 측정 생략: gateway 동시 ${cs} (Gateway 동시 처리 수 ${num(sk[0].limit)} 초과, above-slot-limit — 초과 요청은 설계상 대기·429)`);
  }
  const crit = b.criteria;
  L.push('', `- 통과 여부: ${b.passed === true ? '통과' : b.passed === false ? '미통과' : NOT_RUN}${isObj(crit) ? ` (레벨 완료 ${val(crit.levelsCompleted)}, JSON 성공률 ${val(crit.jsonSuccessOk)}, OOM 없음 ${val(crit.noOom)})` : ''}`);
  return L.join('\n');
}

function memorySection(R) {
  const L = ['## 메모리·페이지파일', ''];
  const r = R.recommended;
  const nm = new Set(arr(r && r.notMeasured));
  const o = R.optimizeState;
  const id = r && r.candidate && r.candidate.id;
  const pick = isObj(o) && id ? arr(o.results).find((x) => x && x.candidate && x.candidate.id === id) : null;
  if (pick) {
    L.push(`- 추천 후보 측정 창: 최소 가용 RAM ${num(pick.minAvailRamMib, ' MiB')}, 최대 VRAM ${num(pick.peakVramMib, ' MiB')}, 페이지파일 최대 사용 ${num(pick.maxPagefileUsedMib, ' MiB')} (증가 ${num(pick.pagefileGrowthMib, ' MiB')})`);
  } else {
    L.push(`- 추천 후보 측정 창: ${NOT_RUN}`);
  }
  if (isObj(R.benchmark)) {
    const lv = levelsOf(R.benchmark);
    const mx = (k) => { const v = lv.map((s) => s[k]).filter(isNum); return v.length ? Math.max(...v) : null; };
    L.push(`- 벤치마크 중 최대 VRAM: ${mx('peakVramMiB') === null ? NOT_MEASURED : `${mx('peakVramMiB')} MiB`}, llama-server 최대 RAM: ${mx('peakLlamaRamMiB') === null ? NOT_MEASURED : `${mx('peakLlamaRamMiB')} MiB`}`);
  } else {
    L.push(`- 벤치마크 중 메모리: ${NOT_RUN}`);
  }
  const pf = arr(R.diagnostics && R.diagnostics.pageFile);
  if (pf.length) L.push(`- 진단 시점 페이지파일: ${pf.map((p) => `할당 ${num(p.allocatedMB, ' MB')}, 사용 ${num(p.currentUsageMB, ' MB')}, 최대 ${num(p.peakUsageMB, ' MB')}`).join('; ')}`);
  else L.push(`- 진단 시점 페이지파일: ${NOT_RUN}`);
  if (nm.has('commit-charge')) L.push(`- 커밋 사용량(commit charge): ${NOT_MEASURED}`);
  return L.join('\n');
}

function gateLines(g) {
  const L = [];
  if (g === undefined) return [`- LoRA 게이트: ${NOT_RUN} (07-test -WithLoraGate 미실행 또는 서비스 LoRA 미설정)`];
  if (!isObj(g)) return [`- LoRA 게이트: ${NOT_MEASURED}`];
  if (g.skipped !== undefined) return [`- LoRA 게이트: 건너뜀 — ${txt(g.skipped)}`];
  if (g.inconclusive !== undefined) return [`- LoRA 게이트: 판정 불가 — ${txt(g.inconclusive)}`];
  const label = g.authoritative === true ? '확정 판정' : g.quick === true ? '빠른 실행 — 참고용' : '참고용';
  const verdict = g.keep === true ? 'LoRA 유지' : g.keep === false ? 'LoRA 제거 권고' : NOT_MEASURED;
  L.push(`- LoRA 게이트 (${label}): ${verdict}`);
  if (arr(g.reasons).length) L.push(`  - 사유: ${arr(g.reasons).map((s) => txt(s, 120)).join('; ')}`);
  const errTxt = (t) => (isObj(t) && isNum(t.errors) && t.errors > 0 ? ` (응답 실패 ${t.errors}건은 판정에서 제외)` : '');
  const side = (name, x) => (isObj(x)
    ? `${name}: 평가 한자 ${num(x.evaluation && x.evaluation.hanzi)}건${errTxt(x.evaluation)}, 검토 한자 ${num(x.review && x.review.hanzi)}건${errTxt(x.review)}`
    : `${name}: ${NOT_RUN}`);
  L.push(`  - ${side('LoRA 사용', g.withLora)}`, `  - ${side('LoRA 없음(기준선)', g.without)}`);
  if (g.authoritative !== true) L.push('  - 참고용 판정은 LoRA를 제거할 근거가 되지 않습니다 (30건 전체 실행으로 확정).');
  if (g.applied !== undefined) L.push(`  - 설정 반영(제거) 여부: ${g.applied === true ? '반영함' : '반영 안 함'}`);
  return L;
}

function qualitySection(R) {
  const t = R.tests;
  const b = R.benchmark;
  const L = ['## JSON·한국어 품질', ''];
  if (!isObj(t) || !isObj(t.quality)) {
    L.push(`- 품질 측정(test-results.json quality): ${NOT_RUN}`);
  } else {
    const q = t.quality;
    const casesTxt = isNum(q.cases) ? `${q.cases}건` : NOT_RUN;
    if (q.quick === true) L.push(`> 빠른 실행(${casesTxt}) — 참고용: 과제별 ${casesTxt}만 측정했습니다.`, '');
    else if (q.quick === false) L.push(`- 전체 실행: 과제별 ${casesTxt}`);
    else L.push(`- 실행 구분(빠른/전체): ${NOT_RUN}`);
    const g = q.gate || {};
    const row = (name, k) => {
      const x = g[k] || {};
      const y = q[k] || {};
      return [name, isNum(x.schemaOk) && isNum(x.total) ? `${x.schemaOk}/${x.total}` : isNum(y.success) && isNum(y.requests) ? `${y.success}/${y.requests}` : NOT_RUN, num(firstFinite(x.hanzi, y.hanzi))];
    };
    L.push(table(['과제', 'JSON(스키마) 성공', '한자 포함 응답'], [row('평가', 'evaluation'), row('검토', 'review')]));
  }
  if (isObj(b)) {
    const rates = levelsOf(b).map((s) => s.jsonSuccessRate).filter(isNum);
    L.push('', `- 벤치마크 JSON 성공률(최저 레벨): ${rates.length ? `${Math.round(Math.min(...rates) * 1000) / 10}%` : NOT_MEASURED}`);
  } else {
    L.push('', `- 벤치마크 JSON 성공률: ${NOT_RUN}`);
  }
  const ck = isObj(t) && isObj(t.checks) ? t.checks : null;
  L.push(`- qualityOk 점검: ${ck ? (ck.qualityOk === true ? '통과' : ck.qualityOk === false ? '미통과' : NOT_RUN) : NOT_RUN}, outputValid 점검: ${ck ? (ck.outputValid === true ? '통과' : ck.outputValid === false ? '미통과' : NOT_RUN) : NOT_RUN}`);
  L.push('', '### LoRA 게이트', '', ...gateLines(isObj(t) ? t.loraGate : undefined));
  return L.join('\n');
}

function concurrencySection(R) {
  const b = R.benchmark;
  const L = ['## 동시 처리', ''];
  if (!isObj(b)) {
    L.push(`- 벤치마크: ${NOT_RUN}`);
    return L.join('\n');
  }
  if (b.quick === true) L.push('> 빠른 실행 — 참고용: 동시 1만 측정했을 수 있습니다.', '');
  const gw = levelsOf(b).filter((s) => s.mode === 'gateway');
  if (gw.length) {
    L.push(table(['과제', '동시', 'p50', 'p95', '대기 p50', '429 비율', '기타 실패', '합산 tok/s'], gw.map((s) => [txt(s.task), num(s.concurrency), num(s.p50LatencyMs, ' ms'), num(s.p95LatencyMs, ' ms'), num(s.queueP50Ms, ' ms'), pct(s.rate429), num(s.otherFailures), num(s.aggregateTps, '', 1)])));
  } else {
    L.push(`- Gateway 동시 처리 레벨: ${NOT_RUN}`);
  }
  const c = b.cancellationRecovery;
  L.push('', `- 요청 취소 후 슬롯 회복: ${isObj(c) ? (c.measurable === true ? `${num(c.msUntilAllSlotsIdle, ' ms')} 만에 모든 슬롯 idle` : NOT_MEASURED) : NOT_RUN}`);
  return L.join('\n');
}

function errorSection(R) {
  const L = ['## 오류/OOM', ''];
  const b = R.benchmark;
  const t = R.tests;
  const o = R.optimizeState;
  if (isObj(b)) {
    const lv = levelsOf(b);
    const sum = (k) => { const v = lv.map((s) => s[k]).filter(isNum); return v.length ? v.reduce((a, c) => a + c, 0) : null; };
    L.push(`- 벤치마크 OOM(로그 기준): ${num(b.totalOomInLog)}건, 레벨별 OOM 합계: ${sum('oomCount') === null ? NOT_MEASURED : `${sum('oomCount')}건`}, 요청 실패 합계: ${sum('failures') === null ? NOT_MEASURED : `${sum('failures')}건`}`);
    if (b.error !== undefined) L.push(`- 벤치마크 오류: ${txt(b.error, 200)}`);
  } else {
    L.push(`- 벤치마크: ${NOT_RUN}`);
  }
  if (isObj(o)) {
    const rs = arr(o.results);
    const crashed = rs.filter((x) => x && x.crashedDuringMeasure === true).length;
    const loadFailed = rs.filter((x) => x && x.loadFailed === true).length;
    L.push(`- 최적화 후보 ${rs.length}개 중 로드 실패 ${loadFailed}개, 측정 중 크래시/OOM ${crashed}개`);
  } else {
    L.push(`- 최적화 측정: ${NOT_RUN}`);
  }
  if (isObj(t)) {
    if (t.error !== undefined) L.push(`- 통합 테스트 오류: ${txt(t.error, 200)}`);
    const bad = Object.entries(isObj(t.checks) ? t.checks : {}).filter(([, v]) => v === false).map(([k]) => k);
    L.push(`- 통합 테스트 실패 점검: ${bad.length ? bad.join(', ') : '없음'}`);
  } else {
    L.push(`- 통합 테스트: ${NOT_RUN}`);
  }
  return L.join('\n');
}

// Everything that did not pass or was not measured, as a flat list (also feeds the summary).
function issues(R) {
  const out = [];
  const { diagnostics: d, recommended: r, benchmark: b, tests: t, optimizeState: o } = R;
  if (!isObj(d)) out.push(`진단(diagnostics.json): ${NOT_RUN}`);
  if (!isObj(r)) out.push(`최적화 추천(recommended-config.json): ${NOT_RUN}`);
  else {
    if (r.tier === 'NONE') out.push('최적화: 서비스 가능한 설정 없음 (tier NONE)');
    if (r.tier === '8K') out.push('최적화: 16K 미달 (tier 8K)');
    for (const u of arr(r.unmetTargets)) if (r.tier !== 'NONE') out.push(`미달 목표: ${txt(u, 80)}`);
    for (const k of arr(r.notMeasured)) out.push(`${txt(k, 60)}: ${NOT_MEASURED}`);
    if (r.truncated === true) out.push('최적화: 부분 결과(truncated)');
  }
  if (isObj(o) && o.quick === true) out.push('최적화: 빠른 실행 — 참고용');
  if (!isObj(b)) out.push(`벤치마크(benchmark-results.json): ${NOT_RUN}`);
  else {
    if (b.passed === false) {
      const c = isObj(b.criteria) ? Object.entries(b.criteria).filter(([, v]) => v === false).map(([k]) => k) : [];
      out.push(`벤치마크 미통과${c.length ? ` (${c.join(', ')})` : ''}${b.error !== undefined ? `: ${txt(b.error, 120)}` : ''}`);
    }
    if (b.truncated === true) out.push('벤치마크: 부분 결과(truncated)');
    if (b.quick === true) out.push('벤치마크: 빠른 실행 — 참고용');
  }
  if (!isObj(t)) out.push(`통합 테스트(test-results.json): ${NOT_RUN}`);
  else {
    if (t.passed === false) out.push(`통합 테스트 미통과${t.error !== undefined ? `: ${txt(t.error, 120)}` : ''}`);
    if (t.truncated === true) out.push('통합 테스트: 부분 결과(truncated)');
    for (const [k, v] of Object.entries(isObj(t.checks) ? t.checks : {})) if (v === false) out.push(`점검 실패: ${txt(k, 60)}`);
    for (const s of arr(t.skipped)) out.push(`점검 건너뜀: ${txt(s && s.check, 60)} — ${txt(s && s.reason, 120)}`);
    for (const s of arr(t.scenarios)) if (s && ['fail', 'unverified', 'skipped'].includes(s.status)) out.push(`시나리오 ${txt(s.status, 20)}: ${txt(s.name, 80)}`);
    if (isObj(t.quality) && t.quality.quick === true) out.push(`품질: 빠른 실행(${isNum(t.quality.cases) ? `${t.quality.cases}건` : NOT_RUN}) — 참고용`);
    const g = t.loraGate;
    if (isObj(g) && g.keep !== undefined && g.authoritative !== true) out.push('LoRA 게이트: 참고용 (확정 아님)');
    if (isObj(g) && g.skipped !== undefined) out.push(`LoRA 게이트 건너뜀: ${txt(g.skipped, 120)}`);
    if (isObj(g) && g.inconclusive !== undefined) out.push(`LoRA 게이트 판정 불가: ${txt(g.inconclusive, 120)}`);
  }
  return out;
}

function unmetSection(R) {
  const L = ['## 미통과·미측정 항목', ''];
  const list = issues(R);
  if (R.serviceLoras !== null && R.serviceLoras !== undefined && !loraStatus(R.serviceLoras).koreanConfigured) list.push('한국어 LoRA 미설정 — 한자 혼입 가능');
  L.push(...(list.length ? list.map((s) => `- ${s}`) : ['- 없음 (모든 입력이 있고 모든 점검을 통과함)']));
  return L.join('\n');
}

function summarySection(R, generatedAt) {
  const { recommended: r, benchmark: b, tests: t } = R;
  const L = ['# NTIS 연구 도우미 개인 PC 이전 보고서', ''];
  L.push(`생성 시각: ${generatedAt}`, '');
  L.push('이 보고서는 읽은 측정값만 담습니다. "미실행"은 결과 파일이나 항목이 없다는 뜻, "미측정"은 측정하지 않았다는 뜻이며, 어느 쪽도 값을 추정하지 않았습니다.', '');
  L.push('## 요약', '');
  L.push(`- 추천 tier: ${isObj(r) ? `${txt(r.tier)}${r.tier === '8K' ? ' (16K 미달)' : ''}${r.tier === 'NONE' ? ' (서비스 가능한 설정 없음)' : ''}` : NOT_RUN}`);
  L.push(`- 벤치마크: ${isObj(b) ? `${b.passed === true ? '통과' : b.passed === false ? '미통과' : NOT_RUN}${b.quick === true ? ' (빠른 실행 — 참고용)' : ''}` : NOT_RUN}`);
  L.push(`- 통합 테스트: ${isObj(t) ? `${t.passed === true ? '통과' : t.passed === false ? '미통과' : NOT_RUN}${t.mode === 'quick' ? ' (빠른 실행 — 참고용)' : ''}` : NOT_RUN}`);
  const st = R.serviceLoras === null || R.serviceLoras === undefined ? null : loraStatus(R.serviceLoras);
  if (isObj(R.sources)) {
    const f = (k) => (R.sources[k] ? txt(R.sources[k], 40) : '없음');
    L.push(`- 입력 출처(reports 하위 폴더): 진단 ${f('diagnostics')}, 최적화 추천 ${f('recommended')}, 벤치마크 ${f('benchmark')}, 통합 테스트 ${f('tests')}`);
  }
  L.push(`- 한국어 LoRA: ${st === null ? `${NOT_RUN} (설정 미확인)` : st.koreanConfigured ? '설정됨, 해시 일치' : '미설정 또는 불일치 — 한자 혼입 가능'}`);
  return L.join('\n');
}

function handoffSection(R, bundleName) {
  const L = ['## 연구실 Claude에게 전달할 것', ''];
  L.push(`- 이 보고서와 함께 ${bundleName ? `\`${bundleName}\`` : 'bundle.zip'}(마스킹된 JSON·md만, 키·전체 경로 없음)을 연구실 Claude에게 전달하세요.`);
  L.push('- 연구실 Claude가 확인할 것:');
  const list = issues(R);
  if (R.serviceLoras !== null && R.serviceLoras !== undefined && !loraStatus(R.serviceLoras).koreanConfigured) list.push('한국어 LoRA 미설정 — 한자 혼입 가능');
  if (list.length) for (const s of list) L.push(`  - ${s}`);
  else L.push('  - 미통과·미측정 항목 없음: 터널 게이트 입력으로 사용할 수 있는지 판단');
  L.push('- 이 PC에서 추가로 확인할 일(자동 실행·터널)은 승인 후 별도로 진행합니다. setup은 실행하지 않습니다.');
  return L.join('\n');
}

// input: { diagnostics, benchmark, tests, recommended, optimizeState, serviceLoras, home, bundleName, generatedAt }
// serviceLoras: [{name, sha256|null}] from the config (null/undefined = config not readable). Every input passes through redactReport.
function buildMigrationReport(input = {}) {
  const home = input.home || process.env.USERPROFILE || process.env.HOME || '';
  const R = redactReport({
    diagnostics: input.diagnostics,
    benchmark: input.benchmark,
    tests: input.tests,
    recommended: input.recommended,
    optimizeState: input.optimizeState,
    serviceLoras: input.serviceLoras,
    sources: input.sources,
  }, { home });
  // redactReport keeps undefined/null as is (walk returns primitives); normalise absent to undefined for val()
  const generatedAt = input.generatedAt || new Date().toISOString();
  const parts = [
    summarySection(R, generatedAt),
    hardwareSection(R),
    modelSection(R),
    loraSection(R, R.serviceLoras),
    recommendSection(R),
    perfSection(R),
    memorySection(R),
    qualitySection(R),
    concurrencySection(R),
    errorSection(R),
    unmetSection(R),
    handoffSection(R, input.bundleName),
  ];
  return `${parts.join('\n\n')}\n`;
}

// ---- secret scan (bundle gate) ----
// Returns [{kind}] — kinds: home-path | token | secret-value. Findings never echo the matched text.
// System profile folders are not a person's name; anything else under C:\\Users\\<name> is.
const HOME_RE = /[A-Za-z]:(?:\\\\|\\|\/)+Users(?:\\\\|\\|\/)+(All Users|Default User|[^\\/"'\s]+)(?=([\\/"'\s]|$))/gi;
// Multi-word system names may be followed by whitespace; single-word ones only by a separator, quote or end
// ("C:\\Users\\Public Smith" is a person, not the Public profile).
const SYSTEM_MULTI = new Set(['all users', 'default user']);
const SYSTEM_SINGLE = new Set(['default', 'public', 'defaultuser0']);
const hasHomePath = (s) => [...s.matchAll(HOME_RE)].some((m) => {
  const n = m[1].toLowerCase();
  if (SYSTEM_MULTI.has(n)) return false;
  return !(SYSTEM_SINGLE.has(n) && !/\s/.test(m[2]));
});
const SHA256_KEY_RE = /("sha256"\s*:\s*")[0-9a-fA-F]{64}(")/g;

function scanForSecrets(text, { secretValues = [], allowHex = [KOREAN_LORA_SHA256] } = {}) {
  const s = String(text);
  const found = [];
  if (hasHomePath(s)) found.push({ kind: 'home-path' });
  let t = s.replace(SHA256_KEY_RE, '$1$2');
  for (const h of allowHex) t = t.split(h).join('');
  // Same patterns as redact.js: if redaction would change the text, a token-like string is present.
  if (redactReport(t, {}) !== t) found.push({ kind: 'token' });
  for (const v of secretValues) {
    const sv = typeof v === 'string' ? v.trim() : '';
    if (sv.length >= 8 && s.includes(sv)) {
      found.push({ kind: 'secret-value' });
      break;
    }
  }
  return found;
}

// ---- file orchestration (used by `node deploy/cli.js report`) ----
function readJson(f) {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, ''));
  } catch {
    return undefined;
  }
}
const mtime = (f) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };

function listDirs(root) {
  try {
    return fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(root, e.name));
  } catch {
    return [];
  }
}

// Newest file named `name` (or matching `re`) among `dirs`.
function newest(dirs, match) {
  let best = null;
  for (const d of dirs) {
    let names = [];
    try { names = fs.readdirSync(d); } catch { continue; }
    for (const n of names) {
      if (!match(n)) continue;
      const f = path.join(d, n);
      const m = mtime(f);
      if (!best || m > best.m) best = { file: f, m };
    }
  }
  return best && best.file;
}

function secretValuesFor(resolved, repoRoot) {
  const vals = [];
  const dirs = [];
  if (resolved && resolved.secretsDir) dirs.push(resolved.secretsDir);
  for (const d of dirs) {
    let names = [];
    try { names = fs.readdirSync(d); } catch { continue; }
    for (const n of names) {
      const f = path.join(d, n);
      try {
        const st = fs.statSync(f);
        if (!st.isFile() || st.size > 8192) continue;
        const c = fs.readFileSync(f, 'utf8');
        if (c.includes('\0')) continue;
        vals.push(c.trim());
        for (const line of c.split(/\r?\n/)) { const m = /^[A-Z_]*(?:KEY|TOKEN|SECRET|PASSWORD)[A-Z_]*=(.+)$/.exec(line); if (m) vals.push(m[1].trim()); }
      } catch { /* unreadable: skip */ }
    }
  }
  try {
    const env = fs.readFileSync(path.join(repoRoot, 'local-gateway', '.env'), 'utf8');
    for (const line of env.split(/\r?\n/)) { const m = /^[A-Z_]*(?:KEY|TOKEN|SECRET|PASSWORD)[A-Z_]*=(.+)$/.exec(line); if (m) vals.push(m[1].trim()); }
  } catch { /* no .env */ }
  return vals.filter((v) => v.length >= 8);
}

// Defense in depth: free-text keys never go into a bundle copy; long strings are cut.
const DROP_KEY_RE = /^(prompt|response|content|body|text|messages?|input|output)(Text)?$/i;
function sanitizeForBundle(v) {
  if (typeof v === 'string') return v.length > 300 ? `[truncated ${v.length} chars]` : v;
  if (Array.isArray(v)) return v.map(sanitizeForBundle);
  if (isObj(v)) {
    const o = {};
    for (const [k, x] of Object.entries(v)) if (!DROP_KEY_RE.test(k)) o[k] = sanitizeForBundle(x);
    return o;
  }
  return v;
}
const stageName = (n) => (/\.redacted\.json$/.test(n) ? n : n.replace(/\.json$/i, '.redacted.json'));

// opts: { configPath, reportDir?, stageDir?, home?, now?, bundleName? }
// reportDir given -> ONLY that folder is read (a setup run). Otherwise the newest of each result across <dataDir>\reports\*.
// Returns { ok, reportDir, reportFile, inputs, staged[], findings[] }. On any finding nothing is staged (ok:false).
function makeReport(opts) {
  const { loadLocalConfig, resolveConfig } = require('./config');
  const repoRoot = path.resolve(__dirname, '..', '..');
  const home = opts.home || process.env.USERPROFILE || '';
  let resolved = null;
  let config = null;
  let configError = null;
  try {
    config = loadLocalConfig(opts.configPath);
    resolved = resolveConfig(config);
  } catch (e) {
    configError = e;
    if (!opts.reportDir) throw e;
  }
  const dataDir = resolved && resolved.dataDir;
  const explicit = !!opts.reportDir;
  const nowD = opts.now || new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  const ts = `${nowD.getFullYear()}${p2(nowD.getMonth() + 1)}${p2(nowD.getDate())}-${p2(nowD.getHours())}${p2(nowD.getMinutes())}${p2(nowD.getSeconds())}`; // local time, same as the PS scripts
  const reportDir = opts.reportDir || path.join(dataDir, 'reports', ts);
  fs.mkdirSync(reportDir, { recursive: true });
  const dirs = explicit ? [reportDir] : listDirs(path.join(dataDir, 'reports')).sort((a, b) => mtime(b) - mtime(a));
  if (!explicit && dataDir) dirs.push(path.join(dataDir, 'state'));

  const pick = (name) => newest(dirs, (n) => n === name);
  const files = {
    diagnostics: pick('diagnostics.json'),
    recommended: pick('recommended-config.json'),
    benchmark: pick('benchmark-results.json'),
    tests: pick('test-results.json'),
    optimizeState: newest(dirs, (n) => /^optimize-.+\.json$/.test(n)),
  };
  const data = {};
  const inputs = {};
  for (const [k, f] of Object.entries(files)) {
    inputs[k] = f ? path.basename(path.dirname(f)) : null; // folder name only
    data[k] = f ? readJson(f) : undefined;
  }
  let serviceLoras = null;
  if (config) serviceLoras = arr(config.serviceLoras).map((p) => ({ name: path.win32.basename(String(p)), sha256: sha256File(p) }));

  const bundleName = `${path.basename(reportDir)}-bundle.zip`;
  const md = buildMigrationReport({ ...data, serviceLoras, home, bundleName, sources: inputs, generatedAt: (opts.now || new Date()).toISOString() });
  const reportFile = path.join(reportDir, 'migration-report.md');
  fs.writeFileSync(reportFile, md, 'utf8');

  // ---- stage (in memory first) ----
  const staged = new Map();
  const add = (name, text) => staged.set(name, text);
  const redactText = (t) => redactReport(String(t), { home });
  const stageJson = (name, f) => {
    let text = fs.readFileSync(f, 'utf8').replace(/^﻿/, '');
    let obj;
    try { obj = JSON.parse(text); } catch { obj = undefined; }
    if (obj === undefined) { add(stageName(name), redactText(text)); return; }
    const red = sanitizeForBundle(redactReport(obj, { home }));
    if (isObj(red) && red.localOnly === true) { red.localOnly = false; red.note = 'Redacted copy: home path replaced by ~.'; }
    add(stageName(name), `${JSON.stringify(red, null, 2)}\n`);
  };
  let own = [];
  try { own = fs.readdirSync(reportDir); } catch { own = []; }
  for (const n of own) {
    const f = path.join(reportDir, n);
    if (!fs.statSync(f).isFile()) continue;
    if (/\.json$/i.test(n)) stageJson(n, f);
    else if (/\.md$/i.test(n)) add(n, redactText(fs.readFileSync(f, 'utf8')));
  }
  if (!explicit) {
    // newest results from other run folders: redacted copies only
    for (const f of Object.values(files)) if (f && path.dirname(f) !== reportDir) stageJson(path.basename(f), f);
  }
  const secretValues = secretValuesFor(resolved, repoRoot);
  const findings = [];
  for (const [name, text] of staged) for (const fd of scanForSecrets(text, { secretValues })) findings.push({ file: name, kind: fd.kind });
  const result = { ok: findings.length === 0, reportDir, reportFile, bundleName, inputs, staged: [...staged.keys()].sort(), findings, configError: configError ? configError.message : null };
  if (!result.ok) { result.staged = []; return result; }
  if (opts.stageDir) {
    fs.mkdirSync(opts.stageDir, { recursive: true });
    for (const [name, text] of staged) fs.writeFileSync(path.join(opts.stageDir, name), text, 'utf8');
  }
  return result;
}

module.exports = { sanitizeForBundle, buildMigrationReport, scanForSecrets, loraStatus, makeReport, SETUP_TEXT, KOREAN_SEC };

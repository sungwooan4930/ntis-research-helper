'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildMigrationReport, scanForSecrets, loraStatus, makeReport } = require('../../deploy/lib/report');
const { KOREAN_LORA_SHA256 } = require('../../deploy/lib/lora-policy');

const home = 'C:\\Users\\sungw';

const diagnostics = {
  schema: 1,
  localOnly: true,
  os: { caption: 'Microsoft Windows 11 Home', version: '10.0.22631', build: '22631' },
  ram: { totalGB: 15.9, freeGB: 9.1 },
  cpu: [{ name: 'Intel(R) Core(TM) i7', cores: 8, logicalProcessors: 16 }],
  pageFile: [{ path: 'C:\\pagefile.sys', allocatedMB: 9728, currentUsageMB: 76, peakUsageMB: 114 }],
  gpu: { available: true, name: 'NVIDIA GeForce RTX 3070', vramTotalMiB: 8192, vramFreeMiB: 7400, driverVersion: '581.15', driverCudaVersion: '13.0' },
  tools: { node: { found: true, version: 'v22.17.0' }, git: { found: false, version: null } },
  models: [{ name: 'Qwen4-35B-A3B-UD-IQ2_XXS-00001-of-00002.gguf', path: 'C:\\Users\\sungw\\models\\a.gguf', sizeGB: 11.061, kind: 'model' }],
  loras: [{ name: 'qwen4-35b-a3b-multilingual-fix.gguf', path: 'C:\\Users\\sungw\\lora.gguf', sizeGB: 0.017, sha256: KOREAN_LORA_SHA256 }],
  llamaServers: [{ name: 'llama-server.exe', path: 'C:\\LocalLLM\\llama.cpp\\llama-server.exe', version: 'version: 1.1.1-dev (build 13171, commit 88405c1af)' }],
};

const lvl = (mode, task, c, extra = {}) => ({
  raw: [{ ok: true, promptText: 'FIXTURE-DOC-TEXT-SECRET-PHRASE' }],
  summary: {
    mode, task, concurrency: c, requests: 2, completed: 2, p50LatencyMs: 10479, p95LatencyMs: 12009,
    ppTpsAvg: 524.8, tgTpsAvg: 60, aggregateTps: 58.4, jsonSuccessRate: 1, peakVramMiB: 7600, peakLlamaRamMiB: 11462,
    oomCount: 0, failures: 0, ...extra,
  },
});
const benchmark = {
  schemaVersion: 1, quick: true, passed: true, truncated: false, llamaBuild: 13171,
  modelFile: 'Qwen4-35B-A3B-UD-IQ2_XXS-00001-of-00002.gguf',
  criteria: { levelsCompleted: true, jsonSuccessOk: true, noOom: true },
  levels: [lvl('direct', 'evaluation', 1), lvl('gateway', 'review', 4, { ppTpsAvg: null, tgTpsAvg: null, rate429: 0, queueP50Ms: 120 })],
  cancellationRecovery: { measurable: true, msUntilAllSlotsIdle: 62 },
  totalOomInLog: 0,
  summary: { directTgTpsC1: 60 },
};
const quality = (h) => ({ requests: 6, success: 6, successRate: 1, failures: [], hanzi: h, hanContaminated: h });
const tests = {
  schemaVersion: 1, passed: true, mode: 'quick', llamaBuild: 13171,
  checks: { gatewayAuth: true, unauthBlocked: true, outputValid: true, qualityOk: true, cloudFallback: null },
  skipped: [{ check: 'cloudFallback', reason: 'cloud fallback scenarios run only with -IncludeCloud' }],
  scenarios: [{ key: 'normal', name: 'normal 3 functions', status: 'pass', evidence: { evaluation: { status: 200 } } }],
  quality: {
    quick: true, cases: 6, evaluation: quality(0), review: quality(0),
    gate: { evaluation: { schemaOk: 6, total: 6, hanzi: 0 }, review: { schemaOk: 6, total: 6, hanzi: 0 } },
  },
  loraGate: { keep: true, reasons: [], quick: true, authoritative: false, withLora: { evaluation: { hanzi: 0 }, review: { hanzi: 0 } }, without: { evaluation: { hanzi: 2 }, review: { hanzi: 4 } } },
};
const recommended = {
  candidate: { id: 'c32768-q8_0-ub1024-moeAuto-npAuto', ctx: 32768, kv: 'q8_0', ub: 1024, nCpuMoe: null, parallel: null },
  tier: '16K', unmetTargets: [], perRequestCtx: 16384, runId: 'r1', llamaBuild: 13171,
  modelFile: 'Qwen4-35B-A3B-UD-IQ2_XXS-00001-of-00002.gguf', truncated: false, notMeasured: ['keyword-latency', 'commit-charge'],
};
const optimizeState = {
  quick: false, runId: 'r1',
  results: [{
    candidate: { id: 'c32768-q8_0-ub1024-moeAuto-npAuto', ctx: 32768 }, perRequestCtx: 16384, evalMs: 12930, reviewMs: 15488,
    minAvailRamMib: 4100, peakVramMib: 7700, maxPagefileUsedMib: 75, pagefileGrowthMib: 0, classification: { excluded: false, reasons: [] },
  }],
};
const srvLoraOk = [{ name: 'qwen4-35b-a3b-multilingual-fix.gguf', sha256: KOREAN_LORA_SHA256 }];
const build = (over = {}) => buildMigrationReport({ diagnostics, benchmark, tests, recommended, optimizeState, serviceLoras: srvLoraOk, home, ...over });

test('report: missing benchmark -> "미실행" not numbers', () => {
  const md = build({ benchmark: null });
  const sec = md.split(/^## /m).find((s) => s.startsWith('성능'));
  assert.ok(sec, 'performance section exists');
  assert.match(sec, /미실행/);
  assert.ok(!/\d+\s?(ms|tok)/.test(sec), sec);
  assert.ok(!md.includes('10479'));
  const all = buildMigrationReport({ serviceLoras: null, home });
  assert.match(all, /미실행/);
  assert.ok(!/\b(p50|p95)\b[^\n]*\d{3,}/.test(all));
});

test('report: tier 8K shows "16K 미달"', () => {
  const md = build({ recommended: { ...recommended, tier: '8K', perRequestCtx: 8192, unmetTargets: ['16k'] } });
  assert.match(md, /16K 미달/);
  const md16 = build();
  assert.ok(!md16.includes('16K 미달'));
});

test('report: home path and key redacted', () => {
  const md = build({
    diagnostics: { ...diagnostics, extraNote: 'key gsk_abcdefghijklmnop1234 at C:\\Users\\sungw\\x' },
    benchmark: { ...benchmark, passed: false, error: 'failed at C:\\Users\\sungw\\NTISHelper with sk-abcdef1234567890abcd' },
  });
  assert.ok(!/sungw/i.test(md), 'home path leaked');
  assert.ok(!/gsk_abc|sk-abcdef/.test(md), 'key leaked');
  assert.ok(md.includes('~'), 'home replaced by ~');
});

test('report: no fixture text in output', () => {
  const md = build({
    tests: { ...tests, quality: { ...tests.quality, sample: 'FIXTURE-DOC-TEXT-SECRET-PHRASE' }, responseText: 'FIXTURE-DOC-TEXT-SECRET-PHRASE' },
    optimizeState: { ...optimizeState, prompt: 'FIXTURE-DOC-TEXT-SECRET-PHRASE' },
  });
  assert.ok(!md.includes('FIXTURE-DOC-TEXT-SECRET-PHRASE'));
});

test('report: tier NONE shows no-serviceable-config with exclusion reasons per candidate', () => {
  const md = build({
    recommended: { candidate: null, tier: 'NONE', unmetTargets: ['no-candidate-passed'], perRequestCtx: null, notMeasured: [] },
    optimizeState: {
      results: [
        { candidate: { id: 'cA' }, perRequestCtx: 4096, classification: { excluded: true, reasons: ['oom-or-crash', 'low-ram'] } },
        { candidate: { id: 'cB' }, aborted: true, classification: { excluded: true, reasons: ['aborted'] } },
        { candidate: { id: 'cC' }, loadFailed: true, classification: { excluded: true, reasons: ['load-failed'] } },
      ],
    },
  });
  assert.match(md, /서비스 가능한 설정 없음/);
  assert.match(md, /cA[^\n]*oom-or-crash[^\n]*low-ram/);
  assert.match(md, /cB[^\n]*aborted/);
  assert.match(md, /cC[^\n]*load-failed/);
});

test('report: quick run and non-authoritative LoRA gate are labelled 참고용', () => {
  const md = build();
  assert.match(md, /빠른 실행\(6건\) — 참고용/);
  const gate = md.split(/^## /m).find((s) => s.includes('LoRA 게이트')) || md;
  assert.match(gate, /참고용/);
  const auth = build({ tests: { ...tests, mode: 'full', quality: { ...tests.quality, quick: false, cases: 30 }, loraGate: { ...tests.loraGate, quick: false, authoritative: true } } });
  assert.ok(!/빠른 실행\(6건\)/.test(auth));
  assert.match(auth, /authoritative|권위|확정/);
});

test('report: Korean LoRA missing -> hanzi warning pointing to START-HERE section', () => {
  const md = build({ serviceLoras: [] });
  assert.match(md, /한자/);
  assert.match(md, /한국어 LoRA 준비/);
  assert.match(md, /서비스 LoRA[^\n]*(미설정|없음)/);
  const ok = build();
  assert.match(ok, /해시[^\n]*일치/);
  assert.ok(!/한국어 LoRA 준비/.test(ok));
  const bad = build({ serviceLoras: [{ name: 'other.gguf', sha256: 'a'.repeat(64) }] });
  assert.match(bad, /불일치/);
  assert.match(bad, /한국어 LoRA 준비/);
  const unk = build({ serviceLoras: null });
  assert.match(unk, /미실행|확인하지 못/);
});

test('report: loraStatus compares hashes against the Korean LoRA', () => {
  assert.deepStrictEqual(loraStatus([]).koreanConfigured, false);
  assert.deepStrictEqual(loraStatus(srvLoraOk).koreanConfigured, true);
  assert.deepStrictEqual(loraStatus([{ name: 'x.gguf', sha256: null }]).koreanConfigured, false);
});

test('scanForSecrets: flags home paths, long tokens and exact secret values; allows sha256 and benign names', () => {
  assert.ok(scanForSecrets('x C:\\Users\\bob\\a y', {}).some((f) => f.kind === 'home-path'));
  assert.ok(scanForSecrets('{"p":"c:\\\\users\\\\Bob\\\\a"}', {}).some((f) => f.kind === 'home-path'));
  assert.ok(scanForSecrets('p=C:/Users/bob/a', {}).some((f) => f.kind === 'home-path'));
  assert.deepStrictEqual(scanForSecrets('C:\\Users\\All Users C:\\Users\\Default User\\x C:\\Users\\Public', {}), []);
  assert.ok(scanForSecrets('t=' + 'aB3'.repeat(14), {}).some((f) => f.kind === 'token'));
  assert.ok(scanForSecrets('key gsk_abcdefghijklmnop1234', {}).some((f) => f.kind === 'token'));
  const sv = scanForSecrets('contains my-very-secret-value-123 here', { secretValues: ['my-very-secret-value-123'] });
  assert.ok(sv.some((f) => f.kind === 'secret-value'));
  assert.ok(!JSON.stringify(sv).includes('my-very-secret-value-123'), 'finding must not echo the secret');
  assert.deepStrictEqual(scanForSecrets(JSON.stringify({ sha256: KOREAN_LORA_SHA256, f: 'Qwen4-35B-A3B-UD-IQ2_XXS-00001-of-00002.gguf', id: 'c32768-q8_0-ub1024-moeAuto-npAuto' }), {}), []);
  assert.deepStrictEqual(scanForSecrets('hash ' + KOREAN_LORA_SHA256.slice(0, 12) + ' ~\\NTISHelper', {}), []);
});

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'ntis-report-')); }
const w = (f, o) => fs.writeFileSync(f, typeof o === 'string' ? o : JSON.stringify(o));

test('makeReport: stages only redacted json/md, never raw diagnostics, logs or keys; refuses on a leaked secret', () => {
  const data = tmp();
  const secrets = path.join(data, 'secrets');
  fs.mkdirSync(secrets);
  w(path.join(secrets, 'llama-api-key.txt'), 'S3cretLlamaKeyValue-0001');
  const rd = path.join(data, 'reports', '20260101-000000');
  fs.mkdirSync(rd, { recursive: true });
  w(path.join(rd, 'diagnostics.json'), diagnostics);
  w(path.join(rd, 'benchmark-results.json'), benchmark);
  w(path.join(rd, 'test-results.json'), tests);
  w(path.join(rd, 'recommended-config.json'), recommended);
  w(path.join(rd, 'optimize-r1.json'), optimizeState);
  w(path.join(rd, 'service.log'), 'LOG');
  w(path.join(rd, 'api.key'), 'KEY');
  const cfg = path.join(data, 'local.json');
  w(cfg, { version: 1, dataDir: data, profile: 'lab-rtx3060-12g', llamaServerPath: 'C:\\x\\llama-server.exe', modelPath: 'C:\\x\\m.gguf', servicePorts: { llama: 9931, gateway: 8090 }, secretsDir: secrets });
  const stage = path.join(data, 'stage');
  const r = makeReport({ configPath: cfg, reportDir: rd, stageDir: stage, home });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  const names = fs.readdirSync(stage).sort();
  assert.ok(names.includes('migration-report.md'));
  assert.ok(names.includes('diagnostics.redacted.json'));
  assert.ok(names.includes('benchmark-results.redacted.json'));
  assert.ok(!names.includes('diagnostics.json'));
  assert.ok(!names.some((n) => /\.(log|key|txt)$/.test(n)));
  for (const n of names) assert.ok(!/sungw/i.test(fs.readFileSync(path.join(stage, n), 'utf8')), n);
  assert.ok(fs.existsSync(path.join(rd, 'migration-report.md')));

  // a secret value that survives redaction -> refused, nothing staged
  w(path.join(rd, 'extra.json'), { note: 'S3cretLlamaKeyValue-0001' });
  const stage2 = path.join(data, 'stage2');
  const r2 = makeReport({ configPath: cfg, reportDir: rd, stageDir: stage2, home });
  assert.strictEqual(r2.ok, false);
  assert.ok(r2.findings.some((f) => f.kind === 'secret-value'));
  assert.ok(!fs.existsSync(stage2) || fs.readdirSync(stage2).length === 0);
  fs.rmSync(data, { recursive: true, force: true });
});

test('scanForSecrets: system profile names are anchored (Public Smith / Default Smith are people)', () => {
  const kinds = (t) => scanForSecrets(t, {}).map((f) => f.kind);
  assert.deepStrictEqual(kinds('C:\\Users\\Public Smith\\x'), ['home-path']);
  assert.deepStrictEqual(kinds('C:\\Users\\Default Smith\\x'), ['home-path']);
  assert.deepStrictEqual(kinds('C:\\Users\\All Usersx\\x'), ['home-path']);
  assert.deepStrictEqual(kinds('C:\\Users\\All Users\\x C:\\Users\\Default User\\y'), []);
  assert.deepStrictEqual(kinds('{"p":"C:\\\\Users\\\\Public"} C:\\Users\\Default'), []);
  assert.deepStrictEqual(kinds('C:\\Users\\Public'), []);
});

test('makeReport: free-text keys dropped and long strings truncated in redacted copies', () => {
  const data = tmp();
  const rd = path.join(data, 'reports', '20260101-000001');
  fs.mkdirSync(rd, { recursive: true });
  const long = 'x y '.repeat(250);
  w(path.join(rd, 'test-results.json'), { ...tests, promptText: 'FIXTURE-PROMPT', responseText: 'FIXTURE-RESPONSE', nested: { messages: ['m'], note: long, short: 'ok' } });
  const cfg = path.join(data, 'local.json');
  w(cfg, { version: 1, dataDir: data, profile: 'lab-rtx3060-12g', llamaServerPath: 'C:\\x\\llama-server.exe', modelPath: 'C:\\x\\m.gguf', servicePorts: { llama: 9931, gateway: 8090 } });
  const stage = path.join(data, 'stage');
  const r = makeReport({ configPath: cfg, reportDir: rd, stageDir: stage, home });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  const txt = fs.readFileSync(path.join(stage, 'test-results.redacted.json'), 'utf8');
  assert.ok(!/FIXTURE-PROMPT|FIXTURE-RESPONSE/.test(txt));
  const o = JSON.parse(txt);
  assert.strictEqual(o.promptText, undefined);
  assert.strictEqual(o.nested.messages, undefined);
  assert.strictEqual(o.nested.note, `[truncated ${long.length} chars]`);
  assert.strictEqual(o.nested.short, 'ok');
  fs.rmSync(data, { recursive: true, force: true });
});

test('report: no lab number in the LoRA warning; guidance names setup.cmd -From 02; quality without quick flag says 미실행', () => {
  const md = build({ serviceLoras: [] });
  assert.ok(!/12건 중 4건/.test(md));
  assert.match(md, /setup\.cmd -From 02/);
  assert.match(md, /USB/);
  const q = build({ tests: { ...tests, quality: { ...tests.quality, quick: undefined, cases: undefined } } });
  assert.ok(!/미실행건/.test(q));
  assert.match(q, /실행 구분\(빠른\/전체\): 미실행/);
  const b = build({ benchmark: { ...benchmark, criteria: { levelsCompleted: true } } });
  assert.match(b, /JSON 성공률 미실행/);
});

// I1 / I4 / M5: what a lab reviewer needs to read the personal-PC bundle.
test('report: gpuAtStart, load time and skipped gateway levels are shown', () => {
  const md = build({
    recommended: { ...recommended, loadMs: 95000, gpuAtStart: { freeVramMib: 6500, minFreeVramMib: 7000, at: 't' } },
    benchmark: { ...benchmark, skippedLevels: [{ mode: 'gateway', task: 'evaluation', concurrency: 2, skipped: 'above-slot-limit', limit: 1 }, { mode: 'gateway', task: 'review', concurrency: 2, skipped: 'above-slot-limit', limit: 1 }] },
  });
  assert.match(md, /최적화 시작 시 GPU 여유 메모리: 6500 MiB \(양보 기준 minFreeVramMib 7000 MiB, 기준 미달\)/);
  assert.match(md, /모델 적재 시간: 95초/);
  assert.match(md, /측정 생략: gateway 동시 2 \(Gateway 동시 처리 수 1 초과, above-slot-limit/);
  const plain = build();
  assert.ok(!plain.includes('측정 생략') && !plain.includes('최적화 시작 시 GPU'));
});

test('report: LoRA gate lines show request errors excluded from the verdict', () => {
  const g = { keep: true, reasons: [], quick: false, authoritative: true,
    withLora: { evaluation: { schemaOk: 29, total: 30, hanzi: 1, errors: 1 }, review: { schemaOk: 30, total: 30, hanzi: 0, errors: 0 } },
    without: { evaluation: { schemaOk: 30, total: 30, hanzi: 14, errors: 0 }, review: { schemaOk: 30, total: 30, hanzi: 15 } } };
  const md = build({ tests: { ...tests, mode: 'full', quality: { ...tests.quality, quick: false, cases: 30 }, loraGate: g } });
  assert.match(md, /평가 한자 1건 \(응답 실패 1건은 판정에서 제외\), 검토 한자 0건/);
  assert.ok(!/검토 한자 0건 \(응답 실패/.test(md));
});

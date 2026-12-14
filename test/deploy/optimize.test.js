'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const O = require('../../deploy/lib/optimize');
const { loadProfile } = require('../../deploy/lib/config');
const { startSampler, parseSample } = require('../../deploy/lib/mem-sampler');

const personal = loadProfile('personal-rtx3070-8g');

// A healthy measured result; override fields per test.
const res = (o = {}) => {
  const { candidate, ...rest } = o;
  return {
    candidate: { id: 'x', ctx: 16384, kv: 'q8_0', ub: 512, nCpuMoe: null, parallel: 1, ...(candidate || {}) },
    perRequestCtx: 16384,
    loadFailed: false,
    loadMs: 30000,
    evalStatus: 200, evalValid: true, evalMs: 20000,
    reviewStatus: 200, reviewValid: true, reviewMs: 40000,
    windowMs: 100000, sampleCount: 100, lowRamCount: 0, minAvailRamMib: 4000,
    pagefileGrowthMib: 0,
    ...rest,
  };
};

test('optimize: page-ins alone do not exclude', () => {
  // slow load, very slow first requests and a huge hard-fault rate (lazy mmap page-ins) are not exclusion reasons
  const c = O.classify(res({ loadMs: 400000, evalMs: 90000, reviewMs: 120000, hardFaultsPerSec: 90000 }));
  assert.deepStrictEqual(c, { excluded: false, reasons: [] });
});

test('optimize: low RAM in ≥50% samples excludes', () => {
  assert.deepStrictEqual(O.classify(res({ sampleCount: 100, lowRamCount: 50, minAvailRamMib: 1500 })).reasons, ['low-ram']);
  assert.strictEqual(O.classify(res({ sampleCount: 100, lowRamCount: 49 })).excluded, false);
  // raw samples array works too (< 2048 MiB is low)
  const samples = [{ availRamMib: 1000 }, { availRamMib: 5000 }, { availRamMib: 1900 }, { availRamMib: 6000 }];
  assert.strictEqual(O.classify(res({ samples, sampleCount: undefined, lowRamCount: undefined })).excluded, true);
});

test('optimize: pagefile growth >512MB excludes', () => {
  assert.deepStrictEqual(O.classify(res({ pagefileGrowthMib: 513 })).reasons, ['pagefile-growth']);
  assert.strictEqual(O.classify(res({ pagefileGrowthMib: 512 })).excluded, false);
  assert.strictEqual(O.classify(res({ pagefileGrowthMib: null })).excluded, false); // unmeasurable is recorded, not guessed
});

test('optimize: 16K preferred over faster 8K', () => {
  const slow16 = res({ candidate: { id: 'a', ctx: 16384 }, perRequestCtx: 16384, reviewMs: 50000 });
  const fast8 = res({ candidate: { id: 'b', ctx: 8192 }, perRequestCtx: 8192, reviewMs: 5000 });
  const r = O.selectRecommended([fast8, slow16]);
  assert.strictEqual(r.tier, '16K');
  assert.strictEqual(r.candidate.id, 'a');
  assert.deepStrictEqual(r.unmetTargets, ['review-latency']); // 50 s > 45 s target but under the 55 s service timeout; context still wins
});

test('optimize: 8K selected when no 16K passes → tier 8K', () => {
  const bad16 = res({ candidate: { id: 'a', ctx: 16384 }, perRequestCtx: 16384, pagefileGrowthMib: 900 });
  const a = res({ candidate: { id: 'b', ctx: 8192 }, perRequestCtx: 8192, reviewMs: 30000 });
  const b = res({ candidate: { id: 'c', ctx: 8192 }, perRequestCtx: 8192, reviewMs: 20000 });
  const r = O.selectRecommended([bad16, a, b]);
  assert.strictEqual(r.tier, '8K');
  assert.strictEqual(r.candidate.id, 'c'); // lower review latency wins within a tier
  assert.deepStrictEqual(r.unmetTargets, []);
});

test('optimize: none passes → NONE', () => {
  const r = O.selectRecommended([res({ loadFailed: true }), res({ evalValid: false }), res({ candidate: { ctx: 4096 }, perRequestCtx: 4096 })]);
  assert.strictEqual(r.tier, 'NONE');
  assert.strictEqual(r.candidate, null);
  assert.deepStrictEqual(O.selectRecommended([]).tier, 'NONE');
});

test('optimize: stage1 personal = 3 ctx × 2 kv = 6 candidates', () => {
  const c = O.buildStage1(personal);
  assert.strictEqual(c.length, 6);
  assert.deepStrictEqual([...new Set(c.map((x) => x.ctx))].sort((a, b) => a - b), [4096, 8192, 16384]);
  assert.deepStrictEqual([...new Set(c.map((x) => x.kv))].sort(), ['f16', 'q8_0']);
  assert.strictEqual(new Set(c.map((x) => x.id)).size, 6);
  assert.ok(c.every((x) => x.ub === 512 && x.parallel === 1 && x.nCpuMoe === null)); // everything else = profile default
});

test('optimize: quick stage1 = 3', () => {
  const c = O.buildStage1(personal, { quick: true });
  assert.strictEqual(c.length, 3);
  assert.ok(c.every((x) => x.kv === 'q8_0'));
  assert.deepStrictEqual(O.buildStage2([res()], personal, { quick: true }), []); // quick skips stage 2
});

test('optimize: perRequestCtx decides the tier (16K ctx with np 2 is not 16K tier)', () => {
  assert.strictEqual(O.tierOf(res({ candidate: { ctx: 16384, parallel: 2 }, perRequestCtx: 8192 })), '8K');
  assert.strictEqual(O.tierOf(res({ perRequestCtx: 16384 })), '16K');
  assert.strictEqual(O.tierOf(res({ perRequestCtx: 4096 })), null);
  assert.strictEqual(O.tierOf(res({ perRequestCtx: null })), null); // never guessed from candidate.ctx
  const np2 = res({ candidate: { id: 'np2', ctx: 16384, parallel: 2 }, perRequestCtx: 8192, reviewMs: 1000 });
  const np1_8k = res({ candidate: { id: 'np1', ctx: 8192, parallel: 1 }, perRequestCtx: 8192, reviewMs: 2000 });
  const r = O.selectRecommended([np2, np1_8k]);
  assert.strictEqual(r.tier, '8K');
  assert.strictEqual(r.candidate.id, 'np2');
  assert.strictEqual(r.perRequestCtx, 8192);
});

test('optimize: 413 on review → excluded context-too-small-for-review (not a crash)', () => {
  const c = O.classify(res({ reviewStatus: 413, reviewValid: false }));
  assert.deepStrictEqual(c, { excluded: true, reasons: ['context-too-small-for-review'] });
  assert.deepStrictEqual(O.classify(res({ reviewStatus: 500, reviewValid: false })).reasons, ['json-invalid']);
  assert.deepStrictEqual(O.classify(res({ evalStatus: 200, evalValid: false })).reasons, ['json-invalid']);
  assert.deepStrictEqual(O.classify(res({ loadFailed: true })).reasons, ['load-failed']);
});

test('optimize: stage2 varies ub / nCpuMoe / parallel on the top 2 passing', () => {
  const t1 = res({ candidate: { id: 't1', ctx: 16384, kv: 'q8_0', ub: 512, nCpuMoe: null, parallel: 1 }, reviewMs: 30000 });
  const t2 = res({ candidate: { id: 't2', ctx: 8192, kv: 'q8_0', ub: 512, nCpuMoe: null, parallel: 1 }, perRequestCtx: 8192, reviewMs: 10000 });
  const t3 = res({ candidate: { id: 't3', ctx: 4096, kv: 'f16', ub: 512, nCpuMoe: null, parallel: 1 }, perRequestCtx: 4096 });
  const c = O.buildStage2([t3, t2, t1], personal);
  const bases = new Set(c.map((x) => `${x.ctx}-${x.kv}`));
  assert.deepStrictEqual([...bases].sort(), ['16384-q8_0', '8192-q8_0']);
  // per base: ub {256,1024} + nCpuMoe {8,16,24} + parallel {2} = 6 variants, one axis at a time
  assert.strictEqual(c.length, 12);
  assert.strictEqual(new Set(c.map((x) => x.id)).size, 12);
  assert.ok(c.every((x) => x.stage === 2));
  assert.ok(c.some((x) => x.ctx === 16384 && x.parallel === 2 && x.ub === 512 && x.nCpuMoe === null));
});

test('optimize: candidate override carries every launch field (nulls explicit)', () => {
  const [c] = O.buildStage1(personal);
  assert.deepStrictEqual(O.candidateOverride(c), { ctx: c.ctx, ctk: c.kv, ctv: c.kv, ub: 512, nCpuMoe: null, parallel: 1 });
});

test('optimize: run ids, state resume and atomic append', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-'));
  try {
    const a = O.createRun(dir, { runId: '20260101-000000', modelFile: 'm.gguf', quick: true });
    assert.ok(fs.existsSync(a.file));
    O.appendResult(a.file, { candidate: { id: 'c1' }, ...res() });
    const st = JSON.parse(fs.readFileSync(a.file, 'utf8'));
    assert.strictEqual(st.results.length, 1);
    assert.deepStrictEqual(st.results[0].classification, { excluded: false, reasons: [] });
    assert.deepStrictEqual(fs.readdirSync(dir).filter((f) => f.includes('.tmp')), []);
    const b = O.createRun(dir, { runId: '20260102-000000-small', modelFile: 's.gguf', suffix: 'small' });
    O.finishRun(a.file, { truncated: false });
    assert.strictEqual(O.findUnfinishedRun(dir, ''), null); // a finished; b has a suffix
    assert.strictEqual(O.findUnfinishedRun(dir, 'small').runId, '20260102-000000-small');
    assert.ok(b.file);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('mem-sampler: parse and background loop', async () => {
  assert.deepStrictEqual(parseSample('{"a":2097152,"p":300,"v":"1024"}'), { availRamMib: 2048, pagefileUsedMib: 300, vramUsedMib: 1024 });
  assert.deepStrictEqual(parseSample('{"a":1024,"p":null,"v":null}'), { availRamMib: 1, pagefileUsedMib: null, vramUsedMib: null });
  let n = 0;
  const s = startSampler(5, { sample: async () => ({ availRamMib: 100 + n++, pagefileUsedMib: 1, vramUsedMib: 2 }) });
  await new Promise((r) => setTimeout(r, 60));
  const out = await s.stop();
  assert.ok(out.samples.length >= 3);
  assert.strictEqual(out.intervalMs, 5);
});

test('optimize: gateway 504 / client abort → timeout (not json-invalid)', () => {
  assert.deepStrictEqual(O.classify(res({ reviewStatus: 504, reviewValid: false })).reasons, ['timeout']);
  assert.deepStrictEqual(O.classify(res({ evalStatus: null, evalValid: false, evalError: 'TimeoutError' })).reasons, ['timeout']);
  assert.deepStrictEqual(O.classify(res({ evalStatus: 504, evalValid: false, reviewStatus: 500, reviewValid: false })).reasons, ['timeout', 'json-invalid']);
});

test('optimize: latency over the production service timeout is reported, not excluded', () => {
  const r = O.selectRecommended([res({ evalMs: 31000, reviewMs: 80000 })]);
  assert.strictEqual(r.tier, '16K');
  assert.deepStrictEqual(r.unmetTargets, ['evaluation-latency', 'review-latency', 'evaluation-exceeds-service-timeout', 'review-exceeds-service-timeout']);
});

test('optimize: too few RAM samples → memory-unmeasured (rule must not fail open)', () => {
  assert.deepStrictEqual(O.classify(res({ windowMs: 100000, sampleCount: 49, lowRamCount: 0 })).reasons, ['memory-unmeasured']);
  assert.strictEqual(O.classify(res({ windowMs: 100000, sampleCount: 50 })).excluded, false);
  assert.deepStrictEqual(O.classify(res({ sampleCount: 0, lowRamCount: 0 })).reasons, ['memory-unmeasured']);
});

test('optimize: aborted (budget) results are ignored by selection and stage2, so resume re-measures them', () => {
  const abortedBest = res({ candidate: { id: 'ab', ctx: 16384 }, aborted: true, reviewMs: 1 });
  const good8 = res({ candidate: { id: 'g8', ctx: 8192 }, perRequestCtx: 8192 });
  assert.deepStrictEqual(O.classify(abortedBest), { excluded: true, reasons: ['aborted'] });
  assert.strictEqual(O.selectRecommended([abortedBest, good8]).candidate.id, 'g8');
  assert.ok(O.buildStage2([abortedBest], personal).length === 0);
});

function tmpEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'optcli-'));
  const model = path.join(dir, 'm.gguf');
  fs.writeFileSync(model, 'abc');
  const cfg = path.join(dir, 'local.json');
  fs.writeFileSync(cfg, JSON.stringify({
    version: 1, dataDir: dir, profile: 'personal-rtx3070-8g', llamaServerPath: 'C:\\x\\llama-server.exe', modelPath: model, servicePorts: { llama: 9931, gateway: 8081 },
  }));
  return { dir, model, cfg, state: path.join(dir, 'state') };
}
const cli = (args, input) => require('node:child_process').spawnSync(process.execPath, [path.join(__dirname, '..', '..', 'deploy', 'lib', 'optimize.js'), ...args], { encoding: 'utf8', input });

test('optimize: plan re-offers aborted candidates', () => {
  const e = tmpEnv();
  try {
    const b = JSON.parse(cli(['begin', '--config', e.cfg, '--model-path', e.model, '--state-dir', e.state, '--run-id', 'r1', '--llama-build', '13171']).stdout);
    const ids = JSON.parse(cli(['plan', '--config', e.cfg, '--state', b.file, '--stage', '1']).stdout).candidates.map((c) => c.id);
    assert.strictEqual(ids.length, 6);
    O.appendResult(b.file, res({ candidate: { id: ids[0] } }));
    O.appendResult(b.file, res({ candidate: { id: ids[1] }, aborted: true }));
    const left = JSON.parse(cli(['plan', '--config', e.cfg, '--state', b.file, '--stage', '1']).stdout).candidates.map((c) => c.id);
    assert.deepStrictEqual(left, ids.slice(1));
  } finally { fs.rmSync(e.dir, { recursive: true, force: true }); }
});

test('optimize: resume refuses a run measured with another model / build / grid', () => {
  const e = tmpEnv();
  try {
    const begin = (extra, model = e.model) => JSON.parse(cli(['begin', '--config', e.cfg, '--model-path', model, '--state-dir', e.state, '--run-id', extra.id, '--llama-build', extra.build || '13171', ...(extra.resume ? ['--resume'] : [])]).stdout);
    const a = begin({ id: 'r1' });
    assert.strictEqual(begin({ id: 'r2', resume: true }).resumed, true);
    assert.strictEqual(begin({ id: 'r3', resume: true }).runId, 'r1');
    const other = path.join(e.dir, 'other.gguf');
    fs.writeFileSync(other, 'abcdef');
    const m = begin({ id: 'r4', resume: true }, other);
    assert.strictEqual(m.resumed, false);
    assert.deepStrictEqual(m.resumeRejected, { runId: 'r1', mismatch: ['modelFile', 'modelSize'] });
    const b = begin({ id: 'r5', resume: true, build: '99999' }, other); // latest unfinished is r4 (other model)
    assert.deepStrictEqual(b.resumeRejected.mismatch, ['llamaBuild']);
    assert.ok(a.file);
    assert.deepStrictEqual(O.resumeMismatch({ modelFile: 'x', gridHash: 'a' }, { modelFile: 'x', gridHash: 'b' }), ['gridHash']);
  } finally { fs.rmSync(e.dir, { recursive: true, force: true }); }
});

test('optimize: recommendation lists what was not measured', () => {
  const rec = O.buildRecommendation({ runId: 'r', modelFile: 'm' }, O.selectRecommended([res()]));
  assert.deepStrictEqual(rec.notMeasured, ['keyword-latency', 'commit-charge']);
});

// M5 / I4: the recommendation carries the measured load time (05-start wait) and the GPU state at the start of the run.
test('optimize: recommendation records loadMs of the pick and gpuAtStart', () => {
  const rec = O.buildRecommendation(
    { runId: 'r', modelFile: 'm', gpuAtStart: { freeVramMib: 7400, minFreeVramMib: 7000, at: 't' } },
    O.selectRecommended([res({ loadMs: 95000 })]),
  );
  assert.strictEqual(rec.loadMs, 95000);
  assert.deepStrictEqual(rec.gpuAtStart, { freeVramMib: 7400, minFreeVramMib: 7000, at: 't' });
  const none = O.buildRecommendation({ runId: 'r', modelFile: 'm' }, O.selectRecommended([]));
  assert.strictEqual(none.loadMs, null);
  assert.strictEqual(none.gpuAtStart, null);
});

test('optimize: cli begin records the free VRAM seen at start (also on resume)', () => {
  const { spawnSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ntis-opt-gpu-'));
  try {
    const model = path.join(dir, 'm.gguf');
    fs.writeFileSync(model, 'x');
    const cfgFile = path.join(dir, 'local.json');
    fs.writeFileSync(cfgFile, JSON.stringify({ version: 1, dataDir: dir, profile: 'personal-rtx3070-8g', llamaServerPath: 'C:\\x\\llama-server.exe', modelPath: model, servicePorts: { llama: 9931, gateway: 8081 } }));
    const js = path.join(__dirname, '..', '..', 'deploy', 'lib', 'optimize.js');
    const begin = (extra) => JSON.parse(spawnSync(process.execPath, [js, 'begin', '--config', cfgFile, '--model-path', model, '--state-dir', dir, '--run-id', 'r1', ...extra], { encoding: 'utf8' }).stdout);
    const b = begin(['--free-vram-mib', '7400', '--min-free-vram-mib', '7000']);
    assert.deepStrictEqual({ ...O.readState(b.file).gpuAtStart, at: undefined }, { freeVramMib: 7400, minFreeVramMib: 7000, at: undefined });
    const r = begin(['--resume', '--free-vram-mib', 'null', '--min-free-vram-mib', '6000']);
    assert.strictEqual(r.resumed, true);
    assert.strictEqual(O.readState(r.file).gpuAtStart.freeVramMib, null);
    assert.strictEqual(O.readState(r.file).gpuAtStart.minFreeVramMib, 6000);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

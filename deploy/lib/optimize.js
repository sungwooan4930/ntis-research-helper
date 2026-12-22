'use strict';
// 03-optimize logic: candidate grid, exclusion rules, recommendation, resumable run state, and the
// measuring client. 03-optimize.ps1 owns process lifecycle (llama/Gateway start and stop) and calls the
// subcommands at the bottom (plan | begin | measure | record | truncate | select | apply).
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const path = require('node:path');
const { sampleReviewText } = require('../../lib/review');

// ---- policy constants (spec 5.3 / 5.5 / 5.10) ----
const LOW_RAM_MIB = 2048;          // available RAM below this counts as a low sample
const LOW_RAM_FRACTION = 0.5;      // excluded when >= 50% of window samples are low
const PAGEFILE_GROWTH_MAX_MIB = 512;
const TARGETS = Object.freeze({ evaluationMs: 30000, reviewMs: 45000 }); // plan v1 latency targets
const SERVICE_TIMEOUT_MS = Object.freeze({ evaluation: 30000, review: 55000 }); // Gateway per-task timeouts in production
const TIER_CTX = Object.freeze({ '16K': 16384, '8K': 8192 });
const TIER_RANK = { '16K': 2, '8K': 1 };

const nullable = (v) => (v === undefined ? null : v);

function candidateId(c) {
  const moe = c.nCpuMoe === null || c.nCpuMoe === undefined ? 'moeAuto' : `moe${c.nCpuMoe}`;
  const np = c.parallel === null || c.parallel === undefined ? 'npAuto' : `np${c.parallel}`;
  return `c${c.ctx}-${c.kv}-ub${c.ub}-${moe}-${np}`;
}

function makeCandidate(stage, f) {
  const c = { stage, ctx: f.ctx, kv: f.kv, ub: f.ub, nCpuMoe: nullable(f.nCpuMoe), parallel: nullable(f.parallel) };
  return { id: candidateId(c), ...c };
}

function gridOf(profile) {
  const g = profile.grid || {};
  return {
    ctx: g.ctx && g.ctx.length ? g.ctx : [profile.ctx],
    kv: g.kv && g.kv.length ? g.kv : [profile.ctk],
    ub: g.ub && g.ub.length ? g.ub : [profile.ub],
    nCpuMoe: g.nCpuMoe && g.nCpuMoe.length ? g.nCpuMoe : [null],
    parallel: g.parallel && g.parallel.length ? g.parallel : [nullable(profile.parallel)],
  };
}

// Stage 1: load feasibility = ctx x kv, everything else at the profile default (--fit default, no n-cpu-moe).
// quick: q8_0 only (first kv in the grid if q8_0 is absent).
function buildStage1(profile, { quick = false } = {}) {
  const g = gridOf(profile);
  const kvs = quick ? [g.kv.includes('q8_0') ? 'q8_0' : g.kv[0]] : g.kv;
  const out = [];
  for (const ctx of g.ctx) {
    for (const kv of kvs) out.push(makeCandidate(1, { ctx, kv, ub: profile.ub, nCpuMoe: null, parallel: nullable(profile.parallel) }));
  }
  return out;
}

// ---- classification ----
function lowRamStats(r) {
  if (Array.isArray(r.samples) && r.samples.length) {
    const vals = r.samples.map((s) => s.availRamMib).filter((v) => Number.isFinite(v));
    return { count: vals.length, low: vals.filter((v) => v < LOW_RAM_MIB).length };
  }
  return { count: r.sampleCount || 0, low: r.lowRamCount || 0 };
}

// Exclusion rules (exactly): load failure/OOM, low RAM in >=50% of window samples, pagefile growth > 512 MiB,
// invalid JSON (evaluation or review). Page-in speed / slow first requests are NOT a reason (Engram lazy mmap).
// A review/evaluation 413 (Gateway budget) is a context-size finding, not a crash.
const isTimeout = (status, error) => status === 504 || ((status === null || status === undefined) && /timeout|abort/i.test(String(error || '')));

function classify(r) {
  const reasons = [];
  if (r.aborted) return { excluded: true, reasons: ['aborted'] }; // interrupted by the run budget: not a result, re-measured on resume
  if (r.loadFailed) return { excluded: true, reasons: ['load-failed'] };
  if (r.crashedDuringMeasure) reasons.push('oom-or-crash');
  const ram = lowRamStats(r);
  // The rule must not fail open: too few RAM samples for the window means the rule could not be evaluated.
  const expected = Number.isFinite(r.windowMs) ? r.windowMs / 1000 : null;
  if (ram.count === 0 || (expected !== null && ram.count < expected * 0.5)) reasons.push('memory-unmeasured');
  else if (ram.low / ram.count >= LOW_RAM_FRACTION) reasons.push('low-ram');
  if (Number.isFinite(r.pagefileGrowthMib) && r.pagefileGrowthMib > PAGEFILE_GROWTH_MAX_MIB) reasons.push('pagefile-growth');
  let invalid = false;
  let timedOut = false;
  if (r.evalStatus === 413) reasons.push('context-too-small-for-evaluation');
  else if (isTimeout(r.evalStatus, r.evalError)) timedOut = true;
  else if (r.evalStatus !== 200 || !r.evalValid) invalid = true;
  if (r.reviewStatus === 413) reasons.push('context-too-small-for-review');
  else if (isTimeout(r.reviewStatus, r.reviewError)) timedOut = true;
  else if (r.reviewStatus !== 200 || !r.reviewValid) invalid = true;
  if (timedOut) reasons.push('timeout');
  if (invalid) reasons.push('json-invalid');
  if (!Number.isFinite(r.perRequestCtx) && !reasons.length) reasons.push('per-request-ctx-unknown');
  return { excluded: reasons.length > 0, reasons };
}

// Tier is decided by the per-request context the Gateway reports (/health nCtx), never by the -c value:
// a 16K pool shared by 2 slots gives 8K per request.
function tierOf(r) {
  const n = r.perRequestCtx;
  if (!Number.isFinite(n)) return null;
  if (n >= TIER_CTX['16K']) return '16K';
  if (n >= TIER_CTX['8K']) return '8K';
  return null;
}

const passes = (r) => !classify(r).excluded;
const rankKey = (r) => [TIER_RANK[tierOf(r)] || 0, Number.isFinite(r.reviewMs) ? r.reviewMs : Infinity, Number.isFinite(r.evalMs) ? r.evalMs : Infinity];
function byRank(a, b) {
  const ka = rankKey(a);
  const kb = rankKey(b);
  if (ka[0] !== kb[0]) return kb[0] - ka[0];
  if (ka[1] !== kb[1]) return ka[1] - kb[1];
  return ka[2] - kb[2];
}

// Stage 2: the top 2 passing (tiered) stage-1 results get one-axis-at-a-time ub / nCpuMoe / parallel variants.
function buildStage2(passed, profile, { quick = false } = {}) {
  if (quick) return [];
  const g = gridOf(profile);
  const top = passed.filter((r) => !r.aborted && passes(r) && tierOf(r)).sort(byRank).slice(0, 2);
  const seen = new Set(passed.filter((r) => !r.aborted).map((r) => r.candidate.id));
  const out = [];
  const add = (base, change) => {
    const c = makeCandidate(2, { ...base, ...change });
    if (!seen.has(c.id)) { seen.add(c.id); out.push(c); }
  };
  for (const r of top) {
    const b = r.candidate;
    for (const ub of g.ub) if (ub !== b.ub) add(b, { ub });
    for (const n of g.nCpuMoe) if (n !== nullable(b.nCpuMoe)) add(b, { nCpuMoe: n });
    for (const p of g.parallel) if (p !== nullable(b.parallel)) add(b, { parallel: p });
  }
  return out;
}

function unmetTargets(r) {
  const u = [];
  if (!(r.evalMs <= TARGETS.evaluationMs)) u.push('evaluation-latency');
  if (!(r.reviewMs <= TARGETS.reviewMs)) u.push('review-latency');
  // Production Gateway aborts evaluation at 30 s / review at 55 s (the measurement ran with a longer limit):
  if (r.evalMs > SERVICE_TIMEOUT_MS.evaluation) u.push('evaluation-exceeds-service-timeout');
  if (r.reviewMs > SERVICE_TIMEOUT_MS.review) u.push('review-exceeds-service-timeout');
  return u;
}

// 16K tier first (lowest review latency), else 8K, else NONE. Context outranks latency; unmet targets are reported.
function selectRecommended(results) {
  const ok = (results || []).filter((r) => !r.aborted).filter(passes).filter((r) => tierOf(r));
  for (const tier of ['16K', '8K']) {
    const pool = ok.filter((r) => tierOf(r) === tier).sort(byRank);
    if (pool.length) {
      const best = pool[0];
      return { candidate: best.candidate, tier, unmetTargets: unmetTargets(best), perRequestCtx: best.perRequestCtx, loadMs: Number.isFinite(best.loadMs) ? best.loadMs : null };
    }
  }
  return { candidate: null, tier: 'NONE', unmetTargets: ['no-candidate-passed'], perRequestCtx: null, loadMs: null };
}

// Fields llama-args --override accepts. Nulls are explicit so a local.json override cannot leak into a candidate.
function candidateOverride(c) {
  return { ctx: c.ctx, ctk: c.kv, ctv: c.kv, ub: c.ub, nCpuMoe: nullable(c.nCpuMoe), parallel: nullable(c.parallel) };
}

// ---- run state (atomic) ----
function writeJsonAtomic(file, obj) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  let err;
  for (let i = 0; i < 5; i++) {
    try { fs.renameSync(tmp, file); return; } catch (e) { err = e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100); }
  }
  try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  throw err;
}
const readState = (file) => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
const stateFile = (dir, runId) => path.join(dir, `optimize-${runId}.json`);

function createRun(dir, meta) {
  const file = stateFile(dir, meta.runId);
  const state = { startedAt: new Date().toISOString(), updatedAt: null, finishedAt: null, truncated: false, suffix: '', ...meta, results: [] };
  writeJsonAtomic(file, state);
  return { file, state };
}

function appendResult(file, result) {
  const st = readState(file);
  const full = { ...result, classification: classify(result), measuredAt: new Date().toISOString() };
  st.results = st.results.filter((r) => r.candidate.id !== result.candidate.id).concat([full]);
  st.updatedAt = full.measuredAt;
  writeJsonAtomic(file, st);
  return full;
}

function updateRun(file, patch) {
  const st = readState(file);
  Object.assign(st, patch, { updatedAt: new Date().toISOString() });
  writeJsonAtomic(file, st);
  return st;
}
const finishRun = (file, extra = {}) => updateRun(file, { finishedAt: new Date().toISOString(), truncated: false, ...extra });

// Identity of what was measured. A run may only be resumed when all of it matches (same model file, profile, grid, build).
function gridHash(profile) { return crypto.createHash('sha1').update(JSON.stringify(gridOf(profile))).digest('hex').slice(0, 12); }
function resumeMismatch(state, ident) {
  const out = [];
  for (const k of ['modelFile', 'modelSize', 'profile', 'gridHash', 'llamaBuild']) {
    if ((state[k] === undefined ? null : state[k]) !== (ident[k] === undefined ? null : ident[k])) out.push(k);
  }
  return out;
}

// Latest unfinished run of the same model family (suffix '' = service model). A truncated run stays unfinished.
function findUnfinishedRun(dir, suffix = '') {
  let names = [];
  try { names = fs.readdirSync(dir).filter((f) => /^optimize-.+\.json$/.test(f)); } catch { return null; }
  const runs = [];
  for (const f of names) {
    try {
      const st = readState(path.join(dir, f));
      if (!st.finishedAt && (st.suffix || '') === suffix) runs.push({ ...st, file: path.join(dir, f) });
    } catch { /* skip unreadable */ }
  }
  runs.sort((a, b) => String(b.runId).localeCompare(String(a.runId)));
  return runs[0] || null;
}

// ---- measuring client (Gateway) ----
async function gatewayCall(port, key, task, text, timeoutMs) {
  const t0 = performance.now();
  const out = { status: null, valid: false, totalMs: null, firstTokenMs: null };
  try {
    const res = await fetch(`http://127.0.0.1:${port}/v1/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({ requestId: `opt-${task}-${Date.now()}`, task, input: { text }, schemaVersion: '1' }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    out.status = res.status;
    const j = await res.json().catch(() => null);
    out.totalMs = Math.round(performance.now() - t0);
    out.valid = res.status === 200 && !!(j && j.result && typeof j.result === 'object');
  } catch (e) {
    out.totalMs = Math.round(performance.now() - t0);
    out.error = (e && e.name) || 'error';
  }
  return out;
}

async function fetchPerRequestCtx(port, key) {
  for (let i = 0; i < 8; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(5000) });
      const j = await res.json();
      if (Number.isInteger(j.nCtx) && j.nCtx > 0) return j.nCtx;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return null;
}

function summarizeSamples(samples, pagefileBefore, ramSamples) {
  const ram = (ramSamples || samples.map((s) => s.availRamMib)).filter(Number.isFinite);
  const vram = samples.map((s) => s.vramUsedMib).filter(Number.isFinite);
  const pf = samples.map((s) => s.pagefileUsedMib).filter(Number.isFinite);
  const maxPf = pf.length ? Math.max(...pf) : null;
  return {
    sampleCount: ram.length,
    lowRamCount: ram.filter((v) => v < LOW_RAM_MIB).length,
    minAvailRamMib: ram.length ? Math.min(...ram) : null,
    peakVramMib: vram.length ? Math.max(...vram) : null,
    maxPagefileUsedMib: maxPf,
    pagefileUsedBeforeMib: Number.isFinite(pagefileBefore) ? pagefileBefore : null,
    pagefileGrowthMib: maxPf !== null && Number.isFinite(pagefileBefore) ? Math.max(0, maxPf - pagefileBefore) : null,
  };
}

function loadFixtures(root) {
  const dir = path.join(root, 'test', 'fixtures', 'proposals');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.txt')).sort();
  if (files.length < 2) throw new Error('fixtures missing: test/fixtures/proposals');
  return files.map((f) => fs.readFileSync(path.join(dir, f), 'utf8').trim());
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

// One evaluation + one review through the Gateway, with memory sampled over the whole window.
// The Gateway is non-streaming, so only the total latency is available (firstTokenMs stays null).
async function measure(o) {
  const { startSampler } = require('./mem-sampler');
  const key = fs.readFileSync(path.join(o.secretsDir, 'gateway-api-key.txt'), 'utf8').trim();
  const fx = loadFixtures(path.resolve(__dirname, '..', '..'));
  const perRequestCtx = await fetchPerRequestCtx(o.gatewayPort, key);
  // PS spawn: pagefile + VRAM only. Available RAM is read in-process (os.freemem) once per second.
  const ramSamples = [];
  const tick = () => ramSamples.push(Math.round(os.freemem() / 1048576));
  tick();
  const ramTimer = setInterval(tick, 1000);
  const sampler = startSampler(o.intervalMs);
  const w0 = Date.now();
  let ev; let rv; let warm; let win;
  try {
    // Unmeasured warm-up evaluation (page-ins of a cold lazy-mmap model) inside the sampling window.
    warm = await gatewayCall(o.gatewayPort, key, 'evaluation', fx[2 % fx.length], o.requestTimeoutMs);
    ev = await gatewayCall(o.gatewayPort, key, 'evaluation', fx[0], o.requestTimeoutMs);
    rv = await gatewayCall(o.gatewayPort, key, 'review', sampleReviewText(fx[1]), o.requestTimeoutMs);
  } finally {
    clearInterval(ramTimer);
    win = await sampler.stop();
  }
  tick();
  const windowMs = Date.now() - w0;
  const crashed = Number.isInteger(o.llamaPid) ? !alive(o.llamaPid) : false;
  return {
    candidate: o.candidate,
    perRequestCtx,
    loadFailed: false,
    loadMs: o.loadMs,
    warmupStatus: warm.status,
    evalStatus: ev.status, evalValid: ev.valid, evalMs: ev.totalMs, evalError: ev.error || null, evalFirstTokenMs: ev.firstTokenMs,
    reviewStatus: rv.status, reviewValid: rv.valid, reviewMs: rv.totalMs, reviewError: rv.error || null, reviewFirstTokenMs: rv.firstTokenMs,
    windowMs,
    crashedDuringMeasure: crashed,
    samplerIntervalMs: win.intervalMs,
    samplerErrors: win.errors,
    ...summarizeSamples(win.samples, o.pagefileBefore, ramSamples),
  };
}

// ---- recommended-config.json / apply ----
function buildRecommendation(state, rec) {
  return {
    candidate: rec.candidate,
    tier: rec.tier,
    unmetTargets: rec.unmetTargets,
    perRequestCtx: rec.perRequestCtx,
    // model load time of the recommended candidate: 05-start waits max(180, 2 x this) for llama /health (M5)
    loadMs: rec.loadMs === undefined ? null : rec.loadMs,
    // free VRAM 03-optimize saw before its first load, and the yield threshold in force (I4: evidence for minFreeVramMib)
    gpuAtStart: state.gpuAtStart === undefined ? null : state.gpuAtStart,
    measuredAt: new Date().toISOString(),
    runId: state.runId,
    llamaBuild: nullable(state.llamaBuild),
    modelFile: state.modelFile,
    truncated: !!state.truncated,
    notMeasured: ['keyword-latency', 'commit-charge'],
  };
}

// New local.json text with the candidate's launch fields merged into overrides (other keys/overrides preserved).
function applyOverridesText(localJsonText, candidate) {
  const cfg = JSON.parse(localJsonText.replace(/^﻿/, ''));
  cfg.overrides = { ...(cfg.overrides || {}), ...candidateOverride(candidate) };
  return `${JSON.stringify(cfg, null, 2)}\r\n`;
}

// ---- CLI for 03-optimize.ps1 (JSON on stdout, errors on stderr) ----
function parseFlags(argv) {
  const f = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const k = argv[i].slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) f[k] = true; else { f[k] = next; i++; }
  }
  return f;
}
const readStdin = () => fs.readFileSync(0, 'utf8').replace(/^﻿/, '');
const int = (v) => (v === undefined || v === true ? undefined : parseInt(v, 10));

async function cli(argv) {
  const [cmd, ...rest] = argv;
  const f = parseFlags(rest);
  const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
  const { loadLocalConfig, loadProfile } = require('./config');
  switch (cmd) {
    case 'plan': { // --config C --state S --stage 1|2 [--quick]  -> {candidates (not yet measured)}
      const profile = loadProfile(loadLocalConfig(f.config).profile);
      const st = readState(f.state);
      const stage = int(f.stage);
      const all = stage === 1
        ? buildStage1(profile, { quick: !!f.quick })
        : buildStage2(st.results.filter((r) => r.candidate.stage === 1 && !r.aborted), profile, { quick: !!f.quick });
      const done = new Set(st.results.filter((r) => !r.aborted).map((r) => r.candidate.id));
      return out({ candidates: all.filter((c) => !done.has(c.id)), total: all.length });
    }
    case 'begin': { // --config C --model-path M --state-dir D --run-id R [--suffix S] [--quick] [--llama-build B] [--resume]
      //              [--free-vram-mib N|null] [--min-free-vram-mib N]  (GPU state seen at this start, recorded for the report)
      const suffix = typeof f.suffix === 'string' ? f.suffix : '';
      const gpuAtStart = f['min-free-vram-mib'] === undefined ? null : {
        freeVramMib: f['free-vram-mib'] === undefined || f['free-vram-mib'] === 'null' ? null : int(f['free-vram-mib']),
        minFreeVramMib: int(f['min-free-vram-mib']),
        at: new Date().toISOString(),
      };
      const cfg = loadLocalConfig(f.config);
      const ident = {
        modelFile: path.basename(f['model-path']), modelSize: fs.statSync(f['model-path']).size,
        profile: cfg.profile, gridHash: gridHash(loadProfile(cfg.profile)), llamaBuild: int(f['llama-build']) ?? null,
      };
      let rejected = null;
      if (f.resume) {
        const ex = findUnfinishedRun(f['state-dir'], suffix);
        if (ex) {
          const why = resumeMismatch(ex, ident);
          if (!why.length) {
            updateRun(ex.file, gpuAtStart ? { truncated: false, gpuAtStart } : { truncated: false });
            return out({ runId: ex.runId, file: ex.file, resumed: true, measured: ex.results.filter((r) => !r.aborted).length, quick: !!ex.quick });
          }
          rejected = { runId: ex.runId, mismatch: why };
        }
      }
      const { file } = createRun(f['state-dir'], {
        runId: f['run-id'], suffix, quick: !!f.quick, ...ident, samplerIntervalMs: int(f['interval-ms']) || null, gpuAtStart,
      });
      return out({ runId: f['run-id'], file, resumed: false, measured: 0, quick: !!f.quick, resumeRejected: rejected });
    }
    case 'interval': { // measure sampler spawn cost -> {intervalMs, spawnCostMs}
      const { chooseInterval } = require('./mem-sampler');
      return out(await chooseInterval());
    }
    case 'pagefile': { // current pagefile usage (MiB) before a llama launch
      const { sampleOnce } = require('./mem-sampler');
      return out(await sampleOnce());
    }
    case 'measure': {
      const r = await measure({
        gatewayPort: int(f['gateway-port']), secretsDir: f['secrets-dir'], candidate: JSON.parse(f.candidate),
        loadMs: int(f['load-ms']), pagefileBefore: f['pagefile-before'] === 'null' ? null : int(f['pagefile-before']),
        intervalMs: int(f['interval-ms']) || 1000, llamaPid: int(f['llama-pid']), requestTimeoutMs: (int(f['request-timeout-sec']) || 240) * 1000,
      });
      return out(r);
    }
    case 'record': { // --state S ; result JSON on stdin
      const full = appendResult(f.state, JSON.parse(readStdin()));
      return out({ id: full.candidate.id, ...full.classification });
    }
    case 'truncate': return out({ ok: !!updateRun(f.state, { truncated: true, truncatedReason: typeof f.reason === 'string' ? f.reason : null }) });
    case 'finish': return out({ ok: !!finishRun(f.state) });
    case 'select': { // --state S --out-dir D
      const st = readState(f.state);
      const rec = buildRecommendation(st, selectRecommended(st.results));
      fs.mkdirSync(f['out-dir'], { recursive: true });
      const file = path.join(f['out-dir'], 'recommended-config.json');
      writeJsonAtomic(file, rec);
      return out({ file, ...rec });
    }
    case 'model-config': { // --config-file C --model-path M --out O : copy of the config with another modelPath
      const cfg = JSON.parse(fs.readFileSync(f['config-file'], 'utf8').replace(/^\uFEFF/, ''));
      cfg.modelPath = f['model-path'];
      fs.writeFileSync(f.out, `${JSON.stringify(cfg, null, 2)}\r\n`, 'utf8');
      return out({ ok: true });
    }
    case 'apply': { // --config-file local.json --recommended recommended-config.json -> new local.json text
      const rec = JSON.parse(fs.readFileSync(f.recommended, 'utf8').replace(/^﻿/, ''));
      if (!rec.candidate) throw new Error('no candidate to apply');
      process.stdout.write(applyOverridesText(fs.readFileSync(f['config-file'], 'utf8'), rec.candidate));
      return undefined;
    }
    default:
      throw new Error('usage: optimize.js <plan|begin|interval|pagefile|measure|record|truncate|finish|select|model-config|apply>');
  }
}

module.exports = {
  LOW_RAM_MIB, LOW_RAM_FRACTION, PAGEFILE_GROWTH_MAX_MIB, TARGETS,
  candidateId, buildStage1, buildStage2, classify, tierOf, selectRecommended, candidateOverride, unmetTargets,
  createRun, appendResult, updateRun, finishRun, findUnfinishedRun, writeJsonAtomic, readState,
  gridHash, resumeMismatch, summarizeSamples, buildRecommendation, applyOverridesText, measure,
};

if (require.main === module) {
  cli(process.argv.slice(2)).catch((e) => { process.stderr.write(`${e.message}\n`); process.exit(1); });
}

'use strict';
// Release tags (vYYYYMMDD.n), update planning and the post-update accept/rollback decision.
// Pure functions: git and process handling live in deploy/windows/08-update.ps1.

const TAG_PATTERN = /^v\d{8}\.\d+$/;

function parseTag(t) {
  if (typeof t !== 'string' || !TAG_PATTERN.test(t)) return null;
  const [d, n] = t.slice(1).split('.');
  return { date: Number(d), n: Number(n) };
}

// <0 when a is older than b. Both must be valid tags.
function compareTags(a, b) {
  const x = parseTag(a);
  const y = parseTag(b);
  if (!x || !y) throw new Error(`not a release tag: ${!x ? a : b}`);
  return x.date !== y.date ? x.date - y.date : x.n - y.n;
}

function pickLatestVerifiedTag(tags) {
  let best = null;
  for (const t of Array.isArray(tags) ? tags : []) {
    if (!parseTag(t)) continue;
    if (best === null || compareTags(t, best) > 0) best = t;
  }
  return best;
}

// latestIsAncestor: for a checkout with no release tag on HEAD (e.g. a clone of main after the merge), whether the latest tag's
// commit is an ancestor of HEAD (08-update asks git: merge-base --is-ancestor). Then HEAD already contains that release and
// "updating" would check out OLDER code: never downgrade.
function planUpdate({ currentTag, latestTag, latestIsAncestor } = {}) {
  if (!parseTag(latestTag)) return 'NO_TAGS';
  if (parseTag(currentTag) && compareTags(currentTag, latestTag) >= 0) return 'UP_TO_DATE'; // never downgrade
  if (!parseTag(currentTag) && latestIsAncestor === true) return 'UP_TO_DATE'; // untagged HEAD already contains it
  return 'UPDATE';
}

// 08-update exit code for a plan that changes nothing: 10 = nothing to update (already up to date, or no release tag exists yet).
const NOTHING_TO_UPDATE_EXIT = 10;
function planExitCode(plan) {
  return plan === 'UP_TO_DATE' || plan === 'NO_TAGS' ? NOTHING_TO_UPDATE_EXIT : null;
}

// date = 'YYYYMMDD'. Returns the next free vYYYYMMDD.n.
function nextReleaseTag(tags, date) {
  if (!/^\d{8}$/.test(String(date))) throw new Error('date must be YYYYMMDD');
  let max = 0;
  for (const t of Array.isArray(tags) ? tags : []) {
    const p = parseTag(t);
    if (p && String(p.date) === String(date) && p.n > max) max = p.n;
  }
  return `v${date}.${max + 1}`;
}

// 07-test checks that must be exactly true for an update to be accepted.
const REQUIRED_CHECKS = ['gatewayAuth', 'unauthBlocked', 'outputValid'];
// qualityOk is a quality verdict (hanzi without the Korean LoRA), judged against the baseline instead of as a function check.
const QUALITY_CHECKS = new Set(['qualityOk']);

function count(c, key) {
  if (!c || typeof c !== 'object') return null;
  const total = Number(c.total);
  const v = Number(c[key]);
  if (!(total > 0) || !Number.isFinite(v)) return null;
  return { v, total };
}

// quality.gate with both tasks measured; null when missing, errored or truncated.
function gateOf(r) {
  const q = r && r.quality;
  if (!q || typeof q !== 'object' || q.error || q.truncated === true) return null;
  const g = q.gate;
  if (!g || typeof g !== 'object') return null;
  for (const t of ['evaluation', 'review']) if (!count(g[t], 'schemaOk')) return null;
  return g;
}

const sameFingerprint = (a, b) => Array.isArray(a) && Array.isArray(b) && JSON.stringify(a) === JSON.stringify(b);

// A baseline is comparable only when it was made the same way: same mode, model file, hardware profile and LoRA setup,
// and it carries a usable quality gate.
function baselineUsable(tests, baseline) {
  if (!tests || !baseline || typeof baseline !== 'object') return false;
  if (baseline.mode !== tests.mode || baseline.modelFile !== tests.modelFile || baseline.configProfile !== tests.configProfile) return false;
  if (!sameFingerprint(baseline.loraFingerprint, tests.loraFingerprint)) return false;
  return gateOf(baseline) !== null;
}

// Absolute schema floor per task: success >= ceil(29/30 * n) (6/6 at n=6).
const schemaFloor = (n) => Math.ceil((29 * n) / 30 - 1e-9);
// Quality counts against an update only when it is worse than the baseline by at least this many responses per task.
const REGRESSION_MARGIN = 2;

// {npmTestOk, tests (parsed test-results.json | null), baseline (earlier test-results.json | null)} -> {ok, reasons[]}
// Function checks gate. Schema success has an absolute floor. Hanzi and schema success gate only relative to a comparable
// baseline (see baselineUsable) and only when worse by REGRESSION_MARGIN or more responses.
function decideUpdateOutcome({ npmTestOk, tests, baseline } = {}) {
  const reasons = [];
  if (npmTestOk !== true) reasons.push('npm test failed');
  const checks = tests && typeof tests === 'object' ? tests.checks : null;
  if (!checks || typeof checks !== 'object') {
    reasons.push('07-test produced no checks (test-results.json missing or unreadable)');
  } else {
    for (const k of REQUIRED_CHECKS) {
      if (checks[k] !== true) reasons.push(`check ${k} is ${checks[k] === false ? 'false' : 'not true'} (required)`);
    }
    for (const [k, v] of Object.entries(checks)) {
      if (v === false && !REQUIRED_CHECKS.includes(k) && !QUALITY_CHECKS.has(k)) reasons.push(`check ${k} failed`);
    }
  }
  if (tests && tests.truncated === true) reasons.push('07-test run was cut off by its time cap (truncated)');
  if (tests && typeof tests === 'object') {
    const now = gateOf(tests);
    if (!now) {
      reasons.push('07-test quality gate is missing or errored (quality.gate)');
    } else {
      for (const task of ['evaluation', 'review']) {
        const s = count(now[task], 'schemaOk');
        if (s.v < schemaFloor(s.total)) reasons.push(`schema success too low: ${task} ${s.v}/${s.total} (needs at least ${schemaFloor(s.total)})`);
      }
      if (baselineUsable(tests, baseline)) {
        const before = gateOf(baseline);
        for (const task of ['evaluation', 'review']) {
          const s1 = count(now[task], 'schemaOk'); const s0 = count(before[task], 'schemaOk');
          const lost = (s0.v / s0.total - s1.v / s1.total) * s1.total;
          if (lost >= REGRESSION_MARGIN - 1e-9) reasons.push(`quality worse than before the update: ${task} schema success ${s1.v}/${s1.total} vs ${s0.v}/${s0.total}`);
          const h1 = count(now[task], 'hanzi'); const h0 = count(before[task], 'hanzi');
          if (h1 && h0) {
            const more = (h1.v / h1.total - h0.v / h0.total) * h1.total;
            if (more >= REGRESSION_MARGIN - 1e-9) reasons.push(`quality worse than before the update: ${task} hanzi responses ${h1.v}/${h1.total} vs ${h0.v}/${h0.total}`);
          }
        }
      }
    }
  }
  return { ok: reasons.length === 0, reasons };
}

module.exports = { NOTHING_TO_UPDATE_EXIT, planExitCode, baselineUsable, schemaFloor, TAG_PATTERN, parseTag, compareTags, pickLatestVerifiedTag, planUpdate, nextReleaseTag, decideUpdateOutcome, REQUIRED_CHECKS };

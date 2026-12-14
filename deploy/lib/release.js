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

function planUpdate({ currentTag, latestTag } = {}) {
  if (!parseTag(latestTag)) return 'NO_TAGS';
  if (parseTag(currentTag) && compareTags(currentTag, latestTag) >= 0) return 'UP_TO_DATE'; // never downgrade
  return 'UPDATE';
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

function rate(c, key) {
  if (!c || typeof c !== 'object') return null;
  const total = Number(c.total);
  const v = Number(c[key]);
  if (!(total > 0) || !Number.isFinite(v)) return null;
  return v / total;
}

function gateOf(r) {
  const g = r && r.quality && r.quality.gate;
  return g && typeof g === 'object' ? g : null;
}

// {npmTestOk, tests (parsed test-results.json | null), baseline (parsed earlier test-results.json | null)} -> {ok, reasons[]}
// Function checks gate; quality gates only when worse than the pre-update baseline (lower schema success or more hanzi, per task).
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
  const now = gateOf(tests);
  const before = gateOf(baseline);
  if (now && before) {
    for (const task of ['evaluation', 'review']) {
      const s1 = rate(now[task], 'schemaOk');
      const s0 = rate(before[task], 'schemaOk');
      if (s1 !== null && s0 !== null && s1 < s0 - 1e-9) {
        reasons.push(`quality worse than before the update: ${task} schema success ${now[task].schemaOk}/${now[task].total} < ${before[task].schemaOk}/${before[task].total}`);
      }
      const h1 = rate(now[task], 'hanzi');
      const h0 = rate(before[task], 'hanzi');
      if (h1 !== null && h0 !== null && h1 > h0 + 1e-9) {
        reasons.push(`quality worse than before the update: ${task} hanzi responses ${now[task].hanzi}/${now[task].total} > ${before[task].hanzi}/${before[task].total}`);
      }
    }
  }
  return { ok: reasons.length === 0, reasons };
}

module.exports = { TAG_PATTERN, parseTag, compareTags, pickLatestVerifiedTag, planUpdate, nextReleaseTag, decideUpdateOutcome, REQUIRED_CHECKS };

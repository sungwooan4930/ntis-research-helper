'use strict';
const test = require('node:test');
const assert = require('node:assert');
const {
  TAG_PATTERN, pickLatestVerifiedTag, planUpdate, compareTags, nextReleaseTag, decideUpdateOutcome, baselineUsable, schemaFloor,
} = require('../../deploy/lib/release');

test('release: picks highest vYYYYMMDD.n', () => {
  assert.strictEqual(pickLatestVerifiedTag(['v20261201.1', 'v20261214.2', 'v20261214.10', 'v20261214.9']), 'v20261214.10');
  assert.strictEqual(pickLatestVerifiedTag(['v20261201.3', 'v20261130.9']), 'v20261201.3');
});
test('release: ignores non-matching tags', () => {
  assert.strictEqual(pickLatestVerifiedTag(['latest', 'v1.0.0', 'v20261214', 'v20261214.1-rc', 'x20261214.1']), null);
  assert.strictEqual(pickLatestVerifiedTag(['latest', 'v20261201.1', 'v99999999.1x']), 'v20261201.1');
  assert.strictEqual(pickLatestVerifiedTag([]), null);
  assert.ok(TAG_PATTERN.test('v20261214.1'));
});
test('release: up to date', () => {
  assert.strictEqual(planUpdate({ currentTag: 'v20261214.1', latestTag: 'v20261214.1' }), 'UP_TO_DATE');
  assert.strictEqual(planUpdate({ currentTag: 'v20261214.2', latestTag: 'v20261214.1' }), 'UP_TO_DATE'); // never downgrade
  assert.strictEqual(planUpdate({ currentTag: 'v20261214.1', latestTag: 'v20261214.2' }), 'UPDATE');
  assert.strictEqual(planUpdate({ currentTag: null, latestTag: 'v20261214.2' }), 'UPDATE');
  assert.strictEqual(planUpdate({ currentTag: 'v20261214.1', latestTag: null }), 'NO_TAGS');
  // M2: untagged checkout whose HEAD already contains the latest tag -> never downgrade
  assert.strictEqual(planUpdate({ currentTag: null, latestTag: 'v20261214.2', latestIsAncestor: true }), 'UP_TO_DATE');
  assert.strictEqual(planUpdate({ currentTag: null, latestTag: 'v20261214.2', latestIsAncestor: false }), 'UPDATE');
  assert.strictEqual(planUpdate({ currentTag: null, latestTag: null, latestIsAncestor: true }), 'NO_TAGS');
  // a tagged checkout is decided by tag order only (an older tag is an ancestor too, that must still update)
  assert.strictEqual(planUpdate({ currentTag: 'v20261214.1', latestTag: 'v20261214.2', latestIsAncestor: true }), 'UPDATE');
});
test('release: compareTags orders by date then number', () => {
  assert.ok(compareTags('v20261214.2', 'v20261214.10') < 0);
  assert.ok(compareTags('v20261215.1', 'v20261214.99') > 0);
  assert.strictEqual(compareTags('v20261214.1', 'v20261214.1'), 0);
});
test('release: next tag number is the next free one for the date', () => {
  assert.strictEqual(nextReleaseTag([], '20261214'), 'v20261214.1');
  assert.strictEqual(nextReleaseTag(['v20261214.1', 'v20261214.2', 'v20261213.7', 'junk'], '20261214'), 'v20261214.3');
  assert.throws(() => nextReleaseTag([], '2026-12-14'));
});

const goodChecks = { gatewayAuth: true, unauthBlocked: true, outputValid: true, pathsNotFound: true, abortReleasesSlot: null, cloudFallback: null, qualityOk: false };
const q = (e, r) => ({ gate: { evaluation: e, review: r } });
const c = (schemaOk, hanzi, total = 6) => ({ schemaOk, total, hanzi });
const meta = { mode: 'quick', modelFile: 'm.gguf', configProfile: 'p', loraFingerprint: [] };
const res = (quality, over = {}) => ({ ...meta, checks: goodChecks, quality, ...over });
const decide = (tests, baseline = null, npmTestOk = true) => decideUpdateOutcome({ npmTestOk, tests, baseline });

test('update-outcome: functional pass; qualityOk=false and hanzi alone do not gate', () => {
  assert.deepStrictEqual(decide(res(q(c(6, 3), c(6, 4)))), { ok: true, reasons: [] });
});
test('update-outcome: npm test failure fails', () => {
  const r = decide(res(q(c(6, 0), c(6, 0))), null, false);
  assert.strictEqual(r.ok, false);
  assert.ok(r.reasons.some((x) => /npm test/.test(x)));
});
test('update-outcome: a false check fails, null checks are ignored', () => {
  const r = decide(res(q(c(6, 0), c(6, 0)), { checks: { ...goodChecks, pathsNotFound: false } }));
  assert.strictEqual(r.ok, false);
  assert.ok(r.reasons.some((x) => /pathsNotFound/.test(x)));
});
test('update-outcome: gatewayAuth/unauthBlocked/outputValid must be true, not null', () => {
  for (const k of ['gatewayAuth', 'unauthBlocked', 'outputValid']) {
    const r = decide(res(q(c(6, 0), c(6, 0)), { checks: { ...goodChecks, [k]: null } }));
    assert.strictEqual(r.ok, false, k);
    assert.ok(r.reasons.some((x) => x.includes(k)));
  }
});
test('update-outcome: missing results or checks fails', () => {
  assert.strictEqual(decide(null).ok, false);
  assert.strictEqual(decide({}).ok, false);
});
test('update-outcome: truncated run is rejected', () => {
  const r = decide(res(q(c(6, 0), c(6, 0)), { truncated: true }));
  assert.strictEqual(r.ok, false);
  assert.ok(r.reasons.some((x) => /truncated/.test(x)));
});
test('update-outcome: missing or errored quality gate is rejected', () => {
  assert.strictEqual(decide(res(undefined)).ok, false);
  assert.strictEqual(decide(res({})).ok, false);
  assert.strictEqual(decide(res({ error: 'hard time cap', gate: q(c(6, 0), c(6, 0)).gate })).ok, false);
  assert.strictEqual(decide(res({ gate: { evaluation: c(6, 0) } })).ok, false);
});
test('update-outcome: absolute schema floor applies with or without a baseline', () => {
  assert.strictEqual(schemaFloor(6), 6);
  assert.strictEqual(schemaFloor(30), 29);
  const r = decide(res(q(c(5, 0), c(6, 0))));
  assert.strictEqual(r.ok, false);
  assert.ok(r.reasons.some((x) => /evaluation/.test(x) && /too low/.test(x)));
  assert.strictEqual(decide(res(q(c(29, 0, 30), c(30, 0, 30)))).ok, true);
  assert.strictEqual(decide(res(q(c(28, 0, 30), c(30, 0, 30)))).ok, false);
  // a bad baseline does not excuse a low absolute result
  assert.strictEqual(decide(res(q(c(5, 0), c(6, 0))), res(q(c(4, 0), c(4, 0)))).ok, false);
});
test('update-outcome: hanzi regression counts only when worse by 2 or more per task', () => {
  const base = res(q(c(6, 1), c(6, 2)));
  assert.strictEqual(decide(res(q(c(6, 1), c(6, 2))), base).ok, true);
  assert.strictEqual(decide(res(q(c(6, 0), c(6, 1))), base).ok, true);
  assert.strictEqual(decide(res(q(c(6, 2), c(6, 3))), base).ok, true); // worse by 1 each: noise
  const two = decide(res(q(c(6, 1), c(6, 4))), base);
  assert.strictEqual(two.ok, false);
  assert.ok(two.reasons.some((x) => /review/.test(x) && /hanzi/.test(x)));
});
test('update-outcome: schema regression vs baseline needs 2 lost responses (30-case runs)', () => {
  const base = res(q(c(30, 0, 30), c(30, 0, 30)), { mode: 'full' });
  assert.strictEqual(decide(res(q(c(29, 0, 30), c(30, 0, 30)), { mode: 'full' }), base).ok, true);
  assert.strictEqual(decide(res(q(c(29, 0, 30), c(29, 0, 30)), { mode: 'full' }), base).ok, true);
});
test('update-outcome: a mismatched or unusable baseline is ignored', () => {
  const worse = res(q(c(6, 5), c(6, 5)));
  const good = q(c(6, 0), c(6, 0));
  for (const b of [res(good, { mode: 'full' }), res(good, { modelFile: 'other.gguf' }), res(good, { configProfile: 'q' }),
    res(good, { loraFingerprint: ['abc'] }), res(good, { loraFingerprint: undefined }), res({}), res(undefined), {}, null]) {
    assert.strictEqual(decide(worse, b).ok, true, JSON.stringify(b && { m: b.mode, f: b.modelFile, l: b.loraFingerprint }));
  }
  assert.strictEqual(baselineUsable(worse, res(good)), true);
  assert.strictEqual(decide(worse, res(good)).ok, false); // comparable baseline: now judged
});
test('update-outcome: counts of different sizes compare by rate', () => {
  const base = res(q(c(29, 0, 30), c(29, 0, 30)));
  assert.strictEqual(decide(res(q(c(6, 0, 6), c(6, 0, 6))), base).ok, true);
});

test('release-cli: plan, next-tag and outcome commands', () => {
  const { main } = require('../../deploy/release-cli');
  const run = (argv, stdin) => { const o = []; const e = []; const code = main(argv, { out: (s) => o.push(s), err: (s) => e.push(s), stdin }); return { code, out: o.join('\n'), err: e.join('\n') }; };
  const p = run(['plan'], JSON.stringify({ tags: ['v20261214.1', 'v20261214.2', 'foo'], currentTag: 'v20261214.1' }));
  assert.deepStrictEqual(JSON.parse(p.out), { latestTag: 'v20261214.2', plan: 'UPDATE', exitCode: null });
  // M1: no release tags yet = nothing to update (exit 10, same as up to date), not an error
  assert.deepStrictEqual(JSON.parse(run(['plan'], JSON.stringify({ tags: ['foo'], currentTag: null })).out), { latestTag: null, plan: 'NO_TAGS', exitCode: 10 });
  // M2: untagged HEAD that contains the latest tag
  assert.deepStrictEqual(JSON.parse(run(['plan'], JSON.stringify({ tags: ['v20261214.1'], currentTag: null, latestIsAncestor: true })).out),
    { latestTag: 'v20261214.1', plan: 'UP_TO_DATE', exitCode: 10 });
  assert.strictEqual(run(['next-tag'], JSON.stringify({ tags: ['v20261214.1'], date: '20261214' })).out, 'v20261214.2');
  assert.strictEqual(run(['outcome']).code, 1); // no --npm-ok, no results
  assert.strictEqual(run(['bogus']).code, 2);
  assert.strictEqual(run(['plan'], 'not json').code, 2);
});

test('release-cli: outcome --baseline-dir picks the newest comparable result and skips mismatched ones', () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const { main } = require('../../deploy/release-cli');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntis-bl-'));
  const w = (name, obj, mtime) => { const p = path.join(d, name); fs.mkdirSync(p); const f = path.join(p, 'test-results.json'); fs.writeFileSync(f, JSON.stringify(obj)); fs.utimesSync(f, mtime, mtime); return f; };
  const good = q(c(6, 0), c(6, 0));
  w('old-match', res(good), new Date(Date.now() - 20000));
  w('new-mismatch', res(good, { mode: 'full' }), new Date(Date.now() - 1000));
  const tests = path.join(d, 'now.json');
  fs.writeFileSync(tests, JSON.stringify(res(q(c(6, 6), c(6, 6)))));
  const o = []; const code = main(['outcome', '--npm-ok', '--tests', tests, '--baseline-dir', d], { out: (s) => o.push(s), err: () => {} });
  const r = JSON.parse(o.join(''));
  assert.strictEqual(code, 1);
  assert.match(r.baseline, /old-match/);
  assert.ok(r.reasons.some((x) => /hanzi/.test(x)));
});

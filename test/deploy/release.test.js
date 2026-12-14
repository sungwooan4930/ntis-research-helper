'use strict';
const test = require('node:test');
const assert = require('node:assert');
const {
  TAG_PATTERN, pickLatestVerifiedTag, planUpdate, compareTags, nextReleaseTag, decideUpdateOutcome,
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

test('update-outcome: functional pass; qualityOk=false alone does not gate', () => {
  const r = decideUpdateOutcome({ npmTestOk: true, tests: { checks: goodChecks, quality: q(c(6, 3), c(6, 4)) }, baseline: null });
  assert.deepStrictEqual(r, { ok: true, reasons: [] });
});
test('update-outcome: npm test failure fails', () => {
  const r = decideUpdateOutcome({ npmTestOk: false, tests: { checks: goodChecks }, baseline: null });
  assert.strictEqual(r.ok, false);
  assert.ok(r.reasons.some((x) => /npm test/.test(x)));
});
test('update-outcome: a false check fails, null checks are ignored', () => {
  const r = decideUpdateOutcome({ npmTestOk: true, tests: { checks: { ...goodChecks, pathsNotFound: false } }, baseline: null });
  assert.strictEqual(r.ok, false);
  assert.ok(r.reasons.some((x) => /pathsNotFound/.test(x)));
});
test('update-outcome: gatewayAuth/unauthBlocked/outputValid must be true, not null', () => {
  for (const k of ['gatewayAuth', 'unauthBlocked', 'outputValid']) {
    const r = decideUpdateOutcome({ npmTestOk: true, tests: { checks: { ...goodChecks, [k]: null } }, baseline: null });
    assert.strictEqual(r.ok, false, k);
    assert.ok(r.reasons.some((x) => x.includes(k)));
  }
});
test('update-outcome: missing results or checks fails', () => {
  assert.strictEqual(decideUpdateOutcome({ npmTestOk: true, tests: null, baseline: null }).ok, false);
  assert.strictEqual(decideUpdateOutcome({ npmTestOk: true, tests: {}, baseline: null }).ok, false);
});
test('update-outcome: quality worse than baseline fails (schema or hanzi, either task)', () => {
  const base = { quality: q(c(6, 1), c(6, 2)) };
  const same = decideUpdateOutcome({ npmTestOk: true, tests: { checks: goodChecks, quality: q(c(6, 1), c(6, 2)) }, baseline: base });
  assert.strictEqual(same.ok, true);
  const better = decideUpdateOutcome({ npmTestOk: true, tests: { checks: goodChecks, quality: q(c(6, 0), c(6, 1)) }, baseline: base });
  assert.strictEqual(better.ok, true);
  const moreHanzi = decideUpdateOutcome({ npmTestOk: true, tests: { checks: goodChecks, quality: q(c(6, 1), c(6, 3)) }, baseline: base });
  assert.strictEqual(moreHanzi.ok, false);
  assert.ok(moreHanzi.reasons.some((x) => /review/.test(x) && /hanzi/.test(x)));
  const lowerSchema = decideUpdateOutcome({ npmTestOk: true, tests: { checks: goodChecks, quality: q(c(5, 1), c(6, 2)) }, baseline: base });
  assert.strictEqual(lowerSchema.ok, false);
  assert.ok(lowerSchema.reasons.some((x) => /evaluation/.test(x) && /schema/.test(x)));
});
test('update-outcome: no baseline or unusable baseline does not gate quality', () => {
  const t = { checks: goodChecks, quality: q(c(0, 6), c(0, 6)) };
  assert.strictEqual(decideUpdateOutcome({ npmTestOk: true, tests: t, baseline: null }).ok, true);
  assert.strictEqual(decideUpdateOutcome({ npmTestOk: true, tests: t, baseline: {} }).ok, true);
  assert.strictEqual(decideUpdateOutcome({ npmTestOk: true, tests: t, baseline: { quality: { gate: {} } } }).ok, true);
});
test('update-outcome: counts of different sizes compare by rate', () => {
  const base = { quality: q(c(29, 0, 30), c(29, 0, 30)) };
  const ok = decideUpdateOutcome({ npmTestOk: true, tests: { checks: goodChecks, quality: q(c(6, 0, 6), c(6, 0, 6)) }, baseline: base });
  assert.strictEqual(ok.ok, true);
});

test('release-cli: plan, next-tag and outcome commands', () => {
  const { main } = require('../../deploy/release-cli');
  const run = (argv, stdin) => { const o = []; const e = []; const code = main(argv, { out: (s) => o.push(s), err: (s) => e.push(s), stdin }); return { code, out: o.join('\n'), err: e.join('\n') }; };
  const p = run(['plan'], JSON.stringify({ tags: ['v20261214.1', 'v20261214.2', 'foo'], currentTag: 'v20261214.1' }));
  assert.deepStrictEqual(JSON.parse(p.out), { latestTag: 'v20261214.2', plan: 'UPDATE' });
  assert.strictEqual(run(['next-tag'], JSON.stringify({ tags: ['v20261214.1'], date: '20261214' })).out, 'v20261214.2');
  assert.strictEqual(run(['outcome']).code, 1); // no --npm-ok, no results
  assert.strictEqual(run(['bogus']).code, 2);
  assert.strictEqual(run(['plan'], 'not json').code, 2);
});

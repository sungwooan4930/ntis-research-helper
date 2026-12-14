'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { cloudFallbackVerdict } = require('../../deploy/lib/cloud-verdict');

const r = (...s) => s.map((status) => ({ status }));
test('cloud verdict: FAIL + unverified -> false (failure is not hidden by unverified)', () => {
  assert.strictEqual(cloudFallbackVerdict(r('fail', 'unverified')), false);
  assert.strictEqual(cloudFallbackVerdict(r('unverified', 'pass', 'fail')), false);
});
test('cloud verdict: unverified without fail -> null', () => {
  assert.strictEqual(cloudFallbackVerdict(r('pass', 'unverified')), null);
});
test('cloud verdict: all pass -> true; none executed -> null; no pass -> false', () => {
  assert.strictEqual(cloudFallbackVerdict(r('pass', 'pass')), true);
  assert.strictEqual(cloudFallbackVerdict([]), null);
  assert.strictEqual(cloudFallbackVerdict(r()), null);
});

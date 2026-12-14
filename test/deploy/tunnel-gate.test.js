'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { checkTunnelGate, findLatestResults, TOKEN_FILE_NAME } = require('../../deploy/lib/tunnel-gate');

const NOW = Date.parse('2026-12-20T00:00:00Z');
const DAY = 86400000;
const iso = (daysAgo) => new Date(NOW - daysAgo * DAY).toISOString();
const goodBench = (d = 1) => ({ passed: true, finishedAt: iso(d) });
const goodTests = (d = 1, over = {}) => ({ finishedAt: iso(d), checks: { gatewayAuth: true, unauthBlocked: true, outputValid: true, ...over } });
const gate = (o) => checkTunnelGate({ benchmark: goodBench(), tests: goodTests(), cloudflaredTokenPresent: true, now: NOW, ...o });

test('tunnel-gate: missing benchmark → not ok', () => {
  const r = gate({ benchmark: null });
  assert.strictEqual(r.ok, false);
  assert.ok(r.missing.includes('벤치마크 결과 없음'));
});
test('tunnel-gate: stale (>7 days) → not ok', () => {
  const r = gate({ benchmark: goodBench(8) });
  assert.strictEqual(r.ok, false);
  assert.ok(r.missing.includes('벤치마크 결과가 7일보다 오래됨'));
  assert.strictEqual(gate({ benchmark: goodBench(6.9) }).ok, true);
});
test('tunnel-gate: auth test failed → not ok', () => {
  const r = gate({ tests: goodTests(1, { gatewayAuth: false }) });
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(r.missing, ['Gateway 인증 검사 미통과']);
});
test('tunnel-gate: all pass → ok', () => {
  assert.deepStrictEqual(gate({}), { ok: true, missing: [] });
});
test('tunnel-gate: stale test result → not ok', () => {
  const r = gate({ tests: goodTests(9) });
  assert.strictEqual(r.ok, false);
  assert.ok(r.missing.includes('테스트 결과가 7일보다 오래됨'));
});
test('tunnel-gate: null (skipped) check is not a pass', () => {
  const r = gate({ tests: goodTests(1, { unauthBlocked: null }) });
  assert.strictEqual(r.ok, false);
  assert.ok(r.missing.includes('무인증 차단 검사 미통과'));
  assert.strictEqual(gate({ tests: goodTests(1, { outputValid: undefined }) }).ok, false);
  assert.strictEqual(gate({ tests: goodTests(1, { outputValid: 'true' }) }).ok, false);
});
test('tunnel-gate: failed benchmark, missing tests, no token are all listed', () => {
  const r = checkTunnelGate({ benchmark: { passed: false, finishedAt: iso(1) }, tests: null, cloudflaredTokenPresent: false, now: NOW });
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(r.missing, ['벤치마크 미통과', '테스트 결과 없음', 'cloudflared 토큰 파일 없음']);
});
test('tunnel-gate: missing or unparseable finishedAt counts as stale; custom ageLimitDays', () => {
  assert.ok(gate({ benchmark: { passed: true } }).missing.includes('벤치마크 완료 시각을 알 수 없음'));
  assert.ok(gate({ benchmark: goodBench(2), ageLimitDays: 1 }).missing.includes('벤치마크 결과가 1일보다 오래됨'));
});
test('tunnel-gate: token must be strictly true', () => {
  assert.ok(gate({ cloudflaredTokenPresent: 'yes' }).missing.includes('cloudflared 토큰 파일 없음'));
});

test('tunnel-gate: findLatestResults picks the newest finishedAt and ignores broken files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ntis-tg-'));
  try {
    const put = (sub, name, obj, raw) => {
      fs.mkdirSync(path.join(dir, sub), { recursive: true });
      fs.writeFileSync(path.join(dir, sub, name), raw !== undefined ? raw : '﻿' + JSON.stringify(obj));
    };
    put('20261201-000000', 'benchmark-results.json', { passed: true, finishedAt: iso(5) });
    put('20261210-000000', 'benchmark-results.json', { passed: false, finishedAt: iso(2) });
    put('20261211-000000', 'benchmark-results.json', null, '{not json');
    put('20261210-000000', 'test-results.json', goodTests(3));
    fs.writeFileSync(path.join(dir, 'stray.txt'), 'x');
    const r = findLatestResults(dir);
    assert.strictEqual(r.benchmark.passed, false);
    assert.strictEqual(r.tests.finishedAt, iso(3));
    assert.deepStrictEqual(findLatestResults(path.join(dir, 'nope')), { benchmark: null, tests: null });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test('tunnel-gate: token file name', () => {
  assert.strictEqual(TOKEN_FILE_NAME, 'cloudflared-token.txt');
});

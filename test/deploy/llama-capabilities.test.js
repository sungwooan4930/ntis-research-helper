'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { REQUIRED_FLAGS, MIN_BUILD, parseHelp, missingFlags, parseBuild, pickCudaAsset } = require('../../deploy/lib/llama-capabilities');

const HELP = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'llama-help-b13171.txt'), 'utf8');

test('capabilities: b13171 help has all required flags', () => {
  assert.deepStrictEqual(missingFlags(HELP), []);
  const set = parseHelp(HELP);
  for (const f of REQUIRED_FLAGS) assert.ok(set.has(f), f);
  assert.strictEqual(MIN_BUILD, 13171);
});

test('capabilities: missing flag reported', () => {
  const stripped = HELP.split(/\r?\n/).filter((l) => !/--moe-cache-mib|--lazy-mode/.test(l)).join('\n');
  assert.deepStrictEqual(missingFlags(stripped).sort(), ['--lazy-mode', '--moe-cache-mib']);
  assert.strictEqual(missingFlags('').length, REQUIRED_FLAGS.length);
});

test('capabilities: parseBuild', () => {
  assert.strictEqual(parseBuild('version: 1.1.1-dev (build 13171, commit 88405c1af)'), 13171);
  assert.strictEqual(parseBuild('version: 1 (6f3a9f3de)'), null);
  assert.strictEqual(parseBuild(null), null);
});

test('capabilities: driver cuda 13.0 -> cuda-12.4 asset, 13.5 -> cuda-13.x', () => {
  assert.strictEqual(pickCudaAsset('13.0'), 'cuda-12.4');
  assert.strictEqual(pickCudaAsset('12.4'), 'cuda-12.4');
  assert.strictEqual(pickCudaAsset('12.9'), 'cuda-12.4');
  assert.strictEqual(pickCudaAsset('13.4'), 'cuda-12.4');
  assert.strictEqual(pickCudaAsset('13.5'), 'cuda-13.x');
  assert.strictEqual(pickCudaAsset('14.0'), 'cuda-13.x');
  assert.strictEqual(pickCudaAsset('12.3'), null);
  assert.strictEqual(pickCudaAsset(null), null);
  assert.strictEqual(pickCudaAsset('garbage'), null);
});

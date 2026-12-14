'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loraFingerprint } = require('../../deploy/lib/run-context');

test('run-context: loraFingerprint is [] without LoRAs and a sorted sha256 list with them', () => {
  assert.deepStrictEqual(loraFingerprint([]), []);
  assert.deepStrictEqual(loraFingerprint(undefined), []);
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntis-fp-'));
  const a = path.join(d, 'a.gguf'); const b = path.join(d, 'b.gguf');
  fs.writeFileSync(a, 'aaa'); fs.writeFileSync(b, 'bbb');
  const fp = loraFingerprint([a, b]);
  assert.strictEqual(fp.length, 2);
  assert.ok(fp.every((h) => /^[0-9a-f]{64}$/.test(h)));
  assert.deepStrictEqual(fp, [...fp].sort());
  assert.deepStrictEqual(loraFingerprint([b, a]), fp);
  assert.deepStrictEqual(loraFingerprint([path.join(d, 'nope.gguf')]), ['unreadable']);
});

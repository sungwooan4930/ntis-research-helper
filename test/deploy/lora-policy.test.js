'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { checkServiceLoras, sha256File, KOREAN_LORA_SHA256 } = require('../../deploy/lib/lora-policy');

function tmpFile(content) {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ntis-lora-')), 'x.gguf');
  fs.writeFileSync(f, content);
  return { f, hash: crypto.createHash('sha256').update(content).digest('hex') };
}

test('lora-policy: korean hash accepted only when listed', () => {
  const { f, hash } = tmpFile('fake-korean-lora');
  const allowed = [hash];
  assert.deepStrictEqual(checkServiceLoras([{ path: f, sha256: sha256File(f) }], { serviceLoras: [f] }, { allowed }), { ok: true, rejected: [] });
  const r = checkServiceLoras([{ path: f, sha256: hash }], { serviceLoras: [] }, { allowed });
  assert.strictEqual(r.ok, false);
  assert.match(r.rejected[0].reason, /not listed/);
  // the real constant is on the default allowlist
  assert.strictEqual(checkServiceLoras([{ path: 'a.gguf', sha256: KOREAN_LORA_SHA256 }], { serviceLoras: ['a.gguf'] }).ok, true);
});

test('lora-policy: unknown hash rejected even if listed', () => {
  const { f } = tmpFile('other');
  const r = checkServiceLoras([{ path: f, sha256: sha256File(f) }], { serviceLoras: [f] }, { allowed: ['0'.repeat(64)] });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.rejected[0].path, f);
  assert.strictEqual(checkServiceLoras([{ path: f, sha256: sha256File(f) }], { serviceLoras: [f] }).ok, false);
});

test('lora-policy: file missing → rejected', () => {
  const f = path.join(os.tmpdir(), 'ntis-no-such-lora.gguf');
  assert.strictEqual(sha256File(f), null);
  const r = checkServiceLoras([{ path: f, sha256: sha256File(f) }], { serviceLoras: [f] });
  assert.strictEqual(r.ok, false);
  assert.match(r.rejected[0].reason, /missing/);
});

test('lora-policy: sha256File streams correct hash', () => {
  const { f, hash } = tmpFile(Buffer.alloc(3 * 1024 * 1024 + 7, 5));
  assert.strictEqual(sha256File(f), hash);
});

'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { KOREAN_LORA_SHA256 } = require('../../deploy/lib/lora-policy');
const { KOREAN_SEC } = require('../../deploy/lib/report');

const root = path.join(__dirname, '..', '..');
const DOCS = ['START-HERE.md', 'docs/OPERATIONS.md', 'docs/CLOUDFLARE.md'];
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

// deploy\windows\*.ps1, scripts\*.ps1 and setup.cmd, with either slash style.
const PATH_RE = /(?:deploy[\\/]windows[\\/][A-Za-z0-9._-]+\.ps1|scripts[\\/][A-Za-z0-9._-]+\.ps1|(?<![\w\\/.-])setup\.cmd)/g;

test('doc paths: every script path mentioned in START-HERE / OPERATIONS / CLOUDFLARE exists', () => {
  const missing = [];
  let total = 0;
  for (const doc of DOCS) {
    const found = new Set(read(doc).match(PATH_RE) || []);
    for (const p of found) {
      total++;
      if (!fs.existsSync(path.join(root, p.replace(/[\\/]/g, path.sep)))) missing.push(`${doc}: ${p}`);
    }
  }
  assert.ok(total >= 15, `expected many script paths, found ${total}`);
  assert.deepStrictEqual(missing, []);
});

test('doc paths: START-HERE mentions the scripts a user runs', () => {
  const t = read('START-HERE.md');
  for (const n of ['05-start', '06-stop', '08-update', '09-autostart', '10-rollback', 'enable-tunnel']) {
    assert.ok(t.includes(`deploy\\windows\\${n}.ps1`), n);
  }
  assert.ok(t.includes('setup.cmd'));
});

test('doc paths: START-HERE has the Korean LoRA heading report.js points to and the full hash', () => {
  const t = read('START-HERE.md');
  assert.strictEqual(KOREAN_SEC, '한국어 LoRA 준비');
  assert.ok(/^##\s+한국어 LoRA 준비\s*$/m.test(t), 'heading');
  assert.ok(t.includes(KOREAN_LORA_SHA256), 'full sha256');
  assert.strictEqual(KOREAN_LORA_SHA256.length, 64);
});

test('doc paths: the committed docs hold no personal account path and no key-like strings', () => {
  const keyLike = /(gsk_[A-Za-z0-9]{10,}|sk-[A-Za-z0-9]{20,}|hf_[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{20,})/;
  for (const doc of [...DOCS, 'README.md', 'DEPLOYMENT.md', 'docs/superpowers/reports/2026-12-14-llm-infra-report.md']) {
    const t = read(doc);
    assert.ok(!/C:\\Users\\(?!All Users|Default|Public)[A-Za-z0-9._-]+/i.test(t), `${doc}: user profile path`);
    assert.ok(!keyLike.test(t), `${doc}: key-like string`);
  }
});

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

test('doc paths: every setup.cmd in START-HERE is written .\\setup.cmd (PowerShell does not run the current folder)', () => {
  const t = read('START-HERE.md');
  const all = t.match(/setup\.cmd/g) || [];
  const ok = t.match(/\.\\setup\.cmd/g) || [];
  assert.ok(all.length >= 8);
  assert.strictEqual(ok.length, all.length);
});

test('doc paths: every printed "setup.cmd -From" in report.js and setup.ps1 carries the .\\ prefix', () => {
  let total = 0;
  for (const rel of ['deploy/lib/report.js', 'deploy/windows/setup.ps1']) {
    for (const line of read(rel).split(/\r?\n/)) {
      // JS source writes the backslash as ".\\"; PowerShell source writes ".\"
      const re = /(\.\\{1,2})?setup\.cmd -From/g;
      let m;
      while ((m = re.exec(line))) {
        total++;
        assert.ok(m[1], `${rel}: bare "setup.cmd -From": ${line.trim().slice(0, 120)}`);
      }
    }
  }
  assert.ok(total >= 3, `expected several setup.cmd -From strings, found ${total}`);
});

test('doc paths: START-HERE does not claim dir lists .\\setup.cmd', () => {
  assert.ok(!/`dir`[^\n]*`\.\\setup\.cmd`/.test(read('START-HERE.md')));
});

test('doc paths: START-HERE tells the user to copy the first printed powershell line as-is, and warns -From 02 re-runs 03', () => {
  const t = read('START-HERE.md');
  assert.ok(t.includes('첫 번째 명령(`powershell`로 시작하는 줄)'));
  assert.ok(/-From 02`?는 먼저 00/.test(t) && t.includes('03(최적화, 최대 120분)'));
});

// N1: a plain re-run (no -From) that re-runs a failed 04/07 must rebuild the report, not skip it as "already done".
test('setup.ps1: the report step is never skipped as already done when an earlier step ran in this invocation', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'deploy', 'windows', 'setup.ps1'), 'utf8');
  const skip = src.split(/\r?\n/).find((l) => l.includes('$Done -contains [string]$rec.status'));
  assert.ok(skip, 'skip condition not found');
  assert.match(skip, /\$name -eq 'report' -and \$ran -gt 0/);
});

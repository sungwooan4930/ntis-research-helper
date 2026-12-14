'use strict';
// C1 / M11: 10-rollback resolves <dataDir>\backups\<ts>\update.json WITHOUT the node CLI (it runs from a pre-update snapshot).
// The resolution lives in deploy/windows/lib/common.ps1 (Get-NtisDataDirFromFile, Find-NtisUpdateRecord); this test runs it
// through Windows PowerShell 5.1. dataDir with an environment variable (the default is %USERPROFILE%\NTISHelper) must expand.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const COMMON = path.join(__dirname, '..', '..', 'deploy', 'windows', 'lib', 'common.ps1');
const skip = process.platform !== 'win32' ? 'Windows PowerShell only' : false;

// Inputs go through environment variables (no quoting games); output is one JSON line.
function resolve({ configPath, to = '', env = {} }) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '. $env:T_COMMON',
    'try { $d = Get-NtisDataDirFromFile -ConfigPath $env:T_CONFIG } catch { @{ error = $_.Exception.Message } | ConvertTo-Json -Compress; exit 0 }',
    "$r = Find-NtisUpdateRecord -BackupRoot (Join-Path $d 'backups') -To $env:T_TO",
    '@{ dataDir = $d; path = $r.Path; reason = $r.Reason } | ConvertTo-Json -Compress',
  ].join('\n');
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
    env: { ...process.env, ...env, T_COMMON: COMMON, T_CONFIG: configPath, T_TO: to },
    encoding: 'utf8',
    timeout: 60000,
  });
  return JSON.parse(out.trim().split(/\r?\n/).pop());
}

function fixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ntis-c1-'));
  const data = path.join(base, 'data');
  const mk = (ts, status) => {
    const d = path.join(data, 'backups', ts);
    fs.mkdirSync(d, { recursive: true });
    if (status) fs.writeFileSync(path.join(d, 'update.json'), JSON.stringify({ status }));
  };
  mk('20261214-100000', 'updated');
  mk('20261215-100000', 'rolledback');
  mk('20261215-110000', null); // config backup only, no update.json
  const configPath = path.join(base, 'local.json');
  // BOM + %VAR% path, exactly what 02-configure writes for the default (%USERPROFILE%\NTISHelper)
  fs.writeFileSync(configPath, '﻿' + JSON.stringify({ version: 1, dataDir: '%NTIS_C1_BASE%\\data' }));
  return { base, data, configPath, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}

test('rollback record: %VAR% in dataDir is expanded and -To finds the record', { skip }, () => {
  const f = fixture();
  try {
    const r = resolve({ configPath: f.configPath, to: '20261214-100000', env: { NTIS_C1_BASE: f.base } });
    assert.strictEqual(r.dataDir.toLowerCase(), f.data.toLowerCase());
    assert.strictEqual(r.path.toLowerCase(), path.join(f.data, 'backups', '20261214-100000', 'update.json').toLowerCase());
    const miss = resolve({ configPath: f.configPath, to: '20261215-110000', env: { NTIS_C1_BASE: f.base } });
    assert.strictEqual(miss.path, null);
    assert.match(miss.reason, /^NO_RECORD_AT /);
  } finally { f.cleanup(); }
});

test('rollback record: without -To the newest not-rolled-back record is used', { skip }, () => {
  const f = fixture();
  try {
    const r = resolve({ configPath: f.configPath, env: { NTIS_C1_BASE: f.base } });
    assert.ok(r.path.toLowerCase().endsWith(path.join('20261214-100000', 'update.json').toLowerCase()), r.path);
  } finally { f.cleanup(); }
});

test('rollback record: the default %USERPROFILE% form expands (no relative "%USERPROFILE%\\..." path)', { skip }, () => {
  const f = fixture();
  try {
    fs.writeFileSync(f.configPath, JSON.stringify({ version: 1, dataDir: '%USERPROFILE%\\NTISHelper' }));
    const r = resolve({ configPath: f.configPath, to: 'nope' });
    assert.strictEqual(r.dataDir.toLowerCase(), path.join(os.homedir(), 'NTISHelper').toLowerCase());
    assert.ok(path.isAbsolute(r.dataDir));
  } finally { f.cleanup(); }
});

test('rollback record: an unresolvable %VAR% is an error, not a relative path', { skip }, () => {
  const f = fixture();
  try {
    fs.writeFileSync(f.configPath, JSON.stringify({ version: 1, dataDir: '%NTIS_C1_UNSET_VAR_XYZ%\\data' }));
    const r = resolve({ configPath: f.configPath, to: '20261214-100000' });
    assert.match(r.error, /cannot resolve %NTIS_C1_UNSET_VAR_XYZ%/);
  } finally { f.cleanup(); }
});

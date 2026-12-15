'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

// one-click on/off/status wrappers in the repo root
const WRAPPERS = {
  'ntis-on.cmd': { script: 'deploy\\windows\\06-stop.ps1', args: ' -Resume' },
  'ntis-off.cmd': { script: 'deploy\\windows\\06-stop.ps1', args: '' },
  'ntis-status.cmd': { script: 'deploy\\windows\\status.ps1', args: '' },
};

test('service wrappers: each .cmd calls an existing script with the right arguments, ASCII', () => {
  for (const [file, { script, args }] of Object.entries(WRAPPERS)) {
    const raw = fs.readFileSync(path.join(root, file));
    assert.ok(raw.every((b) => b < 0x80), `${file} must be ASCII (cmd.exe code page)`);
    const t = raw.toString('ascii');
    // line endings follow git's autocrlf (like setup.cmd); no goto/labels, so LF and CRLF both run in cmd.exe
    const line = t.split(/\r?\n/).find((l) => l.startsWith('powershell '));
    assert.strictEqual(line, `powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0${script}"${args}`, file);
    assert.ok(fs.existsSync(path.join(root, script.replace(/\\/g, path.sep))), `${file}: ${script} exists`);
    // double-click keeps the window open; /nopause skips it and the exit code is passed through
    assert.match(t, /if \/i "%~1"=="\/nopause" set "NTIS_PAUSE="/);
    assert.match(t, /if defined NTIS_PAUSE pause\r?\nexit \/b %NTIS_CODE%/);
  }
});

test('service wrappers: status.ps1 is read-only (never starts, stops or writes)', () => {
  const s = read('deploy/windows/status.ps1');
  for (const bad of [/Stop-Process/i, /Start-Process/i, /Remove-Item/i, /Set-Content/i, /New-Item/i, /05-start/i, /Stop-ServiceProcess/i, /taskkill/i]) {
    assert.ok(!bad.test(s), `status.ps1 must not contain ${bad}`);
  }
});

test('service wrappers: make-shortcuts.ps1 asks first and only writes the three .lnk files', () => {
  const s = read('deploy/windows/make-shortcuts.ps1');
  assert.match(s, /Confirm-Ntis/);
  assert.ok(!/HKCU:|HKLM:|Register-ScheduledTask|schtasks/i.test(s), 'no registry / scheduled task');
  assert.strictEqual((s.match(/Cmd = 'ntis-(on|off|status)\.cmd'/g) || []).length, 3);
});

test('service wrappers: START-HERE explains the one-click files', () => {
  const t = read('START-HERE.md');
  for (const f of [...Object.keys(WRAPPERS), 'deploy\\windows\\make-shortcuts.ps1']) assert.ok(t.includes(f), f);
});

test('service wrappers: Korean .ps1 files carry a UTF-8 BOM (PowerShell 5.1 reads BOM-less files as ANSI)', () => {
  for (const f of ['deploy/windows/status.ps1', 'deploy/windows/make-shortcuts.ps1']) {
    const b = fs.readFileSync(path.join(root, f));
    assert.deepStrictEqual([...b.subarray(0, 3)], [0xef, 0xbb, 0xbf], f);
  }
});

test('service wrappers: PowerShell parses status.ps1 and make-shortcuts.ps1', { skip: process.platform !== 'win32' }, () => {
  for (const f of ['deploy/windows/status.ps1', 'deploy/windows/make-shortcuts.ps1']) {
    const p = path.join(root, f).replace(/'/g, "''");
    const cmd = `$e=$null; [void][System.Management.Automation.Language.Parser]::ParseFile('${p}', [ref]$null, [ref]$e); $e.Count`;
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(r.stdout.trim(), '0', `${f} parse errors`);
  }
});

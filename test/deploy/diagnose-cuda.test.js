'use strict';
// 00-diagnose.ps1 reads the driver CUDA version from the nvidia-smi header. Newer drivers print
// "CUDA UMD Version: 13.5" instead of "CUDA Version: 13.0"; both must parse (a null version makes
// 02-configure refuse to pick an official CUDA build).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const SRC = fs.readFileSync(path.join(__dirname, '../../deploy/windows/00-diagnose.ps1'), 'utf8');
const m = /\$h\.text -match '([^']+)'/.exec(SRC);

const OLD_HEADER = '| NVIDIA-SMI 581.15                 Driver Version: 581.15         CUDA Version: 13.0     |';
const NEW_HEADER = '| NVIDIA-SMI 621.14                 Driver Version: 621.14         CUDA UMD Version: 13.5 |';

test('diagnose: CUDA header regex is present', () => {
  assert.ok(m, 'CUDA version regex not found in 00-diagnose.ps1');
});

test('diagnose: parses both CUDA Version and CUDA UMD Version headers (JS view of the regex)', () => {
  const re = new RegExp(m[1]);
  assert.strictEqual(re.exec(OLD_HEADER)[1], '13.0');
  assert.strictEqual(re.exec(NEW_HEADER)[1], '13.5');
  assert.strictEqual(re.exec('Driver Version: 621.14'), null, 'must not read the driver version');
});

test('diagnose: parses both headers with the PowerShell -match operator', { skip: process.platform !== 'win32' }, () => {
  const pat = m[1].replace(/'/g, "''");
  const script = [OLD_HEADER, NEW_HEADER].map((h) =>
    `if ('${h}' -match '${pat}') { $Matches[1] } else { 'NONE' }`).join('; ');
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: 30000 });
  assert.deepStrictEqual(out.trim().split(/\r?\n/).map((s) => s.trim()), ['13.0', '13.5']);
});

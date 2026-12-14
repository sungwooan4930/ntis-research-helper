'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { decideGpu } = require('../../deploy/lib/gpu-guard');

const chat = { pid: 4242, name: 'llama-server.exe', commandLine: 'llama-server.exe -m x.gguf --port 9931' };
const other = { pid: 100, name: 'notepad.exe', commandLine: 'notepad.exe' };

test('gpu-guard: foreign llama-server blocks start', () => {
  const r = decideGpu({ processes: [other, chat], servicePids: [], freeVramMib: 11000, minFreeVramMib: 6000 });
  assert.deepStrictEqual(r, { ok: false, reason: 'FOREIGN_LLAMA' });
  // a llama-server on another port with a different PID is still foreign
  const r2 = decideGpu({ processes: [{ ...chat, pid: 7, commandLine: 'llama-server --port 8080' }], servicePids: [4242], freeVramMib: 11000, minFreeVramMib: 6000 });
  assert.strictEqual(r2.reason, 'FOREIGN_LLAMA');
});

test('gpu-guard: own service pid is not foreign', () => {
  const r = decideGpu({ processes: [chat], servicePids: [4242], freeVramMib: 11000, minFreeVramMib: 6000 });
  assert.deepStrictEqual(r, { ok: true, reason: null });
});

test('gpu-guard: low vram → LOW_VRAM', () => {
  const r = decideGpu({ processes: [other], servicePids: [], freeVramMib: 2000, minFreeVramMib: 6000 });
  assert.deepStrictEqual(r, { ok: false, reason: 'LOW_VRAM' });
});

test('gpu-guard: ok when free', () => {
  assert.deepStrictEqual(decideGpu({ processes: [other], servicePids: [], freeVramMib: 6000, minFreeVramMib: 6000 }), { ok: true, reason: null });
  // unknown VRAM (no nvidia-smi) does not block
  assert.deepStrictEqual(decideGpu({ processes: [], servicePids: [], freeVramMib: null, minFreeVramMib: 6000 }), { ok: true, reason: null });
});

test('gpu-guard: cli gpu-check exit codes', () => {
  const { spawnSync } = require('node:child_process');
  const run = (input) => spawnSync(process.execPath, [require('node:path').join(__dirname, '..', '..', 'deploy', 'cli.js'), 'gpu-check'], { input: JSON.stringify(input), encoding: 'utf8' });
  const ok = run({ processes: [], servicePids: [], freeVramMib: 9000, minFreeVramMib: 6000 });
  assert.strictEqual(ok.status, 0);
  assert.deepStrictEqual(JSON.parse(ok.stdout), { ok: true, reason: null });
  const no = run({ processes: [{ pid: 1, name: 'llama-server.exe', commandLine: '' }], servicePids: [], freeVramMib: 9000, minFreeVramMib: 6000 });
  assert.strictEqual(no.status, 4);
  assert.strictEqual(JSON.parse(no.stdout).reason, 'FOREIGN_LLAMA');
});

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
  assert.deepStrictEqual(JSON.parse(ok.stdout), { ok: true, reason: null, freeVramMib: 9000, minFreeVramMib: 6000, message: null });
  const no = run({ processes: [{ pid: 1, name: 'llama-server.exe', commandLine: '' }], servicePids: [], freeVramMib: 9000, minFreeVramMib: 6000 });
  assert.strictEqual(no.status, 4);
  assert.strictEqual(JSON.parse(no.stdout).reason, 'FOREIGN_LLAMA');
});

// I4: the LOW_VRAM yield text names free and required MiB and the local.json override; it never tells the user to close a
// chat server (that text is for FOREIGN_LLAMA only).
test('gpu-guard: yield text per reason', () => {
  const { gpuYieldText } = require('../../deploy/lib/gpu-guard');
  const low = gpuYieldText({ reason: 'LOW_VRAM', freeVramMib: 6512, minFreeVramMib: 7000 });
  assert.ok(low.includes('6512 MiB') && low.includes('7000 MiB'), low);
  assert.ok(low.includes('minFreeVramMib') && low.includes('config\\local.json') && low.includes('문제 해결'), low);
  assert.ok(!low.includes('채팅 서버'), 'LOW_VRAM must not blame a chat server');
  const foreign = gpuYieldText({ reason: 'FOREIGN_LLAMA' });
  assert.ok(foreign.includes('개인 채팅 서버(또는 GPU를 쓰는 프로그램)를 먼저 종료하세요'));
  assert.strictEqual(gpuYieldText({ reason: null }), null);
});

test('gpu-guard: cli gpu-check returns the numbers and the yield message', () => {
  const { execFileSync } = require('node:child_process');
  const path = require('node:path');
  const cli = path.join(__dirname, '..', '..', 'deploy', 'cli.js');
  let out;
  try {
    execFileSync(process.execPath, [cli, 'gpu-check'], { input: JSON.stringify({ processes: [], servicePids: [], freeVramMib: 6000, minFreeVramMib: 7000 }), encoding: 'utf8' });
    assert.fail('expected exit 4');
  } catch (e) {
    assert.strictEqual(e.status, 4);
    out = JSON.parse(e.stdout);
  }
  assert.strictEqual(out.reason, 'LOW_VRAM');
  assert.strictEqual(out.freeVramMib, 6000);
  assert.strictEqual(out.minFreeVramMib, 7000);
  assert.ok(out.message.includes('6000 MiB'));
  const ok = JSON.parse(execFileSync(process.execPath, [cli, 'gpu-check'], { input: JSON.stringify({ processes: [], freeVramMib: 8000, minFreeVramMib: 7000 }), encoding: 'utf8' }));
  assert.strictEqual(ok.ok, true);
  assert.strictEqual(ok.message, null);
});

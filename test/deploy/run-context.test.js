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

test('run-context: loadRunContext meta carries loraFingerprint into the written result file (with and without LoRA)', () => {
  const { loadRunContext, writeJsonAtomic } = require('../../deploy/lib/run-context');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntis-rc-'));
  const lora = path.join(d, 'x.gguf');
  fs.writeFileSync(lora, 'lora-bytes');
  const base = { version: 1, dataDir: path.join(d, 'data'), profile: 'lab-rtx3060-12g', llamaServerPath: 'C:\\l.exe', modelPath: 'C:\\m\\model.gguf', servicePorts: { llama: 9931, gateway: 8081 } };
  const write = (cfg, name) => {
    const cp = path.join(d, name); fs.writeFileSync(cp, JSON.stringify(cfg));
    const ctx = loadRunContext({ config: cp }, { needKeys: false });
    const out = path.join(d, `out-${name}`);
    writeJsonAtomic(out, { schemaVersion: 1, ...ctx.meta, checks: {} });
    return JSON.parse(fs.readFileSync(out, 'utf8'));
  };
  assert.deepStrictEqual(write(base, 'none.json').loraFingerprint, []);
  assert.deepStrictEqual(write({ ...base, serviceLoras: [] }, 'empty.json').loraFingerprint, []);
  const w = write({ ...base, serviceLoras: [lora] }, 'with.json');
  assert.strictEqual(w.loraFingerprint.length, 1);
  assert.match(w.loraFingerprint[0], /^[0-9a-f]{64}$/);
  assert.strictEqual(w.modelFile, 'model.gguf');
});

// I1: a single-slot service (personal profile -np 1 -> Gateway MAX_CONCURRENT_REQUESTS=1) must be able to pass the full benchmark.
test('run-context: capGatewayLevels skips levels above the Gateway concurrency and records them', () => {
  const { capGatewayLevels } = require('../../deploy/lib/run-context');
  assert.deepStrictEqual(capGatewayLevels([1, 2], 1), { run: [1], skipped: [{ concurrency: 2, skipped: 'above-slot-limit', limit: 1 }] });
  assert.deepStrictEqual(capGatewayLevels([1, 2], 2), { run: [1, 2], skipped: [] });
  assert.deepStrictEqual(capGatewayLevels([1, 2, 4, 8], 2).run, [1, 2]);
  assert.deepStrictEqual(capGatewayLevels([1, 2, 4, 8], 2).skipped.map((s) => s.concurrency), [4, 8]);
  // unknown limit (older Gateway without maxConcurrent in /health): measure everything as before
  assert.deepStrictEqual(capGatewayLevels([1, 2], null), { run: [1, 2], skipped: [] });
  assert.deepStrictEqual(capGatewayLevels([1, 2], 0), { run: [1, 2], skipped: [] });
  // nothing at or below the limit: the limit itself is measured, so the gate still has a gateway level
  assert.deepStrictEqual(capGatewayLevels([2, 4], 1), { run: [1], skipped: [{ concurrency: 2, skipped: 'above-slot-limit', limit: 1 }, { concurrency: 4, skipped: 'above-slot-limit', limit: 1 }] });
  assert.deepStrictEqual(capGatewayLevels([], 1), { run: [], skipped: [] });
});

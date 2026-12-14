'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildLlamaArgs } = require('../../deploy/lib/llama-args');
const { loadProfile, mergeProfile } = require('../../deploy/lib/config');
const { main } = require('../../deploy/cli');
const { KOREAN_LORA_SHA256 } = require('../../deploy/lib/lora-policy');

const base = { modelPath: 'C:\\m.gguf', servicePorts: { llama: 9931, gateway: 8081 }, serviceLoras: [] };
const KEY = 'D:\\data\\secrets\\llama-api-key.txt';
const pairs = (a, flag) => a[a.indexOf(flag) + 1];

test('llama-args: lab profile contains exact validated flags', () => {
  const lora = 'C:\\LocalLLM\\models\\lora\\qwen4-35b-a3b-multilingual-fix.gguf';
  const a = buildLlamaArgs(base, mergeProfile(base, loadProfile('lab-rtx3060-12g')), { apiKeyFile: KEY, loras: [lora] });
  assert.strictEqual(pairs(a, '-m'), 'C:\\m.gguf');
  assert.strictEqual(pairs(a, '--lora'), lora);
  assert.strictEqual(pairs(a, '-a'), 'qwen4-35b-a3b,ntis-local-qwen4');
  assert.strictEqual(pairs(a, '--host'), '127.0.0.1');
  assert.strictEqual(pairs(a, '--port'), '9931');
  assert.strictEqual(pairs(a, '-fa'), 'on');
  assert.ok(a.includes('--jinja'));
  assert.strictEqual(pairs(a, '--load-mode'), 'mmap');
  assert.strictEqual(pairs(a, '--lazy-mode'), 'on');
  assert.strictEqual(pairs(a, '-c'), '65536');
  assert.strictEqual(pairs(a, '-ctk'), 'q8_0');
  assert.strictEqual(pairs(a, '-ctv'), 'q8_0');
  assert.strictEqual(pairs(a, '--moe-cache-mib'), '1024');
  assert.strictEqual(pairs(a, '-ub'), '1024');
  assert.strictEqual(pairs(a, '--api-key-file'), KEY);
  assert.ok(!a.includes('-np'), 'lab parallel null: no -np');
  assert.ok(!a.includes('--n-cpu-moe'));
  assert.ok(!a.includes('--fit'));
});

test('llama-args: parallel integer emits -np', () => {
  const a = buildLlamaArgs(base, mergeProfile(base, loadProfile('personal-rtx3070-8g')), { apiKeyFile: KEY });
  assert.strictEqual(pairs(a, '-np'), '1');
});

test('llama-args: never 0.0.0.0 even if override tries', () => {
  const p = mergeProfile(base, loadProfile('lab-rtx3060-12g'));
  assert.throws(() => buildLlamaArgs(base, { ...p, extraArgs: ['--host', '0.0.0.0'] }, { apiKeyFile: KEY }), /--host/);
  assert.throws(() => buildLlamaArgs(base, { ...p, extraArgs: ['--host=0.0.0.0'] }, { apiKeyFile: KEY }), /--host/);
  const a = buildLlamaArgs({ ...base, host: '0.0.0.0' }, { ...p, host: '0.0.0.0' }, { apiKeyFile: KEY });
  assert.ok(!a.includes('0.0.0.0'));
  assert.strictEqual(pairs(a, '--host'), '127.0.0.1');
});

test('llama-args: nCpuMoe null omits flag, number emits it', () => {
  const p = mergeProfile(base, loadProfile('personal-rtx3070-8g'));
  assert.ok(!buildLlamaArgs(base, { ...p, nCpuMoe: null }, { apiKeyFile: KEY }).includes('--n-cpu-moe'));
  assert.strictEqual(pairs(buildLlamaArgs(base, { ...p, nCpuMoe: 8 }, { apiKeyFile: KEY }), '--n-cpu-moe'), '8');
});

test('llama-args: no --lora when serviceLoras empty', () => {
  const p = mergeProfile(base, loadProfile('lab-rtx3060-12g'));
  assert.ok(!buildLlamaArgs(base, p, { apiKeyFile: KEY, loras: [] }).includes('--lora'));
  assert.ok(!buildLlamaArgs(base, p, { apiKeyFile: KEY }).includes('--lora'));
});

test('llama-args: fit false emits --fit off', () => {
  const p = mergeProfile(base, loadProfile('lab-rtx3060-12g'));
  const a = buildLlamaArgs(base, { ...p, fit: false }, { apiKeyFile: KEY });
  assert.strictEqual(pairs(a, '--fit'), 'off');
});

// ---- CLI ----
function run(argv) {
  const o = []; const e = [];
  const code = main(argv, { out: (s) => o.push(s), err: (s) => e.push(s) });
  return { code, out: o.join('\n'), err: e.join('\n') };
}
function cfg(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ntis-la-'));
  const p = path.join(dir, 'local.json');
  fs.writeFileSync(p, JSON.stringify({
    version: 1, dataDir: 'D:\\data', profile: 'lab-rtx3060-12g',
    llamaServerPath: 'C:\\l.exe', modelPath: 'C:\\m.gguf', servicePorts: { llama: 9931, gateway: 8081 }, ...extra,
  }));
  return { p, dir };
}

test('cli llama-args: --json returns exe and args with apiKeyFile path', () => {
  const r = run(['llama-args', '--json', '--config', cfg().p]);
  assert.strictEqual(r.code, 0);
  const j = JSON.parse(r.out);
  assert.strictEqual(j.exe, 'C:\\l.exe');
  assert.strictEqual(pairs(j.args, '--api-key-file'), 'D:\\data\\secrets\\llama-api-key.txt');
  assert.ok(!j.args.includes('--lora'));
});

test('cli llama-args: --override merged and validated', () => {
  const c = cfg().p;
  const j = JSON.parse(run(['llama-args', '--json', '--config', c, '--override', '{"ctx":8192,"nCpuMoe":16,"parallel":2}']).out);
  assert.strictEqual(pairs(j.args, '-c'), '8192');
  assert.strictEqual(pairs(j.args, '--n-cpu-moe'), '16');
  assert.strictEqual(pairs(j.args, '-np'), '2');
  assert.notStrictEqual(run(['llama-args', '--config', c, '--override', '{"host":"0.0.0.0"}']).code, 0);
  assert.strictEqual(run(['llama-args', '--config', c, '--override', 'nope']).code, 2);
});

test('cli llama-args: unlisted-hash LoRA exits 2 naming file only; missing file exits 2', () => {
  const { p, dir } = cfg();
  const lora = path.join(dir, 'bad.gguf');
  fs.writeFileSync(lora, 'SECRET-CONTENT-123');
  const c2 = cfg({ serviceLoras: [lora] }).p;
  const r = run(['llama-args', '--json', '--config', c2]);
  assert.strictEqual(r.code, 2);
  assert.match(r.err, /bad\.gguf/);
  assert.ok(!r.err.includes('SECRET-CONTENT'));
  const c3 = cfg({ serviceLoras: [path.join(dir, 'gone.gguf')] }).p;
  assert.strictEqual(run(['llama-args', '--config', c3]).code, 2);
  assert.ok(fs.existsSync(p));
});

test('korean sha constant is 64 hex', () => {
  assert.match(KOREAN_LORA_SHA256, /^[0-9a-f]{64}$/);
});

test('llama-args: extraArgs allowlist', () => {
  const p = mergeProfile(base, loadProfile('lab-rtx3060-12g'));
  const build = (extraArgs) => buildLlamaArgs(base, { ...p, extraArgs }, { apiKeyFile: KEY });
  assert.throws(() => build(['--lora-scaled', 'x', '1.0']), /--lora-scaled/);
  assert.throws(() => build(['--lora-init-without-apply']), /--lora-init/);
  assert.throws(() => build(['-m', 'other.gguf']), /-m/);
  assert.throws(() => build(['--hf-repo', 'a/b']), /--hf-repo/);
  assert.throws(() => build(['--foo']), /--foo/);
  assert.throws(() => build(['--threads']), /requires a value/);
  assert.throws(() => build(['--threads', '--host']), /invalid value/);
  assert.throws(() => build(['--no-kv-offload=1']), /no value/);
  assert.deepStrictEqual(build(['--threads', '6']).slice(-4, -2), ['--threads', '6']);
  assert.ok(build(['--batch-size=512', '--no-kv-offload']).includes('--batch-size=512'));
  assert.ok(build(['--no-kv-offload']).includes('--no-kv-offload'));
});

test('cli llama-args: --no-lora omits --lora even when serviceLoras is set (config unchanged)', () => {
  const { dir } = cfg();
  const lora = path.join(dir, 'x.gguf');
  fs.writeFileSync(lora, 'not-allowlisted');
  const c = cfg({ serviceLoras: [lora] }).p;
  assert.strictEqual(run(['llama-args', '--json', '--config', c]).code, 2); // listed but not allowlisted
  const r = run(['llama-args', '--json', '--config', c, '--no-lora']);
  assert.strictEqual(r.code, 0);
  assert.ok(!JSON.parse(r.out).args.includes('--lora'));
  assert.ok(JSON.parse(fs.readFileSync(c, 'utf8')).serviceLoras.length === 1);
});

test('cli lora-gate: records verdict / skipped in the results file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ntis-lg-'));
  const res = path.join(dir, 'test-results.json');
  const wo = path.join(dir, 'q.json');
  fs.writeFileSync(res, JSON.stringify({ passed: true, quality: { gate: { evaluation: { schemaOk: 30, total: 30, hanzi: 0 }, review: { schemaOk: 30, total: 30, hanzi: 0 } } } }));
  fs.writeFileSync(wo, JSON.stringify({ quality: { gate: { evaluation: { schemaOk: 29, total: 30, hanzi: 2 }, review: { schemaOk: 30, total: 30, hanzi: 1 } } } }));
  const r = run(['lora-gate', '--result', res, '--without', wo]);
  assert.strictEqual(r.code, 0);
  const g = JSON.parse(fs.readFileSync(res, 'utf8')).loraGate;
  assert.strictEqual(g.keep, true);
  assert.strictEqual(g.authoritative, true);
  // --quick: same numbers, but indicative only
  const q = JSON.parse(run(['lora-gate', '--result', res, '--without', wo, '--quick']).out);
  assert.deepStrictEqual([q.quick, q.authoritative], [true, false]);
  fs.writeFileSync(wo, JSON.stringify({ quality: { gate: { evaluation: { schemaOk: 1, total: 6, hanzi: 0 }, review: { schemaOk: 1, total: 6, hanzi: 0 } } } }));
  assert.ok(JSON.parse(run(['lora-gate', '--result', res, '--without', wo]).out).inconclusive);
  assert.strictEqual(run(['lora-gate', '--result', res, '--skipped', 'no service LoRA']).code, 0);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(res, 'utf8')).loraGate, { skipped: 'no service LoRA' });
  assert.strictEqual(run(['lora-gate']).code, 2);
});

test('cli lora-gate: --applied merges into the recorded gate', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ntis-lg2-'));
  const res = path.join(dir, 'r.json');
  fs.writeFileSync(res, JSON.stringify({ loraGate: { keep: false, reasons: ['x'] } }));
  assert.strictEqual(run(['lora-gate', '--result', res, '--applied', 'true']).code, 0);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(res, 'utf8')).loraGate, { keep: false, reasons: ['x'], applied: true });
  fs.writeFileSync(res, JSON.stringify({}));
  assert.strictEqual(run(['lora-gate', '--result', res, '--applied', 'true']).code, 2);
});

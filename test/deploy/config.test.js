'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  loadLocalConfig, resolveDataDir, loadProfile, mergeProfile, ConfigError, CONFIG_VERSION,
} = require('../../deploy/lib/config');

function tmpConfig(obj) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ntis-cfg-'));
  const p = path.join(dir, 'local.json');
  fs.writeFileSync(p, JSON.stringify(obj));
  return p;
}
function base(extra = {}) {
  return {
    version: 1,
    dataDir: '%USERPROFILE%\\NTISHelper',
    profile: 'personal-rtx3070-8g',
    llamaServerPath: 'C:\\llama.cpp\\llama-server.exe',
    modelPath: 'C:\\models\\model-00001-of-00002.gguf',
    servicePorts: { llama: 9931, gateway: 8081 },
    serviceLoras: [],
    overrides: {},
    ...extra,
  };
}

test('config: missing file → NOT_CONFIGURED', () => {
  assert.throws(() => loadLocalConfig(path.join(os.tmpdir(), 'nope-ntis', 'local.json')),
    (e) => e instanceof ConfigError && e.code === 'NOT_CONFIGURED');
});

test('config: valid file loads, defaults applied', () => {
  const c = loadLocalConfig(tmpConfig(base()));
  assert.strictEqual(CONFIG_VERSION, 1);
  assert.strictEqual(c.version, 1);
  assert.deepStrictEqual(c.serviceLoras, []);
});

test('config: unknown key rejected', () => {
  assert.throws(() => loadLocalConfig(tmpConfig(base({ bogus: 1 }))),
    (e) => e instanceof ConfigError && e.code === 'INVALID');
  assert.throws(() => loadLocalConfig(tmpConfig(base({ overrides: { nope: 1 } }))),
    (e) => e.code === 'INVALID');
});

test('config: ports must be 1024-65535 and host fixed loopback (no host field accepted)', () => {
  for (const bad of [80, 1023, 65536, 'x', 9931.5]) {
    assert.throws(() => loadLocalConfig(tmpConfig(base({ servicePorts: { llama: bad, gateway: 8081 } }))),
      (e) => e.code === 'INVALID', String(bad));
  }
  assert.throws(() => loadLocalConfig(tmpConfig(base({ servicePorts: { llama: 9931, gateway: 8081, host: '0.0.0.0' } }))),
    (e) => e.code === 'INVALID');
  assert.throws(() => loadLocalConfig(tmpConfig(base({ host: '0.0.0.0' }))), (e) => e.code === 'INVALID');
  loadLocalConfig(tmpConfig(base({ servicePorts: { llama: 1024, gateway: 65535 } })));
});

test('config: dataDir expands %USERPROFILE%', () => {
  const c = loadLocalConfig(tmpConfig(base()));
  const r = resolveDataDir(c, { USERPROFILE: 'C:\\Users\\tester' });
  assert.strictEqual(r, 'C:\\Users\\tester\\NTISHelper');
  assert.strictEqual(c.secretsDir, undefined);
});

test('config: overrides merge over profile', () => {
  const c = loadLocalConfig(tmpConfig(base({ overrides: { ctx: 8192, ctk: 'f16', nCpuMoe: 8 } })));
  const m = mergeProfile(c, loadProfile(c.profile));
  assert.strictEqual(m.ctx, 8192);
  assert.strictEqual(m.ctk, 'f16');
  assert.strictEqual(m.ctv, 'q8_0');
  assert.strictEqual(m.nCpuMoe, 8);
  assert.strictEqual(m.moeCacheMib, 512);
});

test('profile: lab values equal Global Constraints lab flags', () => {
  const p = loadProfile('lab-rtx3060-12g');
  assert.strictEqual(p.ctx, 65536);
  assert.strictEqual(p.ctk, 'q8_0');
  assert.strictEqual(p.ctv, 'q8_0');
  assert.strictEqual(p.ub, 1024);
  assert.strictEqual(p.moeCacheMib, 1024);
  assert.strictEqual(p.fit, true);
  assert.strictEqual(p.minFreeVramMib, 10000);
});

test('profile: personal grid ctx = [16384, 8192, 4096]', () => {
  const p = loadProfile('personal-rtx3070-8g');
  assert.deepStrictEqual(p.grid.ctx, [16384, 8192, 4096]);
  assert.deepStrictEqual(p.grid.kv, ['q8_0', 'f16']);
  assert.deepStrictEqual(p.grid.ub, [512, 256, 1024]);
  assert.deepStrictEqual(p.grid.nCpuMoe, [null, 8, 16, 24]);
  assert.deepStrictEqual(p.grid.parallel, [1, 2]);
  assert.strictEqual(p.minFreeVramMib, 7000);
});

test('profile: unknown name rejected', () => {
  assert.throws(() => loadProfile('../x'), (e) => e instanceof ConfigError);
  assert.throws(() => loadProfile('nonexistent'), (e) => e instanceof ConfigError);
});

test('profile: lab parallel is null (no -np), personal stays 1; override may set null', () => {
  assert.strictEqual(loadProfile('lab-rtx3060-12g').parallel, null);
  assert.strictEqual(loadProfile('personal-rtx3070-8g').parallel, 1);
  const c = loadLocalConfig(tmpConfig(base({ overrides: { parallel: null } })));
  assert.strictEqual(mergeProfile(c, loadProfile(c.profile)).parallel, null);
});

test('config: unresolvable %VAR% in dataDir throws INVALID', () => {
  const c = loadLocalConfig(tmpConfig(base()));
  assert.throws(() => resolveDataDir(c, {}), (e) => e instanceof ConfigError && e.code === 'INVALID');
});

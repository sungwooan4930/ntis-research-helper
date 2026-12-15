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

// I4: the 7000 MiB yield threshold of the personal profile is an unmeasured estimate; local.json must own a PC-specific value.
test('config: overrides.minFreeVramMib is accepted and wins over the profile; invalid values rejected', () => {
  const { resolveConfig, checkOverrides } = require('../../deploy/lib/config');
  const c = loadLocalConfig(tmpConfig(base({ overrides: { minFreeVramMib: 6000 } })));
  assert.strictEqual(c.overrides.minFreeVramMib, 6000);
  assert.strictEqual(loadProfile('personal-rtx3070-8g').minFreeVramMib, 7000);
  assert.strictEqual(resolveConfig(c).effective.minFreeVramMib, 6000);
  assert.strictEqual(resolveConfig(loadLocalConfig(tmpConfig(base()))).effective.minFreeVramMib, 7000);
  for (const bad of [-1, 6000.5, '6000', null]) {
    assert.throws(() => loadLocalConfig(tmpConfig(base({ overrides: { minFreeVramMib: bad } }))),
      (e) => e instanceof ConfigError && e.code === 'INVALID' && /minFreeVramMib/.test(e.message), String(bad));
  }
  assert.deepStrictEqual(checkOverrides({ minFreeVramMib: 0 }), { minFreeVramMib: 0 });
});

// M5: 05-start llama /health wait.
test('config: decideLlamaWaitSec = override > max(180, 2 x measured load) > 300, capped at 480 (worst case 60 mutex + 480 + 30 Gateway stays under the 600 s deadline)', () => {
  const { decideLlamaWaitSec } = require('../../deploy/lib/config');
  assert.deepStrictEqual(decideLlamaWaitSec({}), { sec: 300, source: 'default' });
  assert.deepStrictEqual(decideLlamaWaitSec({ measuredLoadMs: 30000 }), { sec: 180, source: 'measured', measuredLoadMs: 30000 });
  assert.deepStrictEqual(decideLlamaWaitSec({ measuredLoadMs: 150500 }), { sec: 301, source: 'measured', measuredLoadMs: 150500 });
  assert.strictEqual(decideLlamaWaitSec({ measuredLoadMs: 400000 }).sec, 480);
  assert.strictEqual(decideLlamaWaitSec({ overrideSec: 540 }).sec, 480);
  assert.deepStrictEqual(decideLlamaWaitSec({ overrideSec: 420, measuredLoadMs: 30000 }), { sec: 420, source: 'override' });
  const c = loadLocalConfig(tmpConfig(base({ overrides: { llamaWaitSec: 400 } })));
  assert.strictEqual(c.overrides.llamaWaitSec, 400);
  for (const bad of [30, 500, 600, 'x']) {
    assert.throws(() => loadLocalConfig(tmpConfig(base({ overrides: { llamaWaitSec: bad } }))), (e) => e.code === 'INVALID', String(bad));
  }
});

test('cli: llama-wait uses the newest recommended-config.json of the same model file', () => {
  const { main } = require('../../deploy/cli');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ntis-wait-'));
  try {
    const cfg = tmpConfig(base({ dataDir: dir }));
    const run = () => { const o = []; assert.strictEqual(main(['llama-wait', '--config', cfg], { out: (s) => o.push(s), err: () => {} }), 0); return JSON.parse(o[0]); };
    assert.deepStrictEqual(run(), { sec: 300, source: 'default' });
    const put = (ts, obj) => { fs.mkdirSync(path.join(dir, 'reports', ts), { recursive: true }); fs.writeFileSync(path.join(dir, 'reports', ts, 'recommended-config.json'), JSON.stringify(obj)); };
    put('20261215-010000', { modelFile: 'other.gguf', loadMs: 500000 });
    assert.strictEqual(run().source, 'default');
    put('20261215-020000', { modelFile: 'model-00001-of-00002.gguf', loadMs: 120000 });
    assert.deepStrictEqual(run(), { sec: 240, source: 'measured', measuredLoadMs: 120000, from: '20261215-020000' });
    const cfg2 = tmpConfig(base({ dataDir: dir, overrides: { llamaWaitSec: 450 } }));
    const o = []; main(['llama-wait', '--config', cfg2], { out: (s) => o.push(s), err: () => {} });
    assert.deepStrictEqual(JSON.parse(o[0]), { sec: 450, source: 'override' });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

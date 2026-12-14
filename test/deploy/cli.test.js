'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { main } = require('../../deploy/cli');

function run(argv) {
  const o = []; const e = [];
  const code = main(argv, { out: (s) => o.push(s), err: (s) => e.push(s) });
  return { code, out: o.join('\n'), err: e.join('\n') };
}
function cfgFile() {
  const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ntis-cli-')), 'local.json');
  fs.writeFileSync(p, JSON.stringify({
    version: 1, dataDir: 'D:\\data', profile: 'lab-rtx3060-12g',
    llamaServerPath: 'C:\\l.exe', modelPath: 'C:\\m.gguf', servicePorts: { llama: 9931, gateway: 8081 },
  }));
  return p;
}

test('cli: NOT_CONFIGURED exits 3', () => {
  const r = run(['config', '--config', path.join(os.tmpdir(), 'nope-ntis', 'x.json')]);
  assert.strictEqual(r.code, 3);
  assert.match(r.err, /NOT_CONFIGURED/);
});
test('cli: unknown command exits 2', () => {
  assert.strictEqual(run(['bogus']).code, 2);
  assert.strictEqual(run([]).code, 2);
});
test('cli: missing flag value exits 2', () => {
  assert.strictEqual(run(['config', '--config']).code, 2);
});
test('cli: --config honored and config --json includes effective', () => {
  const r = run(['config', '--json', '--config', cfgFile()]);
  assert.strictEqual(r.code, 0);
  const j = JSON.parse(r.out);
  assert.strictEqual(j.dataDir, 'D:\\data');
  assert.strictEqual(j.effective.ctx, 65536);
  assert.strictEqual(j.effective.parallel, null);
});

test('cli: tunnel-gate exits 4 and lists the missing items (no results, no token file)', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ntis-tgcli-'));
  const p = path.join(dataDir, 'local.json');
  fs.writeFileSync(p, JSON.stringify({
    version: 1, dataDir, profile: 'lab-rtx3060-12g',
    llamaServerPath: 'C:\\l.exe', modelPath: 'C:\\m.gguf', servicePorts: { llama: 9931, gateway: 8081 },
  }));
  try {
    const r = run(['tunnel-gate', '--config', p]);
    assert.strictEqual(r.code, 4);
    const j = JSON.parse(r.out);
    assert.strictEqual(j.ok, false);
    assert.deepStrictEqual(j.missing, ['벤치마크 결과 없음', '테스트 결과 없음', 'cloudflared 토큰 파일 없음']);
    assert.match(j.tokenFile, /cloudflared-token\.txt$/);
    assert.strictEqual(run(['tunnel-text', 'confirm']).code, 0);
    assert.strictEqual(run(['tunnel-text', 'bogus']).code, 2);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

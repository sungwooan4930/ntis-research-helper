'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { scanFiles, walkFiles } = require('../../deploy/lib/secret-scan');

function tree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ntis-scan-'));
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  return root;
}
const scan = (files) => { const root = tree(files); return scanFiles(walkFiles(root), { root }); };

test('secret-scan: gsk_ key detected', () => {
  const f = scan({ 'src/a.js': 'const a = 1;\nconst k = "gsk_' + 'abcdefghij1234567890";\n' });
  assert.strictEqual(f.length, 1);
  assert.strictEqual(f[0].file, 'src/a.js');
  assert.strictEqual(f[0].line, 2);
  assert.ok(!JSON.stringify(f).includes('abcdefghij'), 'findings must not echo the secret');
});
test('secret-scan: .gguf detected', () => {
  const f = scan({ 'models/x.gguf': 'GGUF', 'ok.txt': 'fine' });
  assert.deepStrictEqual(f.map((x) => [x.file, x.kind]), [['models/x.gguf', 'gguf-file']]);
});
test('secret-scan: clean tree passes', () => {
  const f = scan({
    'a.js': 'module.exports = 1;\n',
    'README.md': '# hi\nset OPENAI key in .env (see .env.example)\n',
    '.env.example': 'GATEWAY_KEY=\nGROQ_API_KEY=\n',
    'package-lock.json': '{"integrity": "sha512-DxuT1ClnIPts1kQx8FBmkk4BQDTfI5kIzywAaMjQSXfNnra5UFU9PwurXrl+Je3bJ6BGsp/zmshVVFbCmyI+ww=="}',
    'public/index.html': '<meta name="x" content="92e36f59f369b18526d82e1e9045ef11959811c7">',
  });
  assert.deepStrictEqual(f, []);
});
test('secret-scan: .env, local.json, node_modules flagged; .env.example is not', () => {
  const f = scan({ '.env': 'A=1', 'local-gateway/.env': 'B=2', '.env.example': 'A=', 'config/local.json': '{}', 'config/local.example.json': '{}', 'node_modules/x/index.js': '1' });
  const kinds = Object.fromEntries(f.map((x) => [x.file, x.kind]));
  assert.deepStrictEqual(kinds, { '.env': 'env-file', 'local-gateway/.env': 'env-file', 'config/local.json': 'local-config', 'node_modules/x/index.js': 'node_modules' });
});
test('secret-scan: other key shapes (sk-or-, hf_, ghp_, JWT, labelled long secret)', () => {
  const f = scan({
    'a.txt': 'x sk-or-v1-' + 'abcdef1234567890\n',
    'b.txt': 'hf_' + 'A'.repeat(30) + '\n',
    'c.txt': 'ghp_' + 'B'.repeat(30) + '\n',
    'd.txt': 'eyJ' + 'hbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0.abc123\n',
    'e.txt': 'API_SECRET = "' + 'Zq9'.repeat(12) + '"\n',
  });
  assert.deepStrictEqual(f.map((x) => x.file).sort(), ['a.txt', 'b.txt', 'c.txt', 'd.txt', 'e.txt']);
});
test('secret-scan: binary content is not pattern-scanned but names still are', () => {
  const root = tree({});
  fs.writeFileSync(path.join(root, 'blob.bin'), Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from('gsk_' + 'abcdefghij1234567890')]));
  assert.deepStrictEqual(scanFiles(walkFiles(root), { root }), []);
});
test('secret-scan: allowFixtureFiles skips key patterns for exact files only', () => {
  const files = { 'test/fix.test.js': 'const k = "gsk_' + 'abcdefghij1234567890";', 'src/real.js': 'const k = "gsk_' + 'abcdefghij1234567890";' };
  const root = tree(files);
  const f = scanFiles(walkFiles(root), { root, allowFixtureFiles: ['test/fix.test.js'] });
  assert.deepStrictEqual(f.map((x) => x.file), ['src/real.js']);
});

test('secret-scan: PEM private key / token header detected', () => {
  const f = scan({ 'a.txt': '-----BEGIN ' + 'RSA PRIVATE KEY-----\nabc\n', 'b.txt': '-----BEGIN ' + 'OPENSSH PRIVATE KEY-----\n', 'c.txt': '-----BEGIN ' + 'CERTIFICATE-----\n' });
  assert.deepStrictEqual(f.map((x) => [x.file, x.kind]), [['a.txt', 'private-key'], ['b.txt', 'private-key']]);
});
test('secret-scan: labelled base64 secret (TunnelSecret) detected', () => {
  const f = scan({ 'cf.json': '{"AccountTag":"x","TunnelSecret":"' + 'Ab3/+Zq9'.repeat(5) + '=="}' });
  assert.deepStrictEqual(f.map((x) => x.kind), ['long-secret']);
  assert.ok(!JSON.stringify(f).includes('Ab3'));
});
test('secret-scan: *.pem, *.key, cert.pem, secrets/** and *.safetensors by name', () => {
  const f = scan({ 'x/cert.pem': 'x', 'a.key': 'x', 'k.PEM': 'x', 'secrets/gateway-api-key.txt': 'x', 'deep/secrets/a/b.txt': 'x', 'm/lora.safetensors': 'x', 'docs/secrets.md': 'fine', 'src/keys.js': 'fine' });
  assert.deepStrictEqual(Object.fromEntries(f.map((x) => [x.file, x.kind])), {
    'a.key': 'key-file', 'deep/secrets/a/b.txt': 'secrets-dir', 'k.PEM': 'key-file', 'm/lora.safetensors': 'model-file',
    'secrets/gateway-api-key.txt': 'secrets-dir', 'x/cert.pem': 'key-file',
  });
});

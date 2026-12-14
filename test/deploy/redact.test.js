'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { redactReport } = require('../../deploy/lib/redact');

const home = 'C:\\Users\\sungw';

test('redact: home path -> ~ (plain, json-escaped, forward slash, case-insensitive)', () => {
  assert.strictEqual(redactReport('C:\\Users\\sungw\\NTISHelper\\x.gguf', { home }), '~\\NTISHelper\\x.gguf');
  assert.strictEqual(redactReport('C:\\\\Users\\\\sungw\\\\NTISHelper', { home }), '~\\\\NTISHelper');
  assert.strictEqual(redactReport('c:/users/SUNGW/a', { home }), '~/a');
  assert.strictEqual(redactReport('C:\\Users\\sungw2\\a', { home }), 'C:\\Users\\sungw2\\a');
  const json = JSON.stringify({ p: 'C:\\Users\\sungw\\a' });
  assert.ok(!redactReport(json, { home }).includes('sungw'));
});

test('redact: api key patterns removed', () => {
  const s = 'k1=gsk_abcdefghijklmnop1234 k2=sk-or-v1-abcdef1234567890 k3=sk-abcdef1234567890abcd Authorization: Bearer abc.def-123_xyz';
  const r = redactReport(s, { home });
  assert.ok(!/gsk_abc|sk-or-v1|sk-abcdef|abc\.def/.test(r), r);
  assert.ok(r.includes('[REDACTED]'));
  const hex = 'a'.repeat(31) + 'b' + '0123456789';
  assert.strictEqual(redactReport(`t=${hex}`, { home }), 't=[REDACTED]');
  assert.strictEqual(redactReport('t=AbCdEfGh1234567890AbCdEfGh1234567890Zz', { home }), 't=[REDACTED]');
});

test('redact: nested objects and arrays, same type back', () => {
  const o = { a: { b: ['C:\\Users\\sungw\\x', { k: 'gsk_abcdefghijklmnop1234' }] }, n: 5, t: true, z: null };
  const r = redactReport(o, { home });
  assert.deepStrictEqual(r, { a: { b: ['~\\x', { k: '[REDACTED]' }] }, n: 5, t: true, z: null });
  assert.strictEqual(typeof redactReport('x', { home }), 'string');
  assert.strictEqual(o.a.b[0], 'C:\\Users\\sungw\\x'); // input not mutated
});

test('redact: normal numbers/model names/short hex untouched', () => {
  const o = {
    model: 'Qwen3-35B-A3B-Instruct-UD-IQ2_XXS-00001-of-00002.gguf',
    gpu: 'NVIDIA GeForce RTX 3070', mem: 8192, ver: 'version: 13171 (commit 88405c1af)',
    path: 'D:\\models\\x.gguf',
  };
  assert.deepStrictEqual(redactReport(o, { home }), o);
});

test('redact: values under key sha256 are kept', () => {
  const h = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
  const r = redactReport({ loras: [{ sha256: h, note: h }] }, { home });
  assert.strictEqual(r.loras[0].sha256, h);
  assert.strictEqual(r.loras[0].note, '[REDACTED]');
});

test('redact: forward-slash paths are not mistaken for keys', () => {
  const p = 'C:/Users/sungw/NTISHelper/reports/20261214/diagnostics.json';
  assert.strictEqual(redactReport(p, { home }), '~/NTISHelper/reports/20261214/diagnostics.json');
  assert.strictEqual(redactReport('D:/models/Qwen4-35B-A3B-UD-IQ2_XXS/x.gguf', { home }), 'D:/models/Qwen4-35B-A3B-UD-IQ2_XXS/x.gguf');
});

test('redact: sk-/gsk_ need a left boundary (risk-assessment, task-planning kept)', () => {
  for (const s of ['risk-assessment-notes-2026', 'task-planning-document-v2', 'desk-gsk_abcdefghijklmnop1234x'.slice(0, 5)]) {
    assert.strictEqual(redactReport(s, { home }), s);
  }
  assert.strictEqual(redactReport('key sk-abcdef1234567890abcd', { home }), 'key [REDACTED]');
});

test('redact: hf_/ghp_/github_pat_/AIza/JWT/generic tokens masked', () => {
  const t40 = 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8s9T0';
  const cases = [
    'hf_' + 'AbCdEfGhIjKlMnOpQrStUvWxYz012345',
    'ghp_' + 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789',
    'github_pat_11ABCDEFG0abcdefghij_klmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ',
    'AIzaSyA-abcdefghijklmnopqrstuvwxyz01234',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
    t40,
    'abc_' + 'Zx9'.repeat(10),
  ];
  for (const c of cases) assert.strictEqual(redactReport(`tok=${c} end`, { home }), 'tok=[REDACTED] end', c);
  assert.strictEqual(redactReport({ t: t40 }, { home }).t, '[REDACTED]');
});

test('redact: model filenames and sha256 survive generic rule', () => {
  const name = 'Qwen4-35B-A3B-UD-IQ2_XXS-00001-of-00002.gguf';
  assert.strictEqual(redactReport(name, { home }), name);
  assert.strictEqual(redactReport({ p: 'C:\\LocalLLM\\models\\' + name }, { home }).p, 'C:\\LocalLLM\\models\\' + name);
  const h = 'b126f7b39ce909caab34ba9ab9eb5eb5d69d360bbd56f5367326f49e48979554';
  assert.strictEqual(redactReport({ sha256: h }, { home }).sha256, h);
  assert.strictEqual(redactReport({ file: 'qwen4-35b-a3b-multilingual-fix.gguf', sha256: h }, { home }).file, 'qwen4-35b-a3b-multilingual-fix.gguf');
});

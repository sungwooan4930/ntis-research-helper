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

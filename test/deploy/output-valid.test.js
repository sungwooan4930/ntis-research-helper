'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { outputRowValid } = require('../../deploy/lib/output-valid');

const good = { status: 200, provider: 'local', schemaOk: true, han: false, hasRequestId: true };
test('output-valid: hanzi-containing but schema-valid output is valid', () => {
  assert.strictEqual(outputRowValid({ ...good, han: true }), true);
  assert.strictEqual(outputRowValid(good), true);
});
test('output-valid: status, provider, schema and request id still required', () => {
  assert.strictEqual(outputRowValid({ ...good, status: 500 }), false);
  assert.strictEqual(outputRowValid({ ...good, provider: 'groq' }), false);
  assert.strictEqual(outputRowValid({ ...good, schemaOk: false }), false);
  assert.strictEqual(outputRowValid({ ...good, hasRequestId: false }), false);
  assert.strictEqual(outputRowValid(null), false);
});

'use strict';
const fs = require('node:fs');
const { jsonAscii } = require('./json-ascii');

// LoRA keep condition (Global Constraints, verbatim):
//   "LoRA 유지 조건: 30건 스키마 성공 ≥29/30 AND 한자 0건 AND LoRA 없는 설정보다 두 지표 모두 나쁘지 않음."
// Inputs: { schemaOk, total, hanzi } measured on the same quality set with the service LoRA(s) and without.
//   schemaOk = responses that passed the output schema, total = requests, hanzi = responses containing Han characters.
// The 29/30 bar is a ratio, so it scales with total (60 requests -> 58). Equal to "without" is not worse.
const MIN_OK_NUM = 29;
const MIN_OK_DEN = 30;

function check(name, r) {
  if (!r || typeof r !== 'object') throw new TypeError(`${name} is required`);
  for (const k of ['schemaOk', 'total', 'hanzi']) {
    if (!Number.isInteger(r[k]) || r[k] < 0) throw new RangeError(`${name}.${k} must be a non-negative integer`);
  }
  if (r.total <= 0) throw new RangeError(`${name}.total must be > 0`);
  if (r.schemaOk > r.total) throw new RangeError(`${name}.schemaOk exceeds total`);
}

function evaluateLoraGate(withLora, without) {
  check('withLora', withLora);
  check('without', without);
  if (withLora.total !== without.total) throw new RangeError('withLora and without must use the same total');
  const reasons = [];
  if (withLora.schemaOk * MIN_OK_DEN < MIN_OK_NUM * withLora.total) {
    reasons.push(`schema success ${withLora.schemaOk}/${withLora.total} is below ${MIN_OK_NUM}/${MIN_OK_DEN}`);
  }
  if (withLora.hanzi > 0) reasons.push(`hanzi responses ${withLora.hanzi} (must be 0)`);
  if (withLora.schemaOk < without.schemaOk) {
    reasons.push(`schema success ${withLora.schemaOk}/${withLora.total} is worse than without LoRA ${without.schemaOk}/${without.total}`);
  }
  if (withLora.hanzi > without.hanzi) {
    reasons.push(`hanzi ${withLora.hanzi} is worse than without LoRA ${without.hanzi}`);
  }
  return { keep: reasons.length === 0, reasons };
}

// Writes { loraGate } into an existing results JSON (atomic). gate = evaluateLoraGate result + counts, or { skipped: reason }.
function recordGate(file, gate) {
  const j = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
  j.loraGate = gate;
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, jsonAscii(j));
  fs.renameSync(tmp, file);
  return j;
}

module.exports = { evaluateLoraGate, recordGate, MIN_OK_NUM, MIN_OK_DEN };

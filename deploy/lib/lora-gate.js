'use strict';
const fs = require('node:fs');
const { jsonAscii } = require('./json-ascii');

// LoRA keep condition (Global Constraints, revised 2026-12-15 after the personal-PC run where 1/30 review responses with
// the LoRA had Han characters vs 12/30 without, and the old "0 hanzi" rule recommended removing the LoRA):
//   "LoRA 유지 조건: 30건 스키마 성공 ≥29/30 AND (한자 0건 OR (한자 ≤ LoRA 없음의 절반 AND 한자 ≤ 전체의 10%))
//    AND LoRA 없는 설정보다 두 지표 모두 나쁘지 않음."
// Inputs: per task { schemaOk, total, hanzi, errors? } measured on the same quality set with the service LoRA(s) and without.
//   schemaOk = responses that passed the output schema, total = requests, hanzi = responses containing Han characters,
//   errors = requests that failed WITHOUT an invalid model output (timeouts, connection/server errors; default 0).
// Request errors say how busy the PC was, not how good the LoRA is (2026-12-15: one 30 s timeout while the PC was slow
// flipped the verdict to "drop"), so both quality bars are judged on the answered requests (total - errors). If more
// than MAX_ERROR_PCT % of either side errored the run is inconclusive (throws; the CLI records { inconclusive }).
// The 29/30 bar is a ratio, so it scales with the answered count (6 cases -> 6/6). Equal to "without" is not worse.
const MIN_OK_NUM = 29;
const MIN_OK_DEN = 30;
// Non-zero hanzi is tolerated only when the LoRA clearly helps: at most 1/HANZI_MAX_RATIO_OF_WITHOUT of the without-LoRA
// count AND at most HANZI_MAX_PCT % of the requests (30 cases -> at most 3).
const HANZI_MAX_RATIO_OF_WITHOUT = 2;
const HANZI_MAX_PCT = 10;
const MAX_ERROR_PCT = 10;

function hanziAcceptable(withLora, without) {
  if (withLora.hanzi === 0) return true;
  return withLora.hanzi * HANZI_MAX_RATIO_OF_WITHOUT <= without.hanzi && withLora.hanzi * 100 <= HANZI_MAX_PCT * answered(withLora);
}

const TASK_NAMES = ['evaluation', 'review'];

const errorsOf = (r) => (r.errors === undefined ? 0 : r.errors);
const answered = (r) => r.total - errorsOf(r);

function check(name, r) {
  if (!r || typeof r !== 'object') throw new TypeError(`${name} is required`);
  for (const k of ['schemaOk', 'total', 'hanzi']) {
    if (!Number.isInteger(r[k]) || r[k] < 0) throw new RangeError(`${name}.${k} must be a non-negative integer`);
  }
  if (r.errors !== undefined && (!Number.isInteger(r.errors) || r.errors < 0)) throw new RangeError(`${name}.errors must be a non-negative integer`);
  if (r.total <= 0) throw new RangeError(`${name}.total must be > 0`);
  if (r.schemaOk + errorsOf(r) > r.total) throw new RangeError(`${name}.schemaOk + errors exceeds total`);
  if (errorsOf(r) * 100 > MAX_ERROR_PCT * r.total) {
    throw new RangeError(`${name}: ${errorsOf(r)}/${r.total} requests failed (timeouts etc.), more than ${MAX_ERROR_PCT}% - rerun when the PC is idle`);
  }
}

// One task: the keep condition on its own counts.
function evaluateTask(name, withLora, without) {
  check(`withLora.${name}`, withLora);
  check(`without.${name}`, without);
  if (withLora.total !== without.total) throw new RangeError(`withLora and without must use the same total (${name})`);
  const reasons = [];
  if (withLora.schemaOk * MIN_OK_DEN < MIN_OK_NUM * answered(withLora)) {
    reasons.push(`${name}: schema success ${withLora.schemaOk}/${answered(withLora)} answered is below ${MIN_OK_NUM}/${MIN_OK_DEN}`);
  }
  if (!hanziAcceptable(withLora, without)) {
    reasons.push(`${name}: hanzi responses ${withLora.hanzi} (must be 0, or <= half of without LoRA ${without.hanzi} and <= ${HANZI_MAX_PCT}% of ${answered(withLora)} answered)`);
  }
  // invalid outputs among answered requests; request errors are excluded on both sides
  const invalidWith = answered(withLora) - withLora.schemaOk;
  const invalidWithout = answered(without) - without.schemaOk;
  if (invalidWith > invalidWithout) {
    reasons.push(`${name}: invalid outputs ${invalidWith} is worse than without LoRA ${invalidWithout}`);
  }
  if (withLora.hanzi > without.hanzi) {
    reasons.push(`${name}: hanzi ${withLora.hanzi} is worse than without LoRA ${without.hanzi}`);
  }
  return reasons;
}

// withLora / without = { evaluation: {schemaOk,total,hanzi}, review: {...} }. The condition is evaluated PER TASK and
// ANDed: a failure in one task is never offset by the other (28/30 evaluation + 30/30 review -> drop).
function evaluateLoraGate(withLora, without) {
  if (!withLora || typeof withLora !== 'object') throw new TypeError('withLora is required');
  if (!without || typeof without !== 'object') throw new TypeError('without is required');
  const reasons = [];
  for (const t of TASK_NAMES) reasons.push(...evaluateTask(t, withLora[t], without[t]));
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

module.exports = { TASK_NAMES, evaluateLoraGate, recordGate, MIN_OK_NUM, MIN_OK_DEN, HANZI_MAX_RATIO_OF_WITHOUT, HANZI_MAX_PCT, MAX_ERROR_PCT };

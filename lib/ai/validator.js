'use strict';

// 모델 출력 검증: JSON 파싱 → Ajv 스키마 → 의미 검증/정규화.

const Ajv = require('ajv');
const { AIError } = require('./errors');
const { TASKS, isAllowedTask } = require('./tasks');

const ajv = new Ajv({ removeAdditional: true, allErrors: false });
const validators = {};
for (const name of Object.keys(TASKS)) validators[name] = ajv.compile(TASKS[name].schema);

const invalid = (msg) => new AIError('INVALID_OUTPUT', msg);

function parseRaw(raw) {
  if (typeof raw !== 'string') {
    if (raw === null || typeof raw !== 'object') throw invalid('모델 출력 형식이 올바르지 않습니다.');
    try {
      return JSON.parse(JSON.stringify(raw)); // 깊은 복사 (Ajv removeAdditional이 원본을 변경하지 않도록)
    } catch {
      throw invalid('모델 출력 형식이 올바르지 않습니다.');
    }
  }
  let s = raw.trim();
  const m = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n?```$/.exec(s);
  if (m) s = m[1].trim();
  try {
    return JSON.parse(s);
  } catch {
    throw invalid('모델 출력이 JSON 형식이 아닙니다.');
  }
}

// 목록이 정한 개수보다 길면 앞에서부터 쓴다(개수만 어긋난 응답을 통째로 버리지 않는다)
const LIST_LIMITS = {
  review: { strengths: 2, weaknesses: 3, edits: 5 },
  review_summary: { strengths: 5, weaknesses: 7 },
};
function clipLists(task, data) {
  if (!data || typeof data !== 'object') return;
  for (const [key, max] of Object.entries(LIST_LIMITS[task] || {})) {
    if (Array.isArray(data[key])) data[key] = data[key].slice(0, max);
  }
}

function normalizeKeywords(list) {
  const seen = new Set();
  const out = [];
  for (const k of list) {
    const t = k.trim();
    if (!t || /[\r\n]/.test(t) || [...t].length > 30 || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
    if (out.length === 5) break;
  }
  return out;
}

function validateOutput(task, raw, { finishReason } = {}) {
  if (!isAllowedTask(task)) throw invalid('알 수 없는 작업입니다.');
  if (finishReason === 'length') throw invalid('모델 출력이 길이 제한으로 잘렸습니다.');
  const data = parseRaw(raw);
  clipLists(task, data);
  if (!validators[task](data)) throw invalid('모델 출력이 스키마에 맞지 않습니다.');
  if (task === 'keywords') {
    data.keywords = normalizeKeywords(data.keywords);
    if (data.keywords.length === 0) throw invalid('유효한 키워드가 없습니다.');
  }
  return { data, warnings: [] };
}

module.exports = { validateOutput };

'use strict';

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function homeRegex(home) {
  if (!home) return null;
  const parts = String(home).split(/[\\/]+/).filter(Boolean);
  if (!parts.length) return null;
  // Separator may be \, \\ (JSON-escaped) or /.
  const body = parts.map(escapeRe).join('(?:\\\\\\\\|\\\\|/)');
  const lead = /^[\\/]{2}/.test(String(home)) ? '(?:\\\\\\\\|\\\\|/){2}' : '';
  return new RegExp(lead + body + '(?![A-Za-z0-9_-])', 'gi');
}

const LB = '(?<![A-Za-z0-9])';
const KEY_PATTERNS = [
  new RegExp(LB + 'gsk_[A-Za-z0-9]{10,}', 'g'),
  new RegExp(LB + 'sk-or-[A-Za-z0-9_-]{8,}', 'g'),
  new RegExp(LB + 'sk-[A-Za-z0-9_-]{16,}', 'g'),
  new RegExp(LB + 'hf_[A-Za-z0-9]{20,}', 'g'),
  new RegExp(LB + 'gh[pousr]_[A-Za-z0-9]{20,}', 'g'),
  new RegExp(LB + 'github_pat_[A-Za-z0-9_]{20,}', 'g'),
  new RegExp(LB + 'AIza[A-Za-z0-9_-]{30,}', 'g'),
  new RegExp(LB + 'eyJ[A-Za-z0-9_-]{8,}(?:\\.[A-Za-z0-9_-]+){0,2}', 'g'),
  /Bearer\s+[A-Za-z0-9._~+\/=-]+/gi,
];
const HEX_RE = /(?<![A-Za-z0-9])[0-9a-fA-F]{32,}(?![A-Za-z0-9])/g;
// Generic long token: needs letters and digits, fewer than 3 hyphens, not part of a dotted filename.
const GENERIC_RE = /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{32,}(?![A-Za-z0-9_-])/g;

function redactString(s, re, { keepHex }) {
  let out = s;
  if (re) out = out.replace(re, '~');
  for (const p of KEY_PATTERNS) out = out.replace(p, '[REDACTED]');
  if (!keepHex) {
    out = out.replace(HEX_RE, '[REDACTED]');
    out = out.replace(GENERIC_RE, (m, off, whole) => {
      if (!/[A-Za-z]/.test(m) || !/[0-9]/.test(m)) return m;
      if ((m.match(/-/g) || []).length >= 3) return m;
      const before = whole[off - 1];
      const after = whole[off + m.length];
      if (before === '.' || (after === '.' && /[A-Za-z0-9]/.test(whole[off + m.length + 1] || ''))) return m;
      return '[REDACTED]';
    });
  }
  return out;
}

function walk(v, re, keepHex) {
  if (typeof v === 'string') return redactString(v, re, { keepHex });
  if (Array.isArray(v)) return v.map((x) => walk(x, re, keepHex));
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, val] of Object.entries(v)) o[k] = walk(val, re, k === 'sha256' && typeof val === 'string');
    return o;
  }
  return v;
}

function redactReport(input, { home } = {}) {
  return walk(input, homeRegex(home), false);
}

// Provider-key shapes only (no Bearer / hex / generic heuristics): shared with deploy/lib/secret-scan.js.
const PREFIX_KEY_PATTERNS = KEY_PATTERNS.filter((p) => !/^Bearer/.test(p.source));

module.exports = { redactReport, PREFIX_KEY_PATTERNS };

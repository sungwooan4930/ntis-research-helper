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

const KEY_PATTERNS = [
  /gsk_[A-Za-z0-9]{10,}/g,
  /sk-or-[A-Za-z0-9_-]{8,}/g,
  /sk-[A-Za-z0-9_-]{16,}/g,
  /Bearer\s+[A-Za-z0-9._~+\/=-]+/gi,
];
const HEX_RE = /(?<![A-Za-z0-9])[0-9a-fA-F]{32,}(?![A-Za-z0-9])/g;
const B64_RE = /(?<![A-Za-z0-9+\/])[A-Za-z0-9+\/]{32,}={0,2}(?![A-Za-z0-9+\/])/g;

function redactString(s, re, { keepHex }) {
  let out = s;
  if (re) out = out.replace(re, '~');
  for (const p of KEY_PATTERNS) out = out.replace(p, '[REDACTED]');
  if (!keepHex) {
    out = out.replace(HEX_RE, '[REDACTED]');
    out = out.replace(B64_RE, (m) => (/[A-Z]/.test(m) && /[a-z]/.test(m) && /[0-9]/.test(m) ? '[REDACTED]' : m));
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

module.exports = { redactReport };

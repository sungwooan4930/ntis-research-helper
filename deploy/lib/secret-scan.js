'use strict';
// Release-package content scan: key patterns (shared with redact.js), secret-bearing file names, models, node_modules.
// Findings carry file, line and kind only; the matched text is never returned or printed.
const fs = require('node:fs');
const path = require('node:path');
const { PREFIX_KEY_PATTERNS } = require('./redact');

// Labelled long secret: NAME = "<32+ token chars containing letters and digits>" (generic 32+ rule, low false-positive form).
const LABELLED_RE = /(?:key|token|secret|passw(?:or)?d|credential)[A-Za-z0-9_]*["']?\s*[:=]\s*["']?(?=[A-Za-z0-9_+\/=-]*[A-Za-z])(?=[A-Za-z0-9_+\/=-]*[0-9])[A-Za-z0-9_+\/=-]{32,}(?![A-Za-z0-9_+\/=-])/i;
const PEM_RE = /-----BEGIN [A-Z ]*(?:PRIVATE KEY|TOKEN)-----/;
const KEY_RES = PREFIX_KEY_PATTERNS.map((p) => new RegExp(p.source, p.flags.replace('g', '')));
const MAX_SCAN_BYTES = 4 * 1024 * 1024;

// Exact files that legitimately contain fake keys as test fixtures. Their name rules still apply.
const DEFAULT_FIXTURE_FILES = [
  'test/deploy/redact.test.js',
  'test/deploy/report.test.js',
  'test/deploy/secret-scan.test.js',
];

function walkFiles(root) {
  const out = [];
  (function rec(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) rec(p);
      else if (e.isFile()) out.push(p);
    }
  })(root);
  return out.sort();
}

function nameKind(rel) {
  const parts = rel.split('/');
  const base = parts[parts.length - 1];
  if (parts.includes('node_modules')) return 'node_modules';
  if (/\.gguf$/i.test(base)) return 'gguf-file';
  if (/\.safetensors$/i.test(base)) return 'model-file';
  if (/\.(pem|key)$/i.test(base)) return 'key-file';
  if (parts.slice(0, -1).includes('secrets')) return 'secrets-dir';
  if (base === '.env' || (/^\.env\./i.test(base) && !/^\.env\.(example|sample|template)$/i.test(base))) return 'env-file';
  if (/^config\/local\.json$/i.test(rel)) return 'local-config';
  return null;
}

function contentKinds(line) {
  const kinds = [];
  for (const re of KEY_RES) {
    if (re.test(line)) { kinds.push('api-key'); break; }
  }
  if (!kinds.length && PEM_RE.test(line)) kinds.push('private-key');
  if (!kinds.length && LABELLED_RE.test(line)) kinds.push('long-secret');
  return kinds;
}

// paths: absolute file paths. opts.root names them relative (forward slashes). Returns [{file, line, kind}].
function scanFiles(paths, { root, allowFixtureFiles = DEFAULT_FIXTURE_FILES } = {}) {
  const findings = [];
  const fixtures = new Set(allowFixtureFiles.map((f) => f.replace(/\\/g, '/')));
  const seenName = new Set();
  for (const abs of paths) {
    const rel = (root ? path.relative(root, abs) : abs).split(path.sep).join('/');
    const nk = nameKind(rel);
    if (nk) {
      // one finding per top-level node_modules is enough noise-wise: report each distinct directory root once
      const key = nk === 'node_modules' ? `${nk}:${rel.split('node_modules')[0]}` : `${nk}:${rel}`;
      if (!seenName.has(key)) { seenName.add(key); findings.push({ file: rel, line: 0, kind: nk }); }
      if (nk === 'node_modules') continue;
    }
    if (fixtures.has(rel)) continue;
    let buf;
    try {
      const st = fs.statSync(abs);
      if (st.size > MAX_SCAN_BYTES) continue;
      buf = fs.readFileSync(abs);
    } catch { continue; }
    if (buf.subarray(0, 8192).includes(0)) continue; // binary
    const lines = buf.toString('utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      for (const kind of contentKinds(lines[i])) findings.push({ file: rel, line: i + 1, kind });
    }
  }
  return findings;
}

module.exports = { scanFiles, walkFiles, nameKind, DEFAULT_FIXTURE_FILES };

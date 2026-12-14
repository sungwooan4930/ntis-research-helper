'use strict';
// Capability check for a llama-server binary, based on its `--help` / `--version` text.
// The service needs a recent official build; older builds lack flags we pass (see llama-args.js).

const REQUIRED_FLAGS = Object.freeze([
  '--api-key-file', '--jinja', '--load-mode', '--lazy-mode', '--moe-cache-mib',
  '--n-cpu-moe', '-fa', '-ctk', '-ctv', '-ub', '-np', '--fit',
]);
// Build the flags above were verified against (lab llama.cpp).
const MIN_BUILD = 13171;

// Option lines start at column 0 with the flag column ("-fa,   --flash-attn [on|off|auto]   description").
// Continuation lines are indented and ignored, so flags mentioned in descriptions are not counted.
function parseHelp(text) {
  const flags = new Set();
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!/^-/.test(line)) continue;
    const col = line.replace(/,\s+/g, ',').split(/\s{2,}/)[0];
    for (const piece of col.split(',')) {
      const tok = piece.trim().split(/\s+/)[0];
      if (/^-{1,2}[A-Za-z0-9][\w-]*$/.test(tok)) flags.add(tok);
    }
  }
  return flags;
}

function missingFlags(text) {
  const have = parseHelp(text);
  return REQUIRED_FLAGS.filter((f) => !have.has(f));
}

// 'version: 1.1.1-dev (build 13171, commit 88405c1af)' -> 13171 ; unknown format -> null.
function parseBuild(versionText) {
  const m = /\(build\s+(\d+)/i.exec(String(versionText || ''));
  return m ? Number(m[1]) : null;
}

// Official Windows CUDA zips: cuda-12.4 runs on any driver >= CUDA 12.4. The cuda-13.x build needs a driver
// that reports CUDA >= 13.5 (a 13.0 driver cannot run it). Below 12.4: unsupported -> null.
function pickCudaAsset(driverCudaVersion) {
  const m = /^(\d+)\.(\d+)/.exec(String(driverCudaVersion || '').trim());
  if (!m) return null;
  const v = Number(m[1]) * 100 + Number(m[2]);
  if (v >= 1305) return 'cuda-13.x';
  if (v >= 1204) return 'cuda-12.4';
  return null;
}

module.exports = { REQUIRED_FLAGS, MIN_BUILD, parseHelp, missingFlags, parseBuild, pickCudaAsset };

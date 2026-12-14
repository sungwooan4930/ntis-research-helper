'use strict';
const fs = require('node:fs');
const crypto = require('node:crypto');

// sha256 of the lab-validated Korean fix LoRA (C:\LocalLLM\models\lora\qwen4-35b-a3b-multilingual-fix.gguf).
const KOREAN_LORA_SHA256 = 'b126f7b39ce909caab34ba9ab9eb5eb5d69d360bbd56f5367326f49e48979554';
const ALLOWED_LORA_SHA256 = Object.freeze([KOREAN_LORA_SHA256]);

// Streaming (chunked, synchronous) hash: LoRA files can be large. Returns null if the file is missing/unreadable.
function sha256File(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    return null;
  }
  try {
    const h = crypto.createHash('sha256');
    const buf = Buffer.allocUnsafe(1 << 20);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      h.update(buf.subarray(0, n));
    }
    return h.digest('hex');
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

const norm = (p) => String(p).replace(/\//g, '\\').toLowerCase();

// entries: [{path, sha256}] (sha256 null/undefined = file missing). A LoRA is accepted only if it is listed in
// config.serviceLoras AND its hash is on the allowlist (opts.allowed overrides it for tests).
function checkServiceLoras(entries, config, opts = {}) {
  const allowed = new Set((opts.allowed || ALLOWED_LORA_SHA256).map((h) => h.toLowerCase()));
  const listed = new Set(((config && config.serviceLoras) || []).map(norm));
  const rejected = [];
  for (const e of entries || []) {
    if (!listed.has(norm(e.path))) rejected.push({ path: e.path, reason: 'not listed in serviceLoras' });
    else if (!e.sha256) rejected.push({ path: e.path, reason: 'file missing or unreadable' });
    else if (!allowed.has(String(e.sha256).toLowerCase())) rejected.push({ path: e.path, reason: 'sha256 not in the service LoRA allowlist' });
  }
  return { ok: rejected.length === 0, rejected };
}

module.exports = { KOREAN_LORA_SHA256, ALLOWED_LORA_SHA256, sha256File, checkServiceLoras };

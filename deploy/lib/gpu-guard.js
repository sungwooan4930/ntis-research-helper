'use strict';

// Pure GPU-yield decision. The PowerShell side gathers facts (Win32_Process list, nvidia-smi free VRAM)
// and passes them in; this module has no I/O.
//   processes: [{pid, name, commandLine}]  all running processes (or at least candidates)
//   servicePids: [number]                  PIDs that belong to this service (never foreign)
//   freeVramMib: number|null               null/undefined = unknown (no nvidia-smi) -> not blocking
//   minFreeVramMib: number                 from the hardware profile
// Returns { ok, reason: 'FOREIGN_LLAMA' | 'LOW_VRAM' | null }.
function isLlamaServer(p) {
  const name = String((p && p.name) || '').toLowerCase().replace(/\.exe$/, '');
  return name === 'llama-server';
}

function decideGpu({ processes = [], servicePids = [], freeVramMib = null, minFreeVramMib = 0 } = {}) {
  const own = new Set((servicePids || []).map(Number));
  if ((processes || []).some((p) => isLlamaServer(p) && !own.has(Number(p.pid)))) {
    return { ok: false, reason: 'FOREIGN_LLAMA' };
  }
  if (typeof freeVramMib === 'number' && Number.isFinite(freeVramMib) && freeVramMib < minFreeVramMib) {
    return { ok: false, reason: 'LOW_VRAM' };
  }
  return { ok: true, reason: null };
}

module.exports = { decideGpu, isLlamaServer };

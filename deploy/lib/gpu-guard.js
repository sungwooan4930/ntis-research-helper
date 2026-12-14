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

// Korean yield text for the console / watchdog log (PowerShell sources stay ASCII). LOW_VRAM is about free GPU memory, not
// about a chat server: it names the measured and required MiB and the local.json override (I4). null when ok.
function gpuYieldText({ reason, freeVramMib = null, minFreeVramMib = null } = {}) {
  if (reason === 'FOREIGN_LLAMA') {
    return '다른 llama-server(개인 채팅 서버 등)가 GPU를 쓰고 있습니다. 개인 채팅 서버(또는 GPU를 쓰는 프로그램)를 먼저 종료하세요.';
  }
  if (reason === 'LOW_VRAM') {
    const free = Number.isFinite(freeVramMib) ? `${freeVramMib} MiB` : '알 수 없음';
    const need = Number.isFinite(minFreeVramMib) ? `${minFreeVramMib} MiB` : '알 수 없음';
    return `GPU 여유 메모리가 부족합니다: 현재 ${free}, 필요 ${need}. GPU 메모리를 쓰는 프로그램(게임, 영상, 하드웨어 가속 브라우저 등)을 닫으세요. `
      + '아무것도 켜 두지 않았는데도 부족하면 config\\local.json의 "overrides"에 "minFreeVramMib"를 현재 값보다 조금 낮게 넣으세요(START-HERE "문제 해결" 참고).';
  }
  return null;
}

module.exports = { decideGpu, isLlamaServer, gpuYieldText };

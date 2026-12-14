'use strict';
// Memory sampler for 03-optimize: one PowerShell spawn per sample (two CIM queries + nvidia-smi).
// Samples contain numbers only (MiB); no process names, paths or prompt text.
const { execFile } = require('node:child_process');

const PS_SCRIPT = [
  "$ErrorActionPreference='SilentlyContinue'",
  '$os=Get-CimInstance Win32_OperatingSystem',
  '$pf=@(Get-CimInstance Win32_PageFileUsage)',
  '$v=$null',
  "$s=Get-Command nvidia-smi",
  "if($s){$v=(& $s.Source '--query-gpu=memory.used' '--format=csv,noheader,nounits' 2>$null | Select-Object -First 1)}",
  '$p=$null',
  'if($pf.Count -gt 0){$p=($pf | Measure-Object CurrentUsage -Sum).Sum}',
  "[pscustomobject]@{a=$os.FreePhysicalMemory;p=$p;v=$v} | ConvertTo-Json -Compress",
].join(';');

const num = (x) => {
  const n = Number(String(x === null || x === undefined ? '' : x).trim());
  return String(x === null || x === undefined ? '' : x).trim() !== '' && Number.isFinite(n) ? n : null;
};

// stdout of PS_SCRIPT -> {availRamMib, pagefileUsedMib, vramUsedMib}. FreePhysicalMemory is in KiB.
function parseSample(stdout) {
  const j = JSON.parse(String(stdout).replace(/^﻿/, '').trim());
  const kib = num(j.a);
  return {
    availRamMib: kib === null ? null : Math.round(kib / 1024),
    pagefileUsedMib: num(j.p),
    vramUsedMib: num(j.v),
  };
}

function sampleOnce({ timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS_SCRIPT],
      { windowsHide: true, timeout: timeoutMs }, (e, out) => {
        if (e) return reject(e);
        try { resolve(parseSample(out)); } catch (pe) { reject(pe); }
      });
  });
}

// Samples back to back; the next sample starts intervalMs after the previous one started (or right away if a
// spawn took longer). stop() resolves {samples, intervalMs, errors}.
function startSampler(intervalMs = 1000, { sample = sampleOnce } = {}) {
  const samples = [];
  let errors = 0;
  let stopped = false;
  let timer = null;
  let wake = null;
  const loop = (async () => {
    while (!stopped) {
      const t0 = Date.now();
      try { samples.push({ t: t0, ...(await sample()) }); } catch { errors++; }
      const wait = Math.max(0, intervalMs - (Date.now() - t0));
      if (stopped) break;
      await new Promise((r) => { wake = r; timer = setTimeout(r, wait); });
    }
  })();
  return {
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      if (wake) wake();
      await loop;
      return { samples, intervalMs, errors };
    },
  };
}

// Measure the spawn cost of sampleOnce; 1 s target interval, 2 s if a single sample costs more than ~1 s.
async function chooseInterval({ sample = sampleOnce, rounds = 3 } = {}) {
  const costs = [];
  for (let i = 0; i < rounds; i++) {
    const t0 = Date.now();
    await sample();
    costs.push(Date.now() - t0);
  }
  const mean = costs.reduce((a, b) => a + b, 0) / costs.length;
  return { intervalMs: mean > 1000 ? 2000 : 1000, spawnCostMs: Math.round(mean) };
}

module.exports = { sampleOnce, startSampler, chooseInterval, parseSample, PS_SCRIPT };

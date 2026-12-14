#!/usr/bin/env node
'use strict';
const path = require('node:path');
const { DEFAULT_CONFIG_PATH, ConfigError, loadLocalConfig, resolveConfig, checkOverrides, decideLlamaWaitSec } = require('./lib/config');
const { buildLlamaArgs } = require('./lib/llama-args');
const { decideGpu, gpuYieldText } = require('./lib/gpu-guard');
const { sha256File, checkServiceLoras } = require('./lib/lora-policy');
const { MIN_BUILD, missingFlags, parseBuild, pickCudaAsset } = require('./lib/llama-capabilities');
const { evaluateLoraGate, recordGate } = require('./lib/lora-gate');
const { makeReport, loraStatus, SETUP_TEXT } = require('./lib/report');
const { checkTunnelGate, findLatestResults, TOKEN_FILE_NAME, TUNNEL_TEXT } = require('./lib/tunnel-gate');

// Command dispatcher: each command is (ctx) => exit code. ctx = { args, flags, configPath, out, err }.
// Later tasks register more commands here (e.g. llama-args with --override '<json>').
const COMMANDS = {
  config(ctx) {
    const resolved = resolveConfig(loadLocalConfig(ctx.configPath));
    ctx.out(ctx.flags.json ? JSON.stringify(resolved, null, 2) : JSON.stringify(resolved));
    return 0;
  },
  // llama-args [--json] [--override '<json>'] [--no-lora]: {exe, args}. Rejects non-allowlisted LoRAs (exit 2).
  // --no-lora launches without the configured serviceLoras (LoRA quality gate baseline); config is not modified.
  'llama-args'(ctx) {
    const config = loadLocalConfig(ctx.configPath);
    let extra = {};
    if (ctx.flags.override !== undefined) {
      try {
        extra = JSON.parse(ctx.flags.override);
      } catch (e) {
        throw new ConfigError('USAGE', `--override is not valid JSON: ${e.message}`);
      }
      extra = checkOverrides(extra);
    }
    const merged = { ...config, overrides: { ...(config.overrides || {}), ...extra } };
    const resolved = resolveConfig(merged);
    const entries = ctx.flags['no-lora'] ? [] : (config.serviceLoras || []).map((p) => ({ path: p, sha256: sha256File(p) }));
    const check = checkServiceLoras(entries, config);
    if (!check.ok) {
      for (const r of check.rejected) ctx.err(`LORA_REJECTED: ${r.path}: ${r.reason}`);
      return 2;
    }
    const apiKeyFile = path.win32.join(resolved.secretsDir, 'llama-api-key.txt');
    const args = buildLlamaArgs(resolved, resolved.effective, { apiKeyFile, loras: entries.map((e) => e.path) });
    const result = { exe: resolved.llamaServerPath, args };
    ctx.out(ctx.flags.json ? JSON.stringify(result, null, 2) : JSON.stringify(result));
    return 0;
  },
  // llama-check: stdin JSON {help, version, driverCuda?} -> {ok, build, minBuild, missing, cudaAsset}. Exit 0 ok, 5 unsupported.
  'llama-check'(ctx) {
    let input;
    try {
      input = JSON.parse(require('node:fs').readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
    } catch (e) {
      throw new ConfigError('USAGE', `llama-check stdin is not valid JSON: ${e.message}`);
    }
    const build = parseBuild(input.version);
    const missing = missingFlags(input.help);
    const r = {
      ok: missing.length === 0 && build !== null && build >= MIN_BUILD,
      build,
      minBuild: MIN_BUILD,
      missing,
      cudaAsset: pickCudaAsset(input.driverCuda),
    };
    ctx.out(JSON.stringify(r));
    return r.ok ? 0 : 5;
  },
  // gpu-check: stdin JSON {processes, servicePids, freeVramMib, minFreeVramMib} -> {ok, reason, freeVramMib, minFreeVramMib, message}
  // (message = Korean yield text, null when ok). Exit 0 ok, 4 refused.
  'gpu-check'(ctx) {
    let input;
    try {
      input = JSON.parse(require('node:fs').readFileSync(0, 'utf8').replace(/^﻿/, ''));
    } catch (e) {
      throw new ConfigError('USAGE', `gpu-check stdin is not valid JSON: ${e.message}`);
    }
    const r = decideGpu(input);
    const message = r.ok ? null : gpuYieldText({ reason: r.reason, freeVramMib: input.freeVramMib, minFreeVramMib: input.minFreeVramMib });
    ctx.out(JSON.stringify({ ...r, freeVramMib: Number.isFinite(input.freeVramMib) ? input.freeVramMib : null, minFreeVramMib: Number.isFinite(input.minFreeVramMib) ? input.minFreeVramMib : null, message }));
    return r.ok ? 0 : 4;
  },
  // lora-gate --result <test-results.json> (--without <quality.json> | --skipped <reason> | --applied true|false): records `loraGate` in the
  // results file and prints it. With --without, both sides are quality.gate = { evaluation, review } (per-task counts). --quick marks the verdict non-authoritative. Exit 0 (the verdict is in the JSON).
  'lora-gate'(ctx) {
    const fs = require('node:fs');
    const readJson = (f, what) => {
      try {
        return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
      } catch (e) {
        throw new ConfigError('USAGE', `${what} unreadable: ${e.message}`);
      }
    };
    if (typeof ctx.flags.result !== 'string') throw new ConfigError('USAGE', 'lora-gate requires --result <file>');
    let gate;
    if (typeof ctx.flags.applied === 'string') {
      // --applied true|false: whether the LoRA was removed from local.json after a keep=false verdict (merged into the recorded gate)
      const cur = readJson(ctx.flags.result, '--result').loraGate;
      if (!cur || typeof cur !== 'object') throw new ConfigError('USAGE', 'lora-gate --applied needs an existing loraGate in --result');
      gate = { ...cur, applied: ctx.flags.applied === 'true' };
    } else if (typeof ctx.flags.skipped === 'string') {
      gate = { skipped: ctx.flags.skipped };
    } else {
      if (typeof ctx.flags.without !== 'string') throw new ConfigError('USAGE', 'lora-gate requires --without <file>, --skipped <reason> or --applied <true|false>');
      const withLora = ((readJson(ctx.flags.result, '--result').quality || {}).gate) || null;
      const without = (readJson(ctx.flags.without, '--without').quality || {}).gate || null;
      try {
        const r = evaluateLoraGate(withLora, without);
        gate = { ...r, withLora, without };
      } catch (e) {
        gate = { inconclusive: e.message, withLora, without };
      }
      // a --quick run (6 cases per task) is a smoke check: indicative only, never grounds for removing the LoRA
      gate.quick = ctx.flags.quick === true;
      gate.authoritative = !gate.quick && gate.inconclusive === undefined;
    }
    recordGate(ctx.flags.result, gate);
    ctx.out(JSON.stringify(gate));
    return 0;
  },
  // report [--report-dir <dir>] [--stage-dir <dir>]: writes migration-report.md into the report folder and stages the REDACTED
  // bundle files (json/md only) into --stage-dir. Exit 0 ok, 6 refused (a secret/home path survived redaction; nothing staged).
  report(ctx) {
    const r = makeReport({
      configPath: ctx.configPath,
      reportDir: typeof ctx.flags['report-dir'] === 'string' ? ctx.flags['report-dir'] : undefined,
      stageDir: typeof ctx.flags['stage-dir'] === 'string' ? ctx.flags['stage-dir'] : undefined,
    });
    ctx.out(JSON.stringify(r));
    if (!r.ok) ctx.err(`BUNDLE_REFUSED: ${r.findings.map((f) => `${f.file}:${f.kind}`).join(', ')}`);
    return r.ok ? 0 : 6;
  },
  // lora-status: service LoRAs of the config vs the Korean fix LoRA hash -> { count, configured[], koreanConfigured, message? }.
  'lora-status'(ctx) {
    const config = loadLocalConfig(ctx.configPath);
    const entries = (config.serviceLoras || []).map((p) => ({ name: path.win32.basename(String(p)), sha256: sha256File(p) }));
    const st = loraStatus(entries);
    if (!st.koreanConfigured) st.message = SETUP_TEXT['lora-missing'];
    ctx.out(JSON.stringify(st));
    return 0;
  },
  // setup-text <key>: Korean user-facing text for setup.ps1 (PowerShell sources stay ASCII).
  'setup-text'(ctx) {
    const key = ctx.args[0];
    if (!Object.prototype.hasOwnProperty.call(SETUP_TEXT, key)) throw new ConfigError('USAGE', `setup-text <${Object.keys(SETUP_TEXT).join('|')}>`);
    ctx.out(SETUP_TEXT[key]);
    return 0;
  },
  // tunnel-gate: latest results under <dataDir>\reports vs the token file <secretsDir>\cloudflared-token.txt -> {ok, missing[], tokenFile}.
  // Exit 0 gate passed, 4 not passed. The token itself is never read here (only its presence).
  'tunnel-gate'(ctx) {
    const fs = require('node:fs');
    const resolved = resolveConfig(loadLocalConfig(ctx.configPath));
    const latest = findLatestResults(path.win32.join(resolved.dataDir, 'reports'));
    const tokenFile = path.win32.join(resolved.secretsDir, TOKEN_FILE_NAME);
    let present = false;
    try {
      present = fs.statSync(tokenFile).isFile() && fs.statSync(tokenFile).size > 0;
    } catch {
      present = false;
    }
    const r = checkTunnelGate({ benchmark: latest.benchmark, tests: latest.tests, cloudflaredTokenPresent: present });
    ctx.out(JSON.stringify({ ...r, tokenFile }));
    return r.ok ? 0 : 4;
  },
  // llama-wait: seconds 05-start waits for llama /health -> {sec, source, measuredLoadMs?, from?}. The measured load time is the
  // newest <dataDir>\reports\*\recommended-config.json made for the same model file (03-optimize). Exit 0.
  'llama-wait'(ctx) {
    const fs = require('node:fs');
    const resolved = resolveConfig(loadLocalConfig(ctx.configPath));
    const modelFile = path.win32.basename(String(resolved.modelPath));
    const reports = path.win32.join(resolved.dataDir, 'reports');
    let best = null;
    let dirs = [];
    try { dirs = fs.readdirSync(reports, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { dirs = []; }
    for (const d of dirs) {
      const f = path.join(reports, d, 'recommended-config.json');
      try {
        const m = fs.statSync(f).mtimeMs;
        const j = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
        if (j && j.modelFile === modelFile && Number.isFinite(j.loadMs) && j.loadMs > 0 && (!best || m > best.m)) best = { m, loadMs: j.loadMs, dir: d };
      } catch { /* no or unreadable file */ }
    }
    const r = decideLlamaWaitSec({ overrideSec: (resolved.overrides || {}).llamaWaitSec, measuredLoadMs: best ? best.loadMs : undefined });
    ctx.out(JSON.stringify(r.source === 'measured' ? { ...r, from: best.dir } : r));
    return 0;
  },
  // tunnel-text <key>: Korean user-facing text for enable-tunnel.ps1 (PowerShell sources stay ASCII).
  'tunnel-text'(ctx) {
    const key = ctx.args[0];
    if (!Object.prototype.hasOwnProperty.call(TUNNEL_TEXT, key)) throw new ConfigError('USAGE', `tunnel-text <${Object.keys(TUNNEL_TEXT).join('|')}>`);
    ctx.out(TUNNEL_TEXT[key]);
    return 0;
  },
};

// Flags taking a value; everything else starting with -- is boolean.
const VALUE_FLAGS = new Set(['config', 'override', 'result', 'without', 'skipped', 'applied', 'report-dir', 'stage-dir']);

function parseArgs(argv) {
  const args = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const key = eq > 0 ? a.slice(2, eq) : a.slice(2);
      if (eq > 0) flags[key] = a.slice(eq + 1);
      else if (VALUE_FLAGS.has(key)) {
        if (i + 1 >= argv.length) throw new ConfigError('USAGE', `--${key} requires a value`);
        flags[key] = argv[++i];
      } else flags[key] = true;
    } else args.push(a);
  }
  return { args, flags };
}

function main(argv, io = {}) {
  const out = io.out || ((s) => process.stdout.write(`${s}\n`));
  const err = io.err || ((s) => process.stderr.write(`${s}\n`));
  try {
    const { args, flags } = parseArgs(argv);
    const cmd = args[0];
    if (!cmd || !Object.prototype.hasOwnProperty.call(COMMANDS, cmd)) {
      err(`usage: node deploy/cli.js <${Object.keys(COMMANDS).join('|')}> [--config <path>] [--json]`);
      return 2;
    }
    const configPath = typeof flags.config === 'string' ? flags.config : DEFAULT_CONFIG_PATH;
    return COMMANDS[cmd]({ args: args.slice(1), flags, configPath, out, err });
  } catch (e) {
    if (e instanceof ConfigError) {
      err(`${e.code}: ${e.message}`);
      if (e.code === 'USAGE') return 2;
      return e.code === 'NOT_CONFIGURED' ? 3 : 1;
    }
    throw e;
  }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { main, parseArgs, COMMANDS };

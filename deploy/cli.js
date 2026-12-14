#!/usr/bin/env node
'use strict';
const path = require('node:path');
const { DEFAULT_CONFIG_PATH, ConfigError, loadLocalConfig, resolveConfig, checkOverrides } = require('./lib/config');
const { buildLlamaArgs } = require('./lib/llama-args');
const { decideGpu } = require('./lib/gpu-guard');
const { sha256File, checkServiceLoras } = require('./lib/lora-policy');
const { MIN_BUILD, missingFlags, parseBuild, pickCudaAsset } = require('./lib/llama-capabilities');

// Command dispatcher: each command is (ctx) => exit code. ctx = { args, flags, configPath, out, err }.
// Later tasks register more commands here (e.g. llama-args with --override '<json>').
const COMMANDS = {
  config(ctx) {
    const resolved = resolveConfig(loadLocalConfig(ctx.configPath));
    ctx.out(ctx.flags.json ? JSON.stringify(resolved, null, 2) : JSON.stringify(resolved));
    return 0;
  },
  // llama-args [--json] [--override '<json>']: {exe, args}. Rejects non-allowlisted LoRAs (exit 2).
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
    const entries = (config.serviceLoras || []).map((p) => ({ path: p, sha256: sha256File(p) }));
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
  // gpu-check: stdin JSON {processes, servicePids, freeVramMib, minFreeVramMib} -> decision. Exit 0 ok, 4 refused.
  'gpu-check'(ctx) {
    let input;
    try {
      input = JSON.parse(require('node:fs').readFileSync(0, 'utf8').replace(/^﻿/, ''));
    } catch (e) {
      throw new ConfigError('USAGE', `gpu-check stdin is not valid JSON: ${e.message}`);
    }
    const r = decideGpu(input);
    ctx.out(JSON.stringify(r));
    return r.ok ? 0 : 4;
  },
};

// Flags taking a value; everything else starting with -- is boolean.
const VALUE_FLAGS = new Set(['config', 'override']);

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

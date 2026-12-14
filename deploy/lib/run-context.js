'use strict';
// Shared by scripts/benchmark-local.js, e2e-local.js and diagnose-review.js: everything the scripts used to hardcode
// (C:\LocalLLM paths, ports, key files, .env key reads) comes from the deploy config.
const fs = require('node:fs');
const path = require('node:path');
const { jsonAscii } = require('./json-ascii');
const { DEFAULT_CONFIG_PATH, loadLocalConfig, resolveConfig } = require('./config');
const { sha256File } = require('./lora-policy');

// Sorted sha256 list of the service LoRAs ([] when none). 08-update only compares a baseline made with the same LoRA setup.
function loraFingerprint(paths) {
  return (Array.isArray(paths) ? paths : []).map((p) => { try { return sha256File(p) || 'unreadable'; } catch { return 'unreadable'; } }).sort();
}

// argv -> { args: [positional], flags }. valueFlags take the next token; every other --flag is boolean.
function parseCliArgs(argv, valueFlags = []) {
  const vf = new Set(['config', 'out', ...valueFlags]);
  const args = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const key = eq > 0 ? a.slice(2, eq) : a.slice(2);
      if (eq > 0) flags[key] = a.slice(eq + 1);
      else if (vf.has(key)) {
        if (i + 1 >= argv.length) throw new Error(`--${key} requires a value`);
        flags[key] = argv[++i];
      } else flags[key] = true;
    } else args.push(a);
  }
  return { args, flags };
}

function readKey(file, what) {
  let v;
  try { v = fs.readFileSync(file, 'utf8').trim(); } catch (e) { throw new Error(`${what} unreadable: ${file}`); }
  if (!v) throw new Error(`${what} is empty: ${file}`);
  return v;
}

// flags.config (default <repo>/config/local.json) -> run context. Keys are read from secretsDir and never printed.
function loadRunContext(flags = {}, { needKeys = true } = {}) {
  const configPath = path.resolve(typeof flags.config === 'string' ? flags.config : DEFAULT_CONFIG_PATH);
  const raw = loadLocalConfig(configPath);
  const cfg = resolveConfig(raw);
  const secrets = cfg.secretsDir;
  const build = Number.parseInt(flags['llama-build'], 10);
  return {
    configPath,
    config: cfg,
    llamaUrl: `http://127.0.0.1:${cfg.servicePorts.llama}`,
    gatewayUrl: `http://127.0.0.1:${cfg.servicePorts.gateway}`,
    llamaKey: needKeys ? readKey(path.join(secrets, 'llama-api-key.txt'), 'llama-api-key.txt') : null,
    gatewayKey: needKeys ? readKey(path.join(secrets, 'gateway-api-key.txt'), 'gateway-api-key.txt') : null,
    logDir: path.join(cfg.dataDir, 'logs'),
    runDir: path.join(cfg.dataDir, 'run'),
    benchDir: path.join(cfg.dataDir, 'bench'),
    // Identification only: no prompt text, no responses, no keys, no full paths.
    meta: {
      configProfile: cfg.profile,
      llamaBuild: Number.isFinite(build) ? build : null,
      modelFile: path.win32.basename(cfg.modelPath),
      loraFingerprint: loraFingerprint(raw.serviceLoras), // [] without service LoRAs; 08-update compares baselines by it
    },
  };
}

function tsStamp(d = new Date()) {
  return d.toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
}

function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, jsonAscii(obj));
  fs.renameSync(tmp, file);
}

// Gateway benchmark levels above the Gateway's effective concurrency (MAX_CONCURRENT_REQUESTS = llama -np slots) only measure
// queueing by design: the extra requests wait in the Gateway queue (max 10 s) and then get 429, or time out while llama
// serializes them. Such levels are skipped and recorded, so a single-slot service can pass. maxConcurrent unknown (null,
// e.g. an older Gateway without it in /health) -> every level runs. If no level is left, the limit itself is measured.
// -> { run: [levels], skipped: [{ concurrency, skipped: 'above-slot-limit', limit }] }
function capGatewayLevels(levels, maxConcurrent) {
  const all = Array.isArray(levels) ? levels : [];
  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) return { run: [...all], skipped: [] };
  const run = all.filter((c) => c <= maxConcurrent);
  const skipped = all.filter((c) => c > maxConcurrent).map((c) => ({ concurrency: c, skipped: 'above-slot-limit', limit: maxConcurrent }));
  if (run.length === 0 && all.length > 0) run.push(maxConcurrent);
  return { run, skipped };
}

module.exports = { loraFingerprint, parseCliArgs, loadRunContext, tsStamp, writeJsonAtomic, capGatewayLevels };

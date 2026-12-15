'use strict';
const fs = require('node:fs');
const path = require('node:path');
const Ajv = require('ajv');

const CONFIG_VERSION = 1;
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_CONFIG_PATH = path.join(REPO_ROOT, 'config', 'local.json');
const PROFILES_DIR = path.join(REPO_ROOT, 'config', 'profiles');

class ConfigError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ConfigError';
    this.code = code;
  }
}

const port = { type: 'integer', minimum: 1024, maximum: 65535 };
const kv = { type: 'string', minLength: 1 };

const CONFIG_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['version', 'dataDir', 'profile', 'llamaServerPath', 'modelPath', 'servicePorts'],
  properties: {
    version: { const: CONFIG_VERSION },
    dataDir: { type: 'string', minLength: 1 },
    profile: { type: 'string', pattern: '^[A-Za-z0-9._-]+$' },
    llamaServerPath: { type: 'string', minLength: 1 },
    modelPath: { type: 'string', minLength: 1 },
    // Host is intentionally not configurable: services always bind 127.0.0.1.
    servicePorts: {
      type: 'object',
      additionalProperties: false,
      required: ['llama', 'gateway'],
      properties: { llama: port, gateway: port },
    },
    serviceLoras: { type: 'array', items: { type: 'string', minLength: 1 }, default: [] },
    overrides: {
      type: 'object',
      additionalProperties: false,
      default: {},
      properties: {
        ctx: { type: 'integer', minimum: 512 },
        parallel: { type: ['integer', 'null'], minimum: 1 },
        ctk: kv,
        ctv: kv,
        ub: { type: 'integer', minimum: 1 },
        nCpuMoe: { type: ['integer', 'null'], minimum: 0 },
        moeCacheMib: { type: 'integer', minimum: 0 },
        // GPU yield threshold (free VRAM before starting). The profile value is a planning estimate; local.json owns the
        // PC-specific value (a tracked profile edit would be discarded by 08-update as a modified tracked file).
        minFreeVramMib: { type: 'integer', minimum: 0 },
        // seconds 05-start waits for llama /health; absent = derived from the measured load time (see decideLlamaWaitSec).
        // At most 480: callers run 05-start under a 600 s deadline (worst case: 60 s mutex + this + 30 s Gateway + checks).
        llamaWaitSec: { type: 'integer', minimum: 60, maximum: 480 },
      },
    },
    secretsDir: { type: 'string', minLength: 1 },
  },
};

const PROFILE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'ctx', 'ctk', 'ctv', 'ub', 'moeCacheMib', 'fit', 'extraArgs', 'minFreeVramMib'],
  properties: {
    name: { type: 'string', minLength: 1 },
    ctx: { type: 'integer', minimum: 512 },
    // null/absent = emit no -np (llama-server default slot count)
    parallel: { type: ['integer', 'null'], minimum: 1 },
    ctk: kv,
    ctv: kv,
    ub: { type: 'integer', minimum: 1 },
    moeCacheMib: { type: 'integer', minimum: 0 },
    fit: { type: 'boolean' },
    extraArgs: { type: 'array', items: { type: 'string' } },
    minFreeVramMib: { type: 'integer', minimum: 0 },
    grid: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ctx: { type: 'array', items: { type: 'integer' } },
        kv: { type: 'array', items: kv },
        ub: { type: 'array', items: { type: 'integer' } },
        nCpuMoe: { type: 'array', items: { type: ['integer', 'null'] } },
        parallel: { type: 'array', items: { type: 'integer' } },
      },
    },
  },
};

const ajv = new Ajv({ allErrors: true, useDefaults: true });
const validateConfig = ajv.compile(CONFIG_SCHEMA);
const validateProfile = ajv.compile(PROFILE_SCHEMA);
const validateOverrides = ajv.compile((({ default: _d, ...rest }) => rest)(CONFIG_SCHEMA.properties.overrides));

function errText(errors) {
  return (errors || []).map((e) => `${e.instancePath || '/'} ${e.message}`).join('; ');
}

function readJson(file, what) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return { missing: true };
    throw new ConfigError('UNREADABLE', `${what} unreadable: ${file}: ${e.message}`);
  }
  try {
    return { value: JSON.parse(raw.replace(/^\uFEFF/, '')) };
  } catch (e) {
    throw new ConfigError('INVALID', `${what} is not valid JSON: ${file}: ${e.message}`);
  }
}

function loadLocalConfig(file = DEFAULT_CONFIG_PATH) {
  const r = readJson(file, 'config');
  if (r.missing) {
    throw new ConfigError('NOT_CONFIGURED', `config not found: ${file} (copy config/local.example.json to config/local.json)`);
  }
  if (!validateConfig(r.value)) {
    throw new ConfigError('INVALID', `invalid config ${file}: ${errText(validateConfig.errors)}`);
  }
  return r.value;
}

function expandEnv(str, env) {
  return str.replace(/%([^%]+)%/g, (m, name) => {
    const key = Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase());
    if (key === undefined || env[key] === undefined || env[key] === '') {
      throw new ConfigError('INVALID', `cannot resolve ${m} in path: ${str}`);
    }
    return env[key];
  });
}

function resolveDataDir(config, env = process.env) {
  return expandEnv(config.dataDir, env);
}

function resolveSecretsDir(config, env = process.env) {
  return config.secretsDir ? expandEnv(config.secretsDir, env) : path.win32.join(resolveDataDir(config, env), 'secrets');
}

function loadProfile(name) {
  if (typeof name !== 'string' || !/^[A-Za-z0-9._-]+$/.test(name)) {
    throw new ConfigError('INVALID', `invalid profile name: ${name}`);
  }
  const file = path.join(PROFILES_DIR, `${name}.json`);
  const r = readJson(file, 'profile');
  if (r.missing) throw new ConfigError('UNKNOWN_PROFILE', `unknown profile: ${name}`);
  if (!validateProfile(r.value)) {
    throw new ConfigError('INVALID', `invalid profile ${name}: ${errText(validateProfile.errors)}`);
  }
  return r.value;
}

// Validate an overrides object with the same schema as config.overrides; returns it (defaults applied) or throws.
function checkOverrides(obj) {
  const o = obj && typeof obj === 'object' && !Array.isArray(obj) ? { ...obj } : obj;
  if (!validateOverrides(o)) throw new ConfigError('INVALID', `invalid overrides: ${errText(validateOverrides.errors)}`);
  return o;
}

// Profile values with config.overrides applied on top. nCpuMoe is only present via overrides.
function mergeProfile(config, profile) {
  return { ...profile, ...(config.overrides || {}) };
}

// Fully resolved view for display/consumers: expanded paths + merged profile. Contains no secrets.
function resolveConfig(config, env = process.env) {
  return {
    ...config,
    dataDir: resolveDataDir(config, env),
    secretsDir: resolveSecretsDir(config, env),
    effective: mergeProfile(config, loadProfile(config.profile)),
  };
}

// 05-start llama /health wait (M5). Order: overrides.llamaWaitSec (explicit user choice) > max(180, 2 x the load time 03-optimize
// measured for the recommended candidate) > 300. Capped at 480 so 05-start (60 s mutex + this + 30 s Gateway + checks) fits its 600 s deadline.
const LLAMA_WAIT = { floorSec: 180, defaultSec: 300, maxSec: 480 };
function decideLlamaWaitSec({ overrideSec, measuredLoadMs } = {}) {
  if (Number.isInteger(overrideSec) && overrideSec > 0) return { sec: Math.min(LLAMA_WAIT.maxSec, overrideSec), source: 'override' };
  if (Number.isFinite(measuredLoadMs) && measuredLoadMs > 0) {
    const sec = Math.min(LLAMA_WAIT.maxSec, Math.max(LLAMA_WAIT.floorSec, Math.ceil((2 * measuredLoadMs) / 1000)));
    return { sec, source: 'measured', measuredLoadMs };
  }
  return { sec: LLAMA_WAIT.defaultSec, source: 'default' };
}

module.exports = {
  LLAMA_WAIT, decideLlamaWaitSec,
  CONFIG_VERSION, DEFAULT_CONFIG_PATH, REPO_ROOT, ConfigError,
  loadLocalConfig, resolveDataDir, resolveSecretsDir, loadProfile, mergeProfile, resolveConfig, checkOverrides,
};

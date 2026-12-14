'use strict';
const { ConfigError } = require('./config');

const ALIASES = 'qwen4-35b-a3b,ntis-local-qwen4';
const FORBIDDEN_EXTRA = new Set(['--host', '-H', '--port', '--api-key', '--api-key-file', '--lora', '--webui', '--no-webui', '--ui', '--no-ui']);

// profile = effective (overrides merged) profile. Host is hardcoded: never configurable.
function buildLlamaArgs(config, profile, { apiKeyFile, loras = [] } = {}) {
  if (!apiKeyFile) throw new ConfigError('INVALID', 'apiKeyFile is required');
  for (const a of profile.extraArgs || []) {
    if (FORBIDDEN_EXTRA.has(String(a).split('=')[0])) throw new ConfigError('INVALID', `extraArgs may not contain ${a}`);
  }
  const args = ['-m', config.modelPath];
  if (loras.length) args.push('--lora', loras.join(','));
  args.push(
    '-a', ALIASES,
    '--host', '127.0.0.1',
    '--port', String(config.servicePorts.llama),
    '-fa', 'on', '--jinja',
    '--load-mode', 'mmap', '--lazy-mode', 'on',
    '-c', String(profile.ctx),
    '-ctk', profile.ctk, '-ctv', profile.ctv,
    '--moe-cache-mib', String(profile.moeCacheMib),
    '-ub', String(profile.ub),
  );
  if (Number.isInteger(profile.parallel)) args.push('-np', String(profile.parallel)); // null = no -np
  if (Number.isInteger(profile.nCpuMoe)) args.push('--n-cpu-moe', String(profile.nCpuMoe));
  if (profile.fit === false) args.push('--fit', 'off'); // default is on
  args.push('--no-webui');
  args.push(...(profile.extraArgs || []));
  args.push('--api-key-file', apiKeyFile);
  return args;
}

module.exports = { buildLlamaArgs, ALIASES };

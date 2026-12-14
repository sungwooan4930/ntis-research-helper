'use strict';
const { ConfigError } = require('./config');

const ALIASES = 'qwen4-35b-a3b,ntis-local-qwen4';
// extraArgs is an ALLOWLIST of performance-only flags: anything else could load an unvetted LoRA/model
// or change the bind address. Flags taking a value are true; boolean flags are false.
const ALLOWED_EXTRA = new Map([
  ['-t', true], ['--threads', true], ['-tb', true], ['--threads-batch', true],
  ['-b', true], ['--batch-size', true], ['--cache-reuse', true], ['--no-kv-offload', false],
]);

function validateExtraArgs(extra) {
  for (let i = 0; i < extra.length; i++) {
    const tok = String(extra[i]);
    const eq = tok.indexOf('=');
    const flag = eq > 0 ? tok.slice(0, eq) : tok;
    if (!ALLOWED_EXTRA.has(flag)) {
      throw new ConfigError('INVALID', `extraArgs flag not allowed: ${flag} (allowed: ${[...ALLOWED_EXTRA.keys()].join(' ')})`);
    }
    const takesValue = ALLOWED_EXTRA.get(flag);
    if (!takesValue) {
      if (eq > 0) throw new ConfigError('INVALID', `extraArgs flag takes no value: ${flag}`);
      continue;
    }
    let val;
    if (eq > 0) val = tok.slice(eq + 1);
    else {
      if (i + 1 >= extra.length) throw new ConfigError('INVALID', `extraArgs flag requires a value: ${flag}`);
      val = String(extra[++i]);
    }
    if (val === '' || (val.startsWith('-') && !/^-\d+(\.\d+)?$/.test(val))) {
      throw new ConfigError('INVALID', `extraArgs invalid value for ${flag}: ${val}`);
    }
  }
}

// profile = effective (overrides merged) profile. Host is hardcoded: never configurable.
function buildLlamaArgs(config, profile, { apiKeyFile, loras = [] } = {}) {
  if (!apiKeyFile) throw new ConfigError('INVALID', 'apiKeyFile is required');
  validateExtraArgs(profile.extraArgs || []);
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

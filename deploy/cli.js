#!/usr/bin/env node
'use strict';
const { DEFAULT_CONFIG_PATH, ConfigError, loadLocalConfig, resolveConfig } = require('./lib/config');

// Command dispatcher: each command is (ctx) => exit code. ctx = { args, flags, configPath, out, err }.
// Later tasks register more commands here (e.g. llama-args with --override '<json>').
const COMMANDS = {
  config(ctx) {
    const resolved = resolveConfig(loadLocalConfig(ctx.configPath));
    ctx.out(ctx.flags.json ? JSON.stringify(resolved, null, 2) : JSON.stringify(resolved));
    return 0;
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

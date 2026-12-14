#!/usr/bin/env node
'use strict';
// Release tooling entry point for 08-update / make-package / release-tag. Deliberately separate from deploy/cli.js and
// free of npm dependencies: 08-update snapshots this file with its lib files before checking out a new version, so the
// decision logic that judges the new version is the old, trusted one and does not need node_modules.
//   plan          stdin {tags, currentTag}          -> {latestTag, plan}                 exit 0
//   next-tag      stdin {tags, date:'YYYYMMDD'}     -> vYYYYMMDD.n                       exit 0
//   outcome       [--npm-ok] [--tests f] [--baseline f] -> {ok, reasons}                 exit 0 accept, 1 roll back
//   scan          --root <dir>                      -> [{file, line, kind}]              exit 0 clean, 4 findings
const fs = require('node:fs');
const { pickLatestVerifiedTag, planUpdate, nextReleaseTag, decideUpdateOutcome } = require('./lib/release');
const { scanFiles, walkFiles } = require('./lib/secret-scan');

const VALUE_FLAGS = new Set(['tests', 'baseline', 'root']);

function parseArgs(argv) {
  const args = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { args.push(a); continue; }
    const key = a.slice(2);
    if (VALUE_FLAGS.has(key)) {
      if (i + 1 >= argv.length) throw new Error(`--${key} requires a value`);
      flags[key] = argv[++i];
    } else flags[key] = true;
  }
  return { args, flags };
}

const readJsonOpt = (f) => {
  if (typeof f !== 'string') return null;
  try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, '')); } catch { return null; }
};
const readStdinJson = (stdin) => JSON.parse((stdin !== undefined ? stdin : fs.readFileSync(0, 'utf8')).replace(/^﻿/, ''));

function main(argv, io = {}) {
  const out = io.out || ((s) => process.stdout.write(`${s}\n`));
  const err = io.err || ((s) => process.stderr.write(`${s}\n`));
  try {
    const { args, flags } = parseArgs(argv);
    switch (args[0]) {
      case 'plan': {
        const input = readStdinJson(io.stdin);
        const latestTag = pickLatestVerifiedTag(input.tags);
        out(JSON.stringify({ latestTag, plan: planUpdate({ currentTag: input.currentTag || null, latestTag }) }));
        return 0;
      }
      case 'next-tag': {
        const input = readStdinJson(io.stdin);
        out(nextReleaseTag(input.tags, input.date));
        return 0;
      }
      case 'outcome': {
        const r = decideUpdateOutcome({ npmTestOk: flags['npm-ok'] === true, tests: readJsonOpt(flags.tests), baseline: readJsonOpt(flags.baseline) });
        out(JSON.stringify(r));
        return r.ok ? 0 : 1;
      }
      case 'scan': {
        if (typeof flags.root !== 'string') throw new Error('scan requires --root <dir>');
        const findings = scanFiles(walkFiles(flags.root), { root: flags.root });
        out(JSON.stringify(findings));
        return findings.length ? 4 : 0;
      }
      default:
        err('usage: node deploy/release-cli.js <plan|next-tag|outcome|scan>');
        return 2;
    }
  } catch (e) {
    err(`ERROR: ${e.message}`);
    return 2;
  }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { main };

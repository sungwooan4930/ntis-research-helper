#!/usr/bin/env node
'use strict';
// Release tooling entry point for 08-update / make-package / release-tag. Deliberately separate from deploy/cli.js and
// free of npm dependencies: 08-update snapshots this file with its lib files before checking out a new version, so the
// decision logic that judges the new version is the old, trusted one and does not need node_modules.
//   plan          stdin {tags, currentTag, latestIsAncestor?} -> {latestTag, plan, exitCode} exit 0
//                 exitCode: 08-update's exit for a no-change plan (10) or null
//   next-tag      stdin {tags, date:'YYYYMMDD'}     -> vYYYYMMDD.n                       exit 0
//   outcome       [--npm-ok] [--tests f] [--baseline f | --baseline-dir d] -> {ok, reasons, baseline}  exit 0 accept, 1 roll back
//                 --baseline-dir: newest test-results.json under d (2 levels) that is comparable to --tests (see baselineUsable)
//   scan          --root <dir>                      -> [{file, line, kind}]              exit 0 clean, 4 findings
const fs = require('node:fs');
const path = require('node:path');
const { pickLatestVerifiedTag, planUpdate, planExitCode, nextReleaseTag, decideUpdateOutcome, baselineUsable } = require('./lib/release');
const { scanFiles, walkFiles } = require('./lib/secret-scan');

const VALUE_FLAGS = new Set(['tests', 'baseline', 'baseline-dir', 'root']);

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
// newest-first test-results.json files under dir (at most 2 levels), excluding `skip`
function findBaseline(dir, tests, skip) {
  const files = [];
  const add = (f) => { try { if (path.resolve(f) !== skip) files.push({ f, t: fs.statSync(f).mtimeMs }); } catch { /* ignore */ } };
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isFile() && e.name === 'test-results.json') add(path.join(dir, e.name));
      if (e.isDirectory()) {
        const f = path.join(dir, e.name, 'test-results.json');
        if (fs.existsSync(f)) add(f);
      }
    }
  } catch { return null; }
  files.sort((a, b) => b.t - a.t);
  for (const { f } of files.slice(0, 40)) {
    const j = readJsonOpt(f);
    if (j && baselineUsable(tests, j)) return { file: f, json: j };
  }
  return null;
}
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
        const plan = planUpdate({ currentTag: input.currentTag || null, latestTag, latestIsAncestor: input.latestIsAncestor === true });
        out(JSON.stringify({ latestTag, plan, exitCode: planExitCode(plan) }));
        return 0;
      }
      case 'next-tag': {
        const input = readStdinJson(io.stdin);
        out(nextReleaseTag(input.tags, input.date));
        return 0;
      }
      case 'outcome': {
        const tests = readJsonOpt(flags.tests);
        let baseline = readJsonOpt(flags.baseline);
        let baselineFile = typeof flags.baseline === 'string' ? flags.baseline : null;
        if (!baseline && typeof flags['baseline-dir'] === 'string') {
          const b = findBaseline(flags['baseline-dir'], tests, typeof flags.tests === 'string' ? path.resolve(flags.tests) : null);
          if (b) { baseline = b.json; baselineFile = b.file; }
        }
        const r = decideUpdateOutcome({ npmTestOk: flags['npm-ok'] === true, tests, baseline });
        out(JSON.stringify({ ...r, baseline: baseline && baselineUsable(tests, baseline) ? baselineFile : null }));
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

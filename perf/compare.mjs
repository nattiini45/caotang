#!/usr/bin/env node
/**
 * Applies the performance budgets and the A/B rule to the results perf/run.mjs wrote, writes the report table
 * (pull-request comment / job summary) and, with --record, appends the nightly soak to a history file (#396).
 *
 *   node perf/compare.mjs --head-dir .local/perf-results/head --base-dir .local/perf-results/base --markdown perf-comment.md
 *   node perf/compare.mjs --head-dir .local/perf-results --mode nightly --record .local/perf-results/history-entry.jsonl
 *
 * Exit code 1 when a metric regresses by more than the tolerance, exceeds its 1.5x absolute ceiling, a surface result or
 * main's value for a gated metric is missing, or the typing probe sampled fewer keystrokes than were typed.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildMarkdown, evaluateSurface } from './evaluate.mjs';

const SOAK_METRICS = new Set(['memoryAt10MinMb', 'memoryGrowthPct']);

function parseArgs(argv) {
  const parsed = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith('--')) throw new Error('unexpected argument ' + arg);
    const name = arg.slice(2);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) {
      parsed[name] = true;
    } else {
      parsed[name] = value;
      index += 1;
    }
  }
  return parsed;
}

function readResult(dir, name) {
  if (dir === null) return null;
  const file = join(dir, name);
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** The typing gate needs one probe sample per typed character; returns 'n of m' when a result fell short, else null. */
function typingShortfall(result) {
  const typing = result !== null && result !== undefined && result.samples !== undefined ? result.samples.typing : undefined;
  if (typing === undefined || typing === null) return null;
  if (typeof typing.typingLatencySamples !== 'number' || typeof typing.typingKeystrokes !== 'number') return null;
  return typing.typingLatencySamples < typing.typingKeystrokes ? typing.typingLatencySamples + ' of ' + typing.typingKeystrokes : null;
}

const args = parseArgs(process.argv.slice(2));
if (typeof args['head-dir'] !== 'string') {
  console.error('usage: node perf/compare.mjs --head-dir <dir> [--base-dir <dir>] [--mode ab|nightly] [--report-only] [--markdown <file>] [--record <file>] [--title <text>]');
  process.exit(2);
}
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const baseline = JSON.parse(readFileSync(resolve(root, typeof args.baseline === 'string' ? args.baseline : 'perf/baseline.json'), 'utf8'));
const headDir = resolve(args['head-dir']);
const baseDir = typeof args['base-dir'] === 'string' ? resolve(args['base-dir']) : null;
const mode = typeof args.mode === 'string' ? args.mode : baseDir === null ? 'nightly' : 'ab';
const headSoak = readResult(headDir, 'soak.json');
const surfaces = [];
const missing = [];
for (const surface of ['web', 'desktop']) {
  const head = readResult(headDir, surface + '.json');
  const base = readResult(baseDir, surface + '.json');
  // Both surfaces are required: a run without desktop.json (or without web.json) fails instead of passing on half a suite.
  if (head === null) {
    console.error('Missing ' + surface + '.json in ' + headDir + ' (web and desktop must both be measured).');
    process.exitCode = 1;
    missing.push(surface + ' result');
    continue;
  }
  const shortfall = typingShortfall(head);
  if (shortfall !== null) {
    console.error(surface + ': the typing probe sampled ' + shortfall + ' keystrokes; every typed character must be sampled.');
    process.exitCode = 1;
    missing.push(surface + ' typing probe samples (' + shortfall + ')');
  }
  if (mode === 'ab' && base === null) {
    console.error('Missing ' + surface + '.json in ' + baseDir + ' for the A/B comparison.');
    process.exitCode = 1;
    missing.push(surface + ' result on main');
  }
  // The soak belongs to the nightly profile: a pull-request A/B compares the light-profile metrics only and leaves the soak rows out of its table.
  const evaluated = evaluateSurface({ surface, head, base, soak: mode === 'ab' ? null : headSoak, baseline });
  if (mode === 'ab') {
    evaluated.rows = evaluated.rows.filter((row) => !SOAK_METRICS.has(row.key));
    // A gated metric main never reported cannot be checked for a regression; fail and name it instead of dropping the check.
    for (const row of evaluated.rows) {
      if (row.budgetText !== '—' && row.base === null) {
        console.error('Missing ' + surface + ' ' + row.key + ' in ' + baseDir + " (main's value is needed for the regression check).");
        process.exitCode = 1;
        missing.push(surface + ' ' + row.key + ' on main');
      }
    }
  }
  surfaces.push(evaluated);
}
if (surfaces.length === 0) {
  console.error('No performance results (web.json or desktop.json) in ' + headDir);
  process.exit(1);
}

// A gated metric that was never measured is a harness failure, not a pass. The soak metrics are optional in the
// pull-request profile (which skips the 30-minute soak) and required in the nightly one.
for (const surface of surfaces) {
  for (const row of surface.rows) {
    const optional = mode !== 'nightly' && SOAK_METRICS.has(row.key);
    if (row.status === 'missing' && row.budgetText !== '—' && !optional) missing.push(surface.surface + ' ' + row.key);
  }
}

const label = typeof args.title === 'string' ? args.title : (mode === 'ab' ? 'A/B against main' : 'Nightly') + ' — ' + process.platform + ' ' + process.arch;
const reportOnly = args['report-only'] === true;
const markdown = buildMarkdown({ surfaces, baseline, mode, title: label, missing, reportOnly });
if (typeof args.markdown === 'string') writeFileSync(resolve(args.markdown), markdown + '\n', 'utf8');
if (process.env['GITHUB_STEP_SUMMARY']) appendFileSync(process.env['GITHUB_STEP_SUMMARY'], markdown + '\n', 'utf8');
console.log(markdown);

if (typeof args.record === 'string') {
  const record = resolve(args.record);
  mkdirSync(dirname(record), { recursive: true });
  const lines = [];
  for (const surface of surfaces) {
    const soak = headSoak === null ? undefined : headSoak[surface.surface];
    if (soak === undefined || typeof soak.memoryAt30MinMb !== 'number') continue;
    lines.push(JSON.stringify({
      date: new Date().toISOString(),
      surface: surface.surface,
      platform: process.platform,
      arch: process.arch,
      commit: surface.commit,
      runtime: surface.runtime,
      soakMinutes: headSoak.soakMinutes ?? null,
      memoryAt10MinMb: soak.memoryAt10MinMb ?? null,
      memoryAt30MinMb: soak.memoryAt30MinMb ?? null,
      memoryGrowthPct: soak.memoryGrowthPct ?? null,
      metrics: surface.metrics,
    }));
  }
  if (lines.length > 0) appendFileSync(record, lines.join('\n') + '\n', 'utf8');
}

// --report-only records and reports over-budget values without failing: the nightly legs use it, the pull-request A/B is the gate.
const metricFailure = args['report-only'] === true ? false : surfaces.some((surface) => !surface.ok);
const failed = process.exitCode === 1 || missing.length > 0 || metricFailure;
if (failed) process.exitCode = 1;

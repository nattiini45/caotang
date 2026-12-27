#!/usr/bin/env node
/**
 * Merges the history entries the nightly performance legs wrote (history-entry.jsonl, one per operating system) into
 * perf/history.jsonl, skipping lines the file already holds (#396). Used by the history job of perf.yml, which opens
 * or updates a pull request with the result instead of pushing to main.
 *
 *   node perf/merge-history.mjs --entries history-entries --history perf/history.jsonl
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

function parseArgs(argv) {
  const parsed = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith('--')) throw new Error('unexpected argument ' + arg);
    parsed[arg.slice(2)] = argv[index + 1];
    index += 1;
  }
  return parsed;
}

const args = parseArgs(process.argv.slice(2));
const entriesDir = resolve(args.entries ?? 'history-entries');
const historyFile = resolve(args.history ?? 'perf/history.jsonl');
function readHistoryLines() {
  try {
    return readFileSync(historyFile, 'utf8').split(/\r?\n/).filter((line) => line.trim() !== '');
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

const existing = readHistoryLines();
const seen = new Set(existing);
const added = [];

function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name === 'history-entry.jsonl') {
      for (const line of readFileSync(full, 'utf8').split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed !== '' && !seen.has(trimmed)) {
          seen.add(trimmed);
          added.push(trimmed);
        }
      }
    }
  }
}

try {
  walk(entriesDir);
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
const total = [...existing, ...added];
writeFileSync(historyFile, total.join('\n') + (total.length > 0 ? '\n' : ''), 'utf8');
console.log('history: ' + added.length + ' new line(s), ' + total.length + ' total');

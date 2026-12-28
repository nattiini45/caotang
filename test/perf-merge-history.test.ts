import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

/** perf/merge-history.mjs as a command: nightly entries merge into history.jsonl once, and a missing file or folder is not an error. */

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const merge = resolve(root, 'perf/merge-history.mjs');
const created: string[] = [];

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'caotang-perf-history-'));
  created.push(dir);
  return dir;
}

function run(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [merge, ...args], { cwd: root, encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

afterEach(() => {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('perf history merge', () => {
  it('appends new lines from every leg once and skips lines history already holds', () => {
    const dir = scratch();
    const entries = join(dir, 'entries');
    const history = join(dir, 'history.jsonl');
    mkdirSync(join(entries, 'ubuntu'), { recursive: true });
    mkdirSync(join(entries, 'windows'), { recursive: true });
    writeFileSync(history, '{"date":"2026-12-26","os":"linux"}\n', 'utf8');
    writeFileSync(join(entries, 'ubuntu', 'history-entry.jsonl'), '{"date":"2026-12-26","os":"linux"}\n{"date":"2026-12-27","os":"linux"}\n', 'utf8');
    writeFileSync(join(entries, 'windows', 'history-entry.jsonl'), '{"date":"2026-12-27","os":"windows"}\n', 'utf8');
    const first = run(['--entries', entries, '--history', history]);
    expect(first.status).toBe(0);
    expect(first.stdout).toContain('2 new line(s), 3 total');
    expect(readFileSync(history, 'utf8')).toBe('{"date":"2026-12-26","os":"linux"}\n{"date":"2026-12-27","os":"linux"}\n{"date":"2026-12-27","os":"windows"}\n');
    const second = run(['--entries', entries, '--history', history]);
    expect(second.status).toBe(0);
    expect(second.stdout).toContain('0 new line(s), 3 total');
  });

  it('starts from the entries when history.jsonl does not exist yet, and leaves it alone when there are no entries', () => {
    const dir = scratch();
    const entries = join(dir, 'entries');
    const history = join(dir, 'history.jsonl');
    mkdirSync(join(entries, 'macos'), { recursive: true });
    writeFileSync(join(entries, 'macos', 'history-entry.jsonl'), '{"date":"2026-12-27","os":"macos"}\n', 'utf8');
    const first = run(['--entries', entries, '--history', history]);
    expect(first.status).toBe(0);
    expect(first.stdout).toContain('1 new line(s), 1 total');
    expect(readFileSync(history, 'utf8')).toBe('{"date":"2026-12-27","os":"macos"}\n');
    const second = run(['--entries', join(dir, 'missing'), '--history', history]);
    expect(second.status).toBe(0);
    expect(second.stdout).toContain('0 new line(s), 1 total');
    expect(readFileSync(history, 'utf8')).toBe('{"date":"2026-12-27","os":"macos"}\n');
  });
});

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

/** perf/compare.mjs as a command: a missing surface or a zero-base regression fails, and the report says why. */

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const compare = resolve(root, 'perf/compare.mjs');
const created: string[] = [];

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'caotang-perf-compare-'));
  created.push(dir);
  return dir;
}

function writeResult(dir: string, name: string, metrics: Record<string, number>, samples?: Record<string, unknown>): void {
  mkdirSync(dir, { recursive: true });
  const body: Record<string, unknown> = { suite: name.replace('.json', ''), commit: null, runtime: 'test', metrics };
  if (samples !== undefined) body.samples = samples;
  writeFileSync(join(dir, name), JSON.stringify(body), 'utf8');
}

const light = { typingP95Ms: 10, typingP99Ms: 16, typingMaxTaskMs: 0, coldStartP50Ms: 500, coldStartP95Ms: 700, memoryAfterTypingMb: 90 };
const soak = {
  suite: 'soak',
  soakMinutes: 30,
  web: { memoryAt10MinMb: 300, memoryAt30MinMb: 310, memoryGrowthPct: 3.3 },
  desktop: { memoryAt10MinMb: 300, memoryAt30MinMb: 310, memoryGrowthPct: 3.3 },
};

function run(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [compare, ...args], { cwd: root, encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

afterEach(() => {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('perf compare CLI', () => {
  it('passes when both surfaces and the soak are measured', () => {
    const dir = scratch();
    writeResult(dir, 'web.json', light);
    writeResult(dir, 'desktop.json', light);
    writeFileSync(join(dir, 'soak.json'), JSON.stringify(soak), 'utf8');
    const result = run(['--head-dir', dir, '--mode', 'nightly', '--report-only']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('**PASS**');
  });

  it('fails when desktop.json is missing, even if the soak carries desktop memory', () => {
    const dir = scratch();
    writeResult(dir, 'web.json', light);
    writeFileSync(join(dir, 'soak.json'), JSON.stringify(soak), 'utf8');
    const result = run(['--head-dir', dir, '--mode', 'nightly', '--report-only']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('desktop.json');
    expect(result.stdout).toContain('**FAIL** — missing measurements: desktop result.');
  });

  it('fails the A/B when main is missing a surface', () => {
    const base = scratch();
    const head = scratch();
    writeResult(base, 'web.json', light);
    writeResult(head, 'web.json', light);
    writeResult(head, 'desktop.json', light);
    const result = run(['--base-dir', base, '--head-dir', head]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('desktop.json');
    expect(result.stdout).toContain('desktop result on main: missing');
  });

  it('fails an A/B regression that grew from a zero base', () => {
    const base = scratch();
    const head = scratch();
    writeResult(base, 'web.json', { ...light, typingMaxTaskMs: 0 });
    writeResult(base, 'desktop.json', light);
    writeResult(head, 'web.json', { ...light, typingMaxTaskMs: 74 });
    writeResult(head, 'desktop.json', light);
    const result = run(['--base-dir', base, '--head-dir', head]);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('| Longest task in typing (ms) | ≤ 50 ms | 0.0 | 74.0 | from 0 | regression |');
    expect(result.stdout).toContain('FAIL');
  });

  it('fails the A/B when main lacks a gated metric instead of dropping the regression check', () => {
    const base = scratch();
    const head = scratch();
    writeResult(base, 'web.json', { typingP95Ms: 10, typingP99Ms: 16, typingMaxTaskMs: 0, coldStartP50Ms: 500 });
    writeResult(base, 'desktop.json', light);
    writeResult(head, 'web.json', light);
    writeResult(head, 'desktop.json', light);
    const result = run(['--base-dir', base, '--head-dir', head]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('coldStartP95Ms');
    expect(result.stdout).toContain('web coldStartP95Ms on main: missing');
  });

  it('fails when the typing probe sampled fewer keys than were typed', () => {
    const dir = scratch();
    writeResult(dir, 'web.json', light, { typing: { typingKeystrokes: 190, typingLatencySamples: 120 } });
    writeResult(dir, 'desktop.json', light, { typing: { typingKeystrokes: 190, typingLatencySamples: 190 } });
    writeFileSync(join(dir, 'soak.json'), JSON.stringify(soak), 'utf8');
    const result = run(['--head-dir', dir, '--mode', 'nightly', '--report-only']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('sampled 120 of 190');
    expect(result.stdout).toContain('web typing probe samples (120 of 190)');
  });
});

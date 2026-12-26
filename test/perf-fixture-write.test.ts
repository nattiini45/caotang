/**
 * The perf fixture's writes and replacement (#395): a failed staging write keeps the old fixture,
 * a destination that gained a file is never deleted, a failed publication preserves every
 * writer's files and names where they are, --force keeps the old folder as a visible backup,
 * and the marker is opened without blocking.
 */

import type * as NodeFs from 'node:fs';
import { constants, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

let failWrites = false;
let onStagedWrite: ((path: string) => void) | null = null;
let onAfterRename: ((from: string, to: string) => void) | null = null;
const openFlags: number[] = [];

vi.mock('node:fs', async () => {
  const actual = await vi.importActual<typeof NodeFs>('node:fs');
  return {
    ...actual,
    openSync: ((...args: Parameters<typeof actual.openSync>) => {
      if (typeof args[1] === 'number') openFlags.push(args[1]);
      return actual.openSync(...args);
    }) as typeof actual.openSync,
    renameSync: ((...args: Parameters<typeof actual.renameSync>) => {
      const [from, to] = args;
      actual.renameSync(...args);
      const hook = onAfterRename;
      onAfterRename = null;
      hook?.(String(from), String(to));
    }) as typeof actual.renameSync,
    writeFileSync: ((...args: Parameters<typeof actual.writeFileSync>) => {
      const target = String(args[0]);
      if (failWrites && target.endsWith('caotang.json')) throw new Error('simulated full disk');
      const hook = onStagedWrite;
      if (hook) {
        onStagedWrite = null;
        hook(target);
      }
      return actual.writeFileSync(...args);
    }) as typeof actual.writeFileSync,
  };
});

import { FIXTURE_MARKER_FILE, writeFixture } from '../tools/perf/make-fixture.js';

function failureOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('expected the call to fail');
}

afterEach(() => {
  failWrites = false;
  onStagedWrite = null;
  onAfterRename = null;
  openFlags.length = 0;
});

describe('perf fixture publication', () => {
  it('keeps the old fixture and leaves no staging folder behind after a failed write', () => {
    const parent = mkdtempSync(join(tmpdir(), 'caotang-perf-replace-'));
    const owned = join(parent, 'fixture');
    try {
      writeFixture(owned, 395);
      const before = readFileSync(join(owned, 'caotang.json'), 'utf8');
      failWrites = true;
      try {
        expect(() => writeFixture(owned, 396, { force: true })).toThrow('simulated full disk');
        expect(readFileSync(join(owned, 'caotang.json'), 'utf8')).toBe(before);
        expect(readFileSync(join(owned, FIXTURE_MARKER_FILE), 'utf8')).toContain('make-fixture.ts');
        expect(readdirSync(parent)).toEqual(['fixture']);
      } finally {
        failWrites = false;
      }
      writeFixture(owned, 396, { force: true });
      expect(readFileSync(join(owned, 'caotang.json'), 'utf8')).not.toBe(before);
      expect(readdirSync(parent).sort()).toEqual(['fixture', 'fixture.old']);
      expect(readFileSync(join(parent, 'fixture.old', 'caotang.json'), 'utf8')).toBe(before);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it('never deletes a file another writer put in an initially empty destination', () => {
    const parent = mkdtempSync(join(tmpdir(), 'caotang-perf-empty-'));
    const destination = join(parent, 'fixture');
    mkdirSync(destination);
    try {
      onStagedWrite = () => {
        writeFileSync(join(destination, 'concurrent.txt'), 'keep me', 'utf8');
      };
      const failure = failureOf(() => writeFixture(destination, 395));
      expect(readFileSync(join(destination, 'concurrent.txt'), 'utf8')).toBe('keep me');
      expect(readdirSync(destination)).toEqual(['concurrent.txt']);
      const staging = readdirSync(parent).find((name) => name.startsWith('.make-fixture-'));
      expect(staging).toBeDefined();
      expect(readFileSync(join(parent, staging ?? '', 'caotang.json'), 'utf8')).toContain('"app": "caotang"');
      expect(failure).toContain(destination);
      expect(failure).toContain(join(parent, staging ?? ''));
      expect(failure).toMatch(/not empty|ENOTEMPTY/);
    } finally {
      onStagedWrite = null;
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it('preserves every writer’s files and names their paths when publication fails', () => {
    const parent = mkdtempSync(join(tmpdir(), 'caotang-perf-publish-'));
    const owned = join(parent, 'fixture');
    try {
      writeFixture(owned, 395);
      const before = readFileSync(join(owned, 'caotang.json'), 'utf8');
      onAfterRename = (from) => {
        if (from === owned) {
          mkdirSync(owned);
          writeFileSync(join(owned, 'rival.txt'), 'rival', 'utf8');
        }
      };
      const failure = failureOf(() => writeFixture(owned, 396, { force: true }));
      expect(readFileSync(join(owned, 'rival.txt'), 'utf8')).toBe('rival');
      expect(readdirSync(owned)).toEqual(['rival.txt']);
      const backup = join(parent, 'fixture.old');
      const staging = readdirSync(parent).find((name) => name.startsWith('.make-fixture-'));
      expect(staging).toBeDefined();
      expect(readFileSync(join(parent, staging ?? '', 'caotang.json'), 'utf8')).not.toBe(before);
      expect(readFileSync(join(backup, 'caotang.json'), 'utf8')).toBe(before);
      expect(failure).toContain('could not publish the fixture to ' + owned);
      expect(failure).toContain(join(parent, staging ?? ''));
      expect(failure).toContain(backup);
    } finally {
      onAfterRename = null;
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it('keeps a replaced destination in a visible backup and prints its path', () => {
    const parent = mkdtempSync(join(tmpdir(), 'caotang-perf-backup-'));
    const owned = join(parent, 'fixture');
    const original = join(parent, 'original');
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      writeFixture(owned, 395);
      const before = readFileSync(join(owned, 'caotang.json'), 'utf8');
      onStagedWrite = () => {
        renameSync(owned, original);
        mkdirSync(owned);
        writeFileSync(join(owned, 'foreign.txt'), 'keep me', 'utf8');
      };
      const summary = writeFixture(owned, 396, { force: true });
      expect(summary.seed).toBe('396');
      expect(readFileSync(join(owned, 'caotang.json'), 'utf8')).not.toBe(before);
      const backup = join(parent, 'fixture.old');
      expect(readFileSync(join(backup, 'foreign.txt'), 'utf8')).toBe('keep me');
      expect(readFileSync(join(original, 'caotang.json'), 'utf8')).toBe(before);
      const printed = stderr.mock.calls.map((call) => String(call[0])).join('');
      expect(printed).toContain(backup);
      expect(printed).toContain('removed by hand');
    } finally {
      onStagedWrite = null;
      stderr.mockRestore();
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it('rejects a symlink destination instead of replacing the link', () => {
    const parent = mkdtempSync(join(tmpdir(), 'caotang-perf-link-'));
    const target = join(parent, 'target');
    const link = join(parent, 'link');
    try {
      writeFixture(target, 395);
      symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
      expect(() => writeFixture(link, 396, { force: true })).toThrow(/symbolic link/);
      expect(lstatSync(link).isSymbolicLink()).toBe(true);
      expect(readFileSync(join(target, 'caotang.json'), 'utf8')).toContain('"app": "caotang"');
      expect(readdirSync(join(target, 'docs')).length).toBeGreaterThan(0);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it('opens the fixture marker non-blocking and without following links', () => {
    const parent = mkdtempSync(join(tmpdir(), 'caotang-perf-marker-'));
    const owned = join(parent, 'fixture');
    try {
      writeFixture(owned, 395);
      openFlags.length = 0;
      writeFixture(owned, 396, { force: true });
      expect(openFlags.length).toBeGreaterThan(0);
      const noFollow = constants.O_NOFOLLOW ?? 0;
      const nonBlock = constants.O_NONBLOCK ?? 0;
      for (const flags of openFlags) {
        expect(flags & (constants.O_WRONLY | constants.O_RDWR)).toBe(0);
        if (noFollow !== 0) expect(flags & noFollow).toBe(noFollow);
        if (nonBlock !== 0) expect(flags & nonBlock).toBe(nonBlock);
      }
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });
});

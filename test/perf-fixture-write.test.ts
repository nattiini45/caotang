/**
 * Interrupted writes of the perf fixture (#395): a failure while replacing a generated folder
 * leaves the old fixture intact and retryable with --force, and removes any staging copy.
 */

import type * as NodeFs from 'node:fs';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

let failWrites = false;

vi.mock('node:fs', async () => {
  const actual = await vi.importActual<typeof NodeFs>('node:fs');
  return {
    ...actual,
    writeFileSync: ((...args: Parameters<typeof actual.writeFileSync>) => {
      if (failWrites && String(args[0]).endsWith('caotang.json')) throw new Error('simulated full disk');
      return actual.writeFileSync(...args);
    }) as typeof actual.writeFileSync,
  };
});

import { FIXTURE_MARKER_FILE, writeFixture } from '../tools/perf/make-fixture.js';

describe('a failed fixture replacement', () => {
  it('keeps the old fixture and leaves no staging folder behind', () => {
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
      expect(readdirSync(parent)).toEqual(['fixture']);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });
});

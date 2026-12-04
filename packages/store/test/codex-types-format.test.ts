/**
 * halls.md §4.3: the hall codex types are a v5 boundary. A project that holds an entry of one is written at v5; any other project keeps
 * the version its data needs, so a hall without such entries moves no version.
 */

import { describe, expect, it } from 'vitest';
import { CODEX_TYPES, createEmptyManifest, type Manifest } from '../src/index.js';
import { requiredManifestVersion } from '../src/manifest.js';

const T = new Date('2026-12-04T10:00:00.000Z');

function withEntry(type: string): Manifest {
  const m = createEmptyManifest('Thesis', T);
  m.codex = [{ id: 'c_5H8QK2M9RT', name: 'A source', aliases: [], type, description: '', includePolicy: 'detected', caseSensitive: false, exclude: [], attachments: [], keywords: [], origin: 'manual', sources: [], createdAt: T.toISOString(), updatedAt: T.toISOString() }] as Manifest['codex'];
  return m;
}

describe('the hall codex types', () => {
  it('are appended after other, in this order', () => {
    expect(CODEX_TYPES.slice(-4)).toEqual(['other', 'source', 'term', 'authority']);
  });

  it('write a project holding one at v5', () => {
    for (const type of ['source', 'term', 'authority']) expect(requiredManifestVersion(withEntry(type)), type).toBe(5);
  });

  it('leave a project with only the original types at its own version', () => {
    for (const type of ['character', 'location', 'object', 'lore', 'subplot', 'other']) expect(requiredManifestVersion(withEntry(type)), type).toBe(1);
  });
});

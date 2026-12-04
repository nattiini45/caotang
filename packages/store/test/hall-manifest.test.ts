/**
 * The hall keys in the manifest — [halls.md §4.1](docs/architecture/halls.md), [project-format.md §2](docs/architecture/project-format.md).
 */

import { describe, expect, it } from 'vitest';
import { createEmptyManifest, serializeManifest, validateManifest, type Manifest } from '../src/index.js';

const T = new Date('2026-12-04T10:00:00.000Z');

function roundTrip(m: Manifest) {
  const loaded = validateManifest(JSON.parse(serializeManifest(m)) as Manifest, { docFiles: [] });
  return { loaded, text: serializeManifest(loaded.manifest as Manifest) };
}

describe('hall and codexTypeLabels', () => {
  it('leaves a hall-less manifest byte-identical through a load and a save', () => {
    const m = createEmptyManifest('The Lighthouse Keeper', T);
    const before = serializeManifest(m);
    const { loaded, text } = roundTrip(m);
    expect(text).toBe(before);
    expect(before).not.toContain('"hall"');
    expect(before).not.toContain('"codexTypeLabels"');
    expect(loaded.warnings).toEqual([]);
  });

  it('keeps a hall, including an id and starter this build does not know, through a round trip', () => {
    const m = createEmptyManifest('Field Notes', T);
    m.hall = { id: 'future-hall', version: 3, starter: 'almanac' };
    m.codexTypeLabels = { subplot: 'Argument', character: 'Person' };
    const { loaded, text } = roundTrip(m);
    expect(loaded.warnings).toEqual([]);
    expect((loaded.manifest as Manifest).hall).toEqual({ id: 'future-hall', version: 3, starter: 'almanac' });
    expect(text).toContain('  "hall": { "id": "future-hall", "version": 3, "starter": "almanac" },');
    expect(text).toContain('  "codexTypeLabels": { "subplot": "Argument", "character": "Person" }');
  });

  it('writes the two keys after agent and before timeline', () => {
    const m = createEmptyManifest('Order', T);
    m.agent = { rules: [{ effect: 'deny', tool: 'doc.write' }] } as Manifest['agent'];
    m.hall = { id: 'study', version: 1 };
    m.codexTypeLabels = { subplot: 'Argument' };
    m.timeline = { lens: 'day' };
    const text = serializeManifest(m);
    const at = (k: string) => text.indexOf(`\n  "${k}":`);
    expect(at('agent')).toBeGreaterThan(0);
    expect(at('agent')).toBeLessThan(at('hall'));
    expect(at('hall')).toBeLessThan(at('codexTypeLabels'));
    expect(at('codexTypeLabels')).toBeLessThan(at('timeline'));
  });

  it('never changes a stored codex type: a label is display only', () => {
    const m = createEmptyManifest('Labels', T);
    m.codexTypeLabels = { character: 'Party' };
    m.codex = [{ id: 'c_5H8QK2M9RT', name: 'Lessor', aliases: [], type: 'character', description: '', includePolicy: 'detected', caseSensitive: false, exclude: [], attachments: [], keywords: [], origin: 'manual', sources: [], createdAt: T.toISOString(), updatedAt: T.toISOString() }] as Manifest['codex'];
    const { loaded } = roundTrip(m);
    expect((loaded.manifest as Manifest).codex?.[0]?.type).toBe('character');
    expect((loaded.manifest as Manifest).codexTypeLabels).toEqual({ character: 'Party' });
  });

  it('drops a label for a key that is not a codex type, and a bad label, with a warning', () => {
    const m = createEmptyManifest('Bad labels', T) as Manifest & Record<string, unknown>;
    m.codexTypeLabels = { spaceship: 'Vessel', subplot: '', lore: 'Lore notes' };
    const loaded = validateManifest(m, { docFiles: [] });
    expect(loaded.warnings.map((w) => w.path).sort()).toEqual(['codexTypeLabels.spaceship', 'codexTypeLabels.subplot']);
    expect((loaded.manifest as Manifest).codexTypeLabels).toEqual({ lore: 'Lore notes' });
  });

  it('drops a malformed hall with a warning and never refuses the project', () => {
    for (const [hall, path] of [
      ['study', 'hall'],
      [{ id: 'Study Hall', version: 1 }, 'hall'],
      [{ id: 'study', version: 0 }, 'hall.version'],
      [{ id: 'study', version: 1.5 }, 'hall.version'],
    ] as const) {
      const m = createEmptyManifest('Bad hall', T) as Manifest & Record<string, unknown>;
      m['hall'] = hall;
      const loaded = validateManifest(m, { docFiles: [] });
      expect(loaded.errors.filter((e) => e.fatal), JSON.stringify(hall)).toEqual([]);
      expect(loaded.warnings.map((w) => w.path), JSON.stringify(hall)).toContain(path);
      expect((loaded.manifest as Manifest).hall).toBeUndefined();
    }
  });

  it('keeps the hall but drops a bad starter or an unknown field under it', () => {
    const m = createEmptyManifest('Starter', T) as Manifest & Record<string, unknown>;
    m['hall'] = { id: 'study', version: 1, starter: '', colour: 'blue' };
    const loaded = validateManifest(m, { docFiles: [] });
    expect(loaded.warnings.map((w) => w.path).sort()).toEqual(['hall.colour', 'hall.starter']);
    expect((loaded.manifest as Manifest).hall).toEqual({ id: 'study', version: 1 });
  });
});

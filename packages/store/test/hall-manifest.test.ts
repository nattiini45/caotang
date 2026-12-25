/**
 * The hall keys in the manifest — [halls.md §4.1](docs/architecture/halls.md), [project-format.md §2](docs/architecture/project-format.md).
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  MANIFEST_FILE,
  MemoryArtifactFs,
  createEmptyManifest,
  readProject,
  serializeManifest,
  validateManifest,
  type Manifest,
} from '../src/index.js';
import { codexEntry } from '../src/testing.js';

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
    m.codex = [codexEntry({ id: 'c_5H8QK2M9RT', name: 'Lessor', createdAt: T.toISOString(), updatedAt: T.toISOString() })];
    const { loaded } = roundTrip(m);
    expect((loaded.manifest as Manifest).codex?.[0]?.type).toBe('character');
    expect((loaded.manifest as Manifest).codexTypeLabels).toEqual({ character: 'Party' });
  });

  it('drops a label for a key that is not a codex type, and a bad label, with a warning', () => {
    const m = createEmptyManifest('Bad labels', T);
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
      const m = createEmptyManifest('Bad hall', T);
      (m as unknown as Record<string, unknown>)['hall'] = hall;
      const loaded = validateManifest(m, { docFiles: [] });
      expect(loaded.errors.filter((e) => e.fatal), JSON.stringify(hall)).toEqual([]);
      expect(loaded.warnings.map((w) => w.path), JSON.stringify(hall)).toContain(path);
      expect((loaded.manifest as Manifest).hall).toBeUndefined();
    }
  });

  it('keeps the hall but drops a bad starter or an unknown field under it', () => {
    const m = createEmptyManifest('Starter', T);
    (m as unknown as Record<string, unknown>)['hall'] = { id: 'study', version: 1, starter: '', colour: 'blue' };
    const loaded = validateManifest(m, { docFiles: [] });
    expect(loaded.warnings.map((w) => w.path).sort()).toEqual(['hall.colour', 'hall.starter']);
    expect((loaded.manifest as Manifest).hall).toEqual({ id: 'study', version: 1 });
  });
});


/**
 * The stand-in for a build without halls (#433, halls.md §4.1): a checked-in project whose manifest an older build saved after it
 * dropped the two manifest keys it does not know, `hall` and `codexTypeLabels`. Loading it through the store's normal tolerant path
 * must keep every node, every document body and every codex entry; and the current build must keep both keys with no dropped-field
 * notice, so a hall project still opens without a loss.
 */
describe('a hall project saved by a build without halls (fixtures/hall-stripped)', () => {
  const FIXTURE = fileURLToPath(new URL('./fixtures/hall-stripped', import.meta.url));
  const HALL = { id: 'study', version: 1, starter: 'thesis' };
  const LABELS = { subplot: 'Argument', character: 'Person' };

  /** The saved folder in memory: `caotang.json` with `change` applied, and the `docs/` and `codex/` files beside it. */
  function savedFolder(change: (manifest: Record<string, unknown>) => void = () => undefined): MemoryArtifactFs {
    const fs = new MemoryArtifactFs();
    const manifest = JSON.parse(readFileSync(join(FIXTURE, MANIFEST_FILE), 'utf8')) as Record<string, unknown>;
    change(manifest);
    fs.putFile(MANIFEST_FILE, JSON.stringify(manifest));
    for (const folder of ['docs', 'codex']) {
      for (const name of readdirSync(join(FIXTURE, folder))) {
        fs.putFile(`${folder}/${name}`, readFileSync(join(FIXTURE, folder, name), 'utf8'));
      }
    }
    return fs;
  }

  it('opens the stripped fixture with no dropped field, keeping every node, document body and codex entry', async () => {
    const loaded = await readProject(savedFolder(), { now: T });
    expect(loaded.report.ok).toBe(true);
    expect(loaded.state.manifest.hall).toBeUndefined();
    expect(loaded.state.manifest.codexTypeLabels).toBeUndefined();
    // The fixture carries no field this build drops: the two an older build named as dropped are already gone, and nothing else is lost.
    expect(loaded.notices.filter((notice) => notice.droppedField !== undefined)).toEqual([]);

    expect(loaded.state.manifest.tree.map((node) => [node.id, node.parentId, node.type, node.title])).toEqual([
      ['root', null, 'root', 'Thesis Notes'],
      ['manuscript', 'root', 'folder', 'Manuscript'],
      ['research', 'root', 'folder', 'Research'],
      ['n_7K2QX9M4A1', 'manuscript', 'folder', 'Introduction'],
      ['n_AQ5T03R7D4', 'n_7K2QX9M4A1', 'document', 'Research question'],
      ['n_9P4SZ2Q6C3', 'n_7K2QX9M4A1', 'document', 'Thesis statement'],
      ['n_8M3RY1N5B2', 'research', 'document', 'Start here'],
    ]);
    expect([...loaded.state.documents.keys()].sort()).toEqual(['n_8M3RY1N5B2', 'n_9P4SZ2Q6C3', 'n_AQ5T03R7D4']);
    expect(loaded.state.documents.get('n_AQ5T03R7D4')?.body).toBe('What makes a load tolerant?');
    expect(loaded.state.documents.get('n_9P4SZ2Q6C3')?.body).toBe('');
    expect(loaded.state.documents.get('n_8M3RY1N5B2')?.body).toBe(
      'Three things before the first sentence.\n\n1. Write your research question on the *Research question* page.\n',
    );
    expect((loaded.state.manifest.codex ?? []).map((entry) => [entry.id, entry.name, entry.type, entry.description])).toEqual([
      ['c_0000000001', 'A source you already rely on', 'source', 'Replace this line with the work you cite most.'],
      ['c_0000000002', 'A term to define', 'term', 'The words your thesis uses in one fixed sense go here, with their definition.'],
    ]);
  });

  it('keeps both hall keys when they are still in the manifest, and names neither as dropped', async () => {
    const loaded = await readProject(
      savedFolder((manifest) => {
        manifest['hall'] = HALL;
        manifest['codexTypeLabels'] = LABELS;
      }),
      { now: T },
    );
    expect(loaded.report.ok).toBe(true);
    expect(loaded.state.manifest.hall).toEqual(HALL);
    expect(loaded.state.manifest.codexTypeLabels).toEqual(LABELS);
    expect(loaded.notices.filter((notice) => notice.droppedField !== undefined)).toEqual([]);
  });

  it('names a field this build does not know as dropped on the next save, so the no-notice checks are not vacuous', async () => {
    const loaded = await readProject(
      savedFolder((manifest) => {
        manifest['hall'] = HALL;
        manifest['codexTypeLabels'] = LABELS;
        manifest['colour'] = 'teal';
      }),
      { now: T },
    );
    const dropped = loaded.notices.filter((notice) => notice.droppedField !== undefined);
    // This is the notice channel an older build used for hall and codexTypeLabels: it names the field it does not know and keeps the rest.
    expect(dropped.map((notice) => notice.droppedField)).toEqual(['colour']);
    expect(loaded.state.manifest.hall).toEqual(HALL);
    expect(loaded.state.manifest.codexTypeLabels).toEqual(LABELS);
    expect(loaded.state.manifest.tree.map((node) => node.id)).toContain('n_AQ5T03R7D4');
    expect((loaded.state.manifest.codex ?? []).map((entry) => entry.id)).toEqual(['c_0000000001', 'c_0000000002']);
  });
});

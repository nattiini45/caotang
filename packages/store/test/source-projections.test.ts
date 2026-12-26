/** Unreachable re-extraction projections — sources-and-evidence.md §5.4. */

import { describe, expect, it } from 'vitest';
import type { Source, SourcesFileData } from '@caotang/sources';
import {
  dropUnreachableSourceProjections,
  isSourceRetextProjectionPath,
  MemoryArtifactFs,
  reachableSourceProjectionPaths,
  shelfProjectionReferences,
  undoGroupSourceProjections,
  UndoRetentionLedger,
  unreachableSourceProjectionPaths,
  type SourceProjectionReach,
} from '../src/index.js';

const ID = 's_0123456789';
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const HASH_C = 'c'.repeat(64);
const CURRENT = `sources/${ID}.text.${HASH_A}.json`;
const OLD = `sources/${ID}.text.${HASH_B}.json`;
const OTHER_OLD = `sources/${ID}.text.${HASH_C}.json`;
const CANONICAL = `sources/${ID}.text.json`;
const ORIGINAL = `sources/${ID}.pdf`;
const STAMP = '2026-12-07T00:00:00.000Z';

function source(artifact?: string): Source {
  return {
    id: ID,
    kind: 'pdf',
    title: 'A paper',
    origin: { importedAt: STAMP, via: 'file' },
    file: ORIGINAL,
    text: { extractor: 'test-1', sha256: HASH_A, extractedAt: STAMP, ...(artifact === undefined ? {} : { artifact }) },
    addedAt: STAMP,
    updatedAt: STAMP,
  };
}

function shelf(artifact?: string): SourcesFileData {
  return { version: 1, sources: [source(artifact)], annotations: [] };
}

/** A reader for a sweep that stays still: the same shelf, retained paths and revision every time it is asked. */
function still(current: SourcesFileData, retained: readonly string[] = [], revision = 0): () => SourceProjectionReach {
  return () => ({ shelf: current, retained, revision, preserved: [], complete: true });
}

describe('re-extraction projection reachability', () => {
  it('treats only content-named re-extraction projections as sweep candidates', () => {
    expect(isSourceRetextProjectionPath(CURRENT)).toBe(true);
    expect(isSourceRetextProjectionPath(CANONICAL)).toBe(false);
    expect(isSourceRetextProjectionPath(ORIGINAL)).toBe(false);
    expect(unreachableSourceProjectionPaths([CANONICAL, ORIGINAL, CURRENT, OLD], reachableSourceProjectionPaths(shelf(CURRENT)))).toEqual([OLD]);
  });

  it('keeps a projection a shelf record names and drops one neither root names', () => {
    const reachable = reachableSourceProjectionPaths(shelf(CURRENT));
    expect(reachable.has(CURRENT)).toBe(true);
    expect(unreachableSourceProjectionPaths([CURRENT, OLD], reachable)).toEqual([OLD]);
    // A record without the artifact field names the canonical projection, which is never a candidate.
    expect(reachableSourceProjectionPaths(shelf()).has(CANONICAL)).toBe(false);
  });

  it('keeps a projection an open undo capture can still restore', () => {
    // The live shelf moved on to CURRENT, while the open undo group's captured shelf still names OLD.
    const reachable = reachableSourceProjectionPaths(shelf(CURRENT), [OLD]);
    expect(unreachableSourceProjectionPaths([CURRENT, OLD], reachable)).toEqual([]);
  });

  it('drops unreachable projections from an artifact set and leaves every other file', async () => {
    const fs = new MemoryArtifactFs();
    for (const path of [ORIGINAL, CANONICAL, CURRENT, OLD]) await fs.writeAtomic(path, '{}');
    const removed = await dropUnreachableSourceProjections(fs, still(shelf(CURRENT)));
    expect(removed).toEqual([OLD]);
    expect(await fs.exists(OLD)).toBe(false);
    expect(await fs.exists(CURRENT)).toBe(true);
    expect(await fs.exists(CANONICAL)).toBe(true);
    expect(await fs.exists(ORIGINAL)).toBe(true);
  });

  it('writes nothing when the sweep finds no unreachable projection', async () => {
    class CountingFs extends MemoryArtifactFs {
      removes = 0;
      writes = 0;
      override async remove(path: string): Promise<void> {
        this.removes += 1;
        await super.remove(path);
      }
      override async writeAtomic(path: string, contents: string): Promise<void> {
        this.writes += 1;
        await super.writeAtomic(path, contents);
      }
      override async writeBytesAtomic(path: string, bytes: Uint8Array): Promise<void> {
        this.writes += 1;
        await super.writeBytesAtomic(path, bytes);
      }
    }
    const fs = new CountingFs();
    await fs.writeAtomic(CURRENT, '{}');
    await fs.writeAtomic(CANONICAL, '{}');
    fs.writes = 0;
    const removed = await dropUnreachableSourceProjections(fs, still(shelf(CURRENT)));
    expect(removed).toEqual([]);
    expect(fs.removes).toBe(0);
    expect(fs.writes).toBe(0);
  });

  it('re-reads reachability at each removal and aborts when the shelf identity moved since the sweep began', async () => {
    const fs = new MemoryArtifactFs();
    for (const path of [CURRENT, OLD, OTHER_OLD]) await fs.writeAtomic(path, '{}');
    const beginning = shelf(CURRENT);
    const movedOn = shelf(CURRENT);
    let calls = 0;
    const removed = await dropUnreachableSourceProjections(fs, () => {
      calls += 1;
      // A command replaced the live shelf while the listing ran: the sweep must remove nothing.
      return { shelf: calls === 1 ? beginning : movedOn, retained: [], revision: 0, preserved: [], complete: true };
    });
    expect(removed).toEqual([]);
    expect(await fs.exists(OLD)).toBe(true);
    expect(await fs.exists(OTHER_OLD)).toBe(true);
  });

  it('removes nothing further once the ledger revision moves during the sweep', async () => {
    const fs = new MemoryArtifactFs();
    for (const path of [CURRENT, OLD, OTHER_OLD]) await fs.writeAtomic(path, '{}');
    const current = shelf(CURRENT);
    let calls = 0;
    const removed = await dropUnreachableSourceProjections(fs, () => {
      calls += 1;
      // The first removal decision sees the same ledger; the second sees a capture that landed meanwhile.
      return { shelf: current, retained: [], revision: calls <= 2 ? 0 : 1, preserved: [], complete: true };
    });
    expect(removed).toEqual([OLD]);
    expect(await fs.exists(OLD)).toBe(false);
    expect(await fs.exists(OTHER_OLD)).toBe(true);
  });

  it('includes a projection a preserved unreadable record names when its shape is understood', () => {
    const preserved = shelfProjectionReferences({
      sources: [source(CURRENT)],
      unreadableSources: [{ index: 1, value: { id: 's_1123456789', kind: 'future', title: 'Future', text: { artifact: OLD } } }],
    });
    expect(preserved).toEqual({ complete: true, paths: [CURRENT, OLD].sort() });
    // An unreadable record whose shape this build cannot read leaves the reference list incomplete.
    expect(shelfProjectionReferences({ sources: [source(CURRENT)], unreadableSources: [{ index: 1, value: { text: 'not a record' } }] }).complete).toBe(false);
    // A sources field that is not a list is incomplete too, and an entry that names nothing is understood.
    expect(shelfProjectionReferences({ sources: [], unreadableSources: [{ index: -1, value: 'oops' }] }).complete).toBe(false);
    expect(shelfProjectionReferences({ sources: [], unreadableSources: [{ index: 0, value: { id: 's_1123456789', text: { artifact: CANONICAL } } }] })).toEqual({ complete: true, paths: [] });
  });

  it('removes nothing when the shelf cannot be read completely', async () => {
    const fs = new MemoryArtifactFs();
    for (const path of [CURRENT, OLD]) await fs.writeAtomic(path, '{}');
    const removed = await dropUnreachableSourceProjections(fs, () => ({ shelf: shelf(CURRENT), retained: [], revision: 0, preserved: [], complete: false }));
    expect(removed).toEqual([]);
    expect(await fs.exists(OLD)).toBe(true);
  });

  it('retains a captured projection only while its undo group is on the stack', () => {
    const ledger = new UndoRetentionLedger();
    ledger.noteProjection('cmd_1', [OLD], 'a captured source shelf');
    const group = { entries: [{ kind: 'compensable', commandId: 'cmd_1' }] };
    expect(undoGroupSourceProjections([group], ledger)).toEqual([OLD]);
    // The group was live and is gone: the capture stops retaining.
    expect(undoGroupSourceProjections([], ledger)).toEqual([]);
    expect(ledger.projectionPathsOf('cmd_1')).toEqual([]);
  });

  it('keeps a note for a command whose undo group is not registered yet through a reconcile', () => {
    const ledger = new UndoRetentionLedger();
    // A retext notes its projection before writing the file and before the bus registers its undo entry.
    ledger.noteProjection('cmd_pending', [CURRENT], 'a re-extraction writing its projection');
    expect(undoGroupSourceProjections([], ledger)).toEqual([CURRENT]);
    // A second reconcile before the group arrives still keeps it.
    expect(undoGroupSourceProjections([], ledger)).toEqual([CURRENT]);
    // Once registered it is an ordinary live capture, and once that group leaves the stack it stops retaining.
    const group = { entries: [{ kind: 'compensable', commandId: 'cmd_pending' }] };
    expect(undoGroupSourceProjections([group], ledger)).toEqual([CURRENT]);
    expect(undoGroupSourceProjections([], ledger)).toEqual([]);
    // A command registered and undone before any reconcile saw it live is stale all the same.
    const undone = new UndoRetentionLedger();
    undone.noteProjection('cmd_gone', [OLD], 'a re-extraction capture');
    expect(undoGroupSourceProjections([], undone, ['cmd_gone'])).toEqual([]);
    expect(undone.projectionPathsOf('cmd_gone')).toEqual([]);
  });
});

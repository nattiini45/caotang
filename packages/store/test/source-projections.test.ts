/** Unreachable re-extraction projections — sources-and-evidence.md §5.4. */

import { describe, expect, it } from 'vitest';
import type { Source, SourcesFileData } from '@caotang/sources';
import {
  dropUnreachableSourceProjections,
  isSourceRetextProjectionPath,
  MemoryArtifactFs,
  reachableSourceProjectionPaths,
  undoGroupSourceProjections,
  UndoRetentionLedger,
  unreachableSourceProjectionPaths,
} from '../src/index.js';

const ID = 's_0123456789';
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const CURRENT = `sources/${ID}.text.${HASH_A}.json`;
const OLD = `sources/${ID}.text.${HASH_B}.json`;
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
    const removed = await dropUnreachableSourceProjections(fs, reachableSourceProjectionPaths(shelf(CURRENT)));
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
    const removed = await dropUnreachableSourceProjections(fs, reachableSourceProjectionPaths(shelf(CURRENT)));
    expect(removed).toEqual([]);
    expect(fs.removes).toBe(0);
    expect(fs.writes).toBe(0);
  });

  it('retains a captured projection only while its undo group is on the stack', () => {
    const ledger = new UndoRetentionLedger();
    ledger.noteProjection('cmd_1', [OLD], 'a captured source shelf');
    const group = { entries: [{ kind: 'compensable', commandId: 'cmd_1' }] };
    expect(undoGroupSourceProjections([group], ledger)).toEqual([OLD]);
    // An undone or dropped group is gone, so the capture stops retaining.
    expect(undoGroupSourceProjections([], ledger)).toEqual([]);
    expect(ledger.projectionPathsOf('cmd_1')).toEqual([]);
  });
});

/**
 * Citation projection reads in the desktop findings scan (coherence.md §5.4, sources-and-evidence.md §5.6, #437): a storage
 * rejection is a refusal and not a rejected scan, a scan that asks for no quote check reads no artifact, a shelf edit while the
 * scan runs makes its result stale, a cancel stops the reads, and a projection over the shelf cap is unreadable.
 */

import { describe, expect, it, vi } from 'vitest';
import { emptyCoherenceFile, type ScanComputeOutcome } from '@caotang/coherence';
import { computeScanWorker, type ScanWorkerInput } from '@caotang/harness';
import { SOURCE_LIMITS, type ProjectState, type ReadingProjection, type Source, type SourceAnchor, type SourceAnnotation } from '@caotang/store';
import { buildState } from '../../../packages/coherence/test/fixtures.js';
import { SessionFindings } from '../src/app/session-coherence/findings.js';
import type { FindingsHost } from '../src/app/session-coherence/types.js';
import type { HarnessWorkerHandle } from '../src/workers/harness-worker-port.js';
import { deferred } from './support/async.js';
import { setupNodeDom } from './support/env.js';

setupNodeDom();

const NOW = new Date('2026-10-01T09:00:00.000Z');
const SOURCE = 's_7K2QX9M4A1';
const OTHER = 's_8M3RY1N5B2';
const PROJECTION: ReadingProjection = { version: 1, extractor: 'test', pages: [{ width: 612, height: 792, lines: ['A plain sentence.'] }] };

function shelfSource(id: string): Source {
  return {
    id,
    kind: 'pdf',
    title: 'The Harbour Act',
    origin: { importedAt: NOW.toISOString(), via: 'file' },
    file: `sources/${id}.pdf`,
    sha256: 'ABC',
    text: { extractor: 'test', sha256: 'DEF', pages: 1, extractedAt: NOW.toISOString() },
    addedAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    bibliographyKey: 'act1997',
  };
}

function annotation(id: string, sourceId: string): SourceAnnotation {
  const anchor: SourceAnchor = { address: { page: 0 }, from: 0, to: 11, exact: 'Gone words.', prefix: '', suffix: '', sourceSha: 'ABC', textSha: 'DEF' };
  return { id, sourceId, kind: 'citation', anchor, origin: 'writer', createdAt: NOW.toISOString(), updatedAt: NOW.toISOString() };
}

function stateWithShelf(): ProjectState {
  const state = buildState({ scenes: [{ id: 'n_SCENE00001', title: 'Scene', body: 'See [@act1997].' }] });
  state.sources = {
    version: 1,
    sources: [shelfSource(SOURCE), shelfSource(OTHER)],
    annotations: [annotation('h_7K2QX9M4A1', SOURCE), annotation('h_8M3RY1N5B2', OTHER)],
  };
  return state;
}

function workerOf(scan: HarnessWorkerHandle['scan']): HarnessWorkerHandle {
  return { assemble: vi.fn(), scan, dispose: vi.fn() } as unknown as HarnessWorkerHandle;
}

function makeFindings(state: ProjectState, worker: HarnessWorkerHandle, read: FindingsHost['readSourceArtifact']): SessionFindings {
  const findings = new SessionFindings({
    state,
    stopped: () => false,
    changed: () => {},
    bump: () => {},
    harness: () => undefined,
    reviewRunning: () => false,
    worker: () => worker,
    readSourceArtifact: read,
  });
  findings.attach({ file: emptyCoherenceFile(), writable: true, notices: [] }, { save: async () => {}, attachFolder: async () => {} });
  return findings;
}

const bytesOf = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value));

describe('the desktop citation projection reads', () => {
  it('returns a structured failure, publishing nothing, when a projection read rejects', async () => {
    const state = stateWithShelf();
    const scan = vi.fn(async (input: ScanWorkerInput) => computeScanWorker(input));
    const read = vi.fn(async (): Promise<Uint8Array | undefined> => { throw new Error('IndexedDB failed'); });
    const findings = makeFindings(state, workerOf(scan), read);
    const result = await findings.scanAsync({ approvedLargeScope: false });
    expect(result).toMatchObject({ ok: false, code: 'storage-failed' });
    expect(scan).not.toHaveBeenCalled();
    expect(findings.inFlight()).toBe(false);
    expect(state.coherence?.runs ?? []).toHaveLength(0);
    expect(state.coherence?.findings ?? []).toHaveLength(0);
  });

  it('reads no projection for a scan that asks for no quote check', async () => {
    const state = stateWithShelf();
    const scan = vi.fn(async (input: ScanWorkerInput) => computeScanWorker(input));
    const read = vi.fn(async (): Promise<Uint8Array | undefined> => { throw new Error('should not be read'); });
    const findings = makeFindings(state, workerOf(scan), read);
    const result = await findings.scanAsync({ approvedLargeScope: false, checks: ['draft.placeholders'] });
    expect(result.ok).toBe(true);
    expect(read).not.toHaveBeenCalled();
    expect(scan).toHaveBeenCalledOnce();
  });

  it('refuses a result when the shelf annotations changed while the worker computed', async () => {
    const state = stateWithShelf();
    const started = deferred<ScanWorkerInput>();
    const finish = deferred<ScanComputeOutcome>();
    const scan = vi.fn((input: ScanWorkerInput) => {
      started.resolve(input);
      return finish.promise;
    });
    const read = vi.fn(async (): Promise<Uint8Array | undefined> => bytesOf(PROJECTION));
    const findings = makeFindings(state, workerOf(scan), read);
    const pending = findings.scanAsync({ approvedLargeScope: false });
    const input = await started.promise;
    const outcome = await computeScanWorker(input);
    // Removing the annotation (a repair) while the worker holds the old shelf must not publish a warning for it.
    state.sources = { ...state.sources!, annotations: state.sources!.annotations.filter((item) => item.sourceId !== SOURCE) };
    finish.resolve(outcome);
    const result = await pending;
    expect(result).toMatchObject({ ok: false, code: 'stale' });
    expect(state.coherence?.findings ?? []).toHaveLength(0);
  });

  it('stops reading shelf artifacts when the scan is cancelled during the first read', async () => {
    const state = stateWithShelf();
    const firstRead = deferred<Uint8Array | undefined>();
    const read = vi.fn((): Promise<Uint8Array | undefined> => firstRead.promise);
    const scan = vi.fn(async (input: ScanWorkerInput) => computeScanWorker(input));
    const findings = makeFindings(state, workerOf(scan), read);
    const pending = findings.scanAsync({ approvedLargeScope: false });
    await Promise.resolve();
    expect(read).toHaveBeenCalledTimes(1);
    findings.cancel();
    firstRead.resolve(bytesOf(PROJECTION));
    const result = await pending;
    expect(result).toMatchObject({ ok: false, code: 'cancelled' });
    expect(read).toHaveBeenCalledTimes(1);
    expect(scan).not.toHaveBeenCalled();
    expect(state.coherence?.runs ?? []).toHaveLength(0);
  });

  it('treats a projection larger than the shelf cap as unreadable before decoding', async () => {
    const state = stateWithShelf();
    const pad = 'x'.repeat(SOURCE_LIMITS.projectionBytes);
    const oversized = bytesOf({ version: 1, extractor: 'test', pages: [{ width: 612, height: 792, lines: ['A plain sentence.', pad] }] });
    expect(oversized.byteLength).toBeGreaterThan(SOURCE_LIMITS.projectionBytes);
    const scan = vi.fn(async (input: ScanWorkerInput) => computeScanWorker(input));
    const read = vi.fn(async (): Promise<Uint8Array | undefined> => oversized);
    const findings = makeFindings(state, workerOf(scan), read);
    const result = await findings.scanAsync({ approvedLargeScope: false, checks: ['citation.quote-mismatch', 'citation.pinpoint-missing'] });
    expect(result.ok).toBe(true);
    const open = (state.coherence?.findings ?? []).filter((finding) => finding.status === 'open');
    expect(open.filter((finding) => finding.checkId === 'citation.pinpoint-missing')).toHaveLength(2);
    expect(open.filter((finding) => finding.checkId === 'citation.quote-mismatch')).toHaveLength(0);
  });
});

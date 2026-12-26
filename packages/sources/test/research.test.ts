import { describe, expect, it } from 'vitest';
import {
  emptyResearchFile,
  gapStatusOf,
  isOpenGap,
  parseResearchFile,
  recordsCitingSource,
  recordsSupersededBy,
  withoutSourceCitations,
  type ResearchRecord,
} from '../src/research.js';
import { loadResearch, RESEARCH_FILE, sameResearchFileData, saveResearch, type ResearchArtifactFs } from '../src/research-io.js';

class MemoryFs implements ResearchArtifactFs {
  readonly files = new Map<string, string | Uint8Array>();

  async read(path: string): Promise<string> {
    const value = this.files.get(path);
    if (value === undefined) throw new Error(`missing ${path}`);
    return typeof value === 'string' ? value : new TextDecoder().decode(value);
  }

  async writeAtomic(path: string, contents: string): Promise<void> {
    this.files.set(path, contents);
  }

  async listFiles(): Promise<string[]> {
    return [];
  }

  async listDirs(): Promise<string[]> {
    return [];
  }

  async exists(path: string): Promise<boolean> {
    return this.files.has(path);
  }

  async ensureDir(): Promise<void> {}

  async remove(path: string): Promise<void> {
    this.files.delete(path);
  }

  async readBytes(path: string): Promise<Uint8Array> {
    const value = this.files.get(path);
    if (value === undefined) throw new Error(`missing ${path}`);
    return typeof value === 'string' ? new TextEncoder().encode(value) : value.slice();
  }

  async writeBytesAtomic(path: string, bytes: Uint8Array): Promise<void> {
    this.files.set(path, bytes.slice());
  }
}

const RECORD_ID = 'r_0123456789';
const GAP_ID = 'r_AAAAAAAAAA';
const STAMP = '2026-01-01T00:00:00.000Z';

function record(over: Partial<ResearchRecord> = {}): ResearchRecord {
  return {
    id: RECORD_ID,
    kind: 'answer',
    title: 'Dropout measure',
    body: 'The cohort dropout is measured on a different denominator.',
    citations: [{ id: 'c_1', sourceId: 's_0123456789', address: { page: 0 }, start: 0, end: 5, quote: 'first', status: 'verified', verifiedAt: STAMP }],
    origin: 'agent',
    sessionId: 'sess-1',
    turnId: 'turn-1',
    createdAt: STAMP,
    updatedAt: STAMP,
    ...over,
  };
}

function fileText(records: readonly unknown[], extra: Record<string, unknown> = {}): string {
  return `${JSON.stringify({ version: 1, records, ...extra }, null, 2)}\n`;
}

describe('research.json reading and writing (sources-and-evidence.md §2.2, §6.1)', () => {
  it('starts absent and writable when the project has no research file', async () => {
    const result = await loadResearch(new MemoryFs());
    expect(result).toMatchObject({ status: 'absent', writable: true, file: { version: 1, records: [] } });
  });

  it('keeps unknown fields and unreadable entries through a save, and rotates three snapshots', async () => {
    const fs = new MemoryFs();
    const future = { ...record(), futureField: { nested: true } };
    fs.files.set(RESEARCH_FILE, fileText([future, { broken: true }], { extraRoot: 'kept' }));
    const load = await loadResearch(fs, { now: new Date(STAMP) });
    expect(load.status).toBe('loaded');
    expect(load.notices.map((notice) => notice.code)).toEqual(['unreadable-record']);
    const changed = { ...load.file, records: [{ ...load.file.records[0]!, title: 'Edited title' }] };
    expect(sameResearchFileData(load.file, changed)).toBe(false);
    await saveResearch(fs, load, changed, { now: new Date(STAMP) });

    const saved = JSON.parse(fs.files.get(RESEARCH_FILE) as string) as { extraRoot: string; records: Record<string, unknown>[] };
    expect(saved.extraRoot).toBe('kept');
    expect(saved.records[0]).toMatchObject({ id: RECORD_ID, title: 'Edited title', futureField: { nested: true } });
    expect(saved.records[1]).toEqual({ broken: true });
    expect(fs.files.has(`${RESEARCH_FILE}.bak.1`)).toBe(true);

    // A second change rotates the previous generation to bak.2 and the one before to bak.3.
    const again = await loadResearch(fs);
    await saveResearch(fs, again, { ...again.file, records: [{ ...again.file.records[0]!, title: 'Third title' }] }, { now: new Date(STAMP) });
    expect(fs.files.has(`${RESEARCH_FILE}.bak.2`)).toBe(true);
    const second = JSON.parse(fs.files.get(`${RESEARCH_FILE}.bak.1`) as string) as { records: { title: string }[] };
    expect(second.records[0]?.title).toBe('Edited title');
  });

  it('treats valid JSON without records as a foreign file, and a newer version as read-only', async () => {
    const foreign = new MemoryFs();
    foreign.files.set(RESEARCH_FILE, '{"version":1,"sources":[]}');
    const readForeign = await loadResearch(foreign);
    expect(readForeign).toMatchObject({ status: 'read-only', writable: false, notices: [{ code: 'foreign-file' }] });
    await expect(saveResearch(foreign, readForeign, emptyResearchFile())).rejects.toMatchObject({ code: 'read-only' });

    const newer = new MemoryFs();
    newer.files.set(RESEARCH_FILE, '{"version":2,"records":[]}');
    const readNewer = await loadResearch(newer);
    expect(readNewer).toMatchObject({ status: 'read-only', writable: false, notices: [{ code: 'newer-format' }] });
    await expect(saveResearch(newer, readNewer, emptyResearchFile())).rejects.toMatchObject({ code: 'read-only' });
  });

  it('keeps a damaged file under its corrupt name and restores the newest readable snapshot', async () => {
    const fs = new MemoryFs();
    fs.files.set(RESEARCH_FILE, 'not json');
    fs.files.set(`${RESEARCH_FILE}.bak.1`, fileText([record()]));
    const load = await loadResearch(fs, { now: new Date(STAMP) });
    expect(load.status).toBe('recovered');
    expect(load.preservedAs).toBe(`${RESEARCH_FILE}.corrupt-2026-01-01T00-00-00-000Z`);
    expect(load.file.records[0]?.title).toBe('Dropout measure');
    expect(load.notices[0]?.code).toBe('restored-from-snapshot');
    expect(fs.files.has(load.preservedAs!)).toBe(true);
    expect(JSON.parse(fs.files.get(RESEARCH_FILE) as string)).toMatchObject({ version: 1, records: [{ id: RECORD_ID }] });
  });

  it('refuses a version-1 file whose records field is not a list, keeping the unreadable value', async () => {
    const parsed = parseResearchFile('{"version":1,"records":"oops"}');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.records).toEqual([]);
    expect(parsed.unreadableRecords[0]?.index).toBe(-1);
  });

  it('reads a gap open by default and derives both sides of the supersede link', () => {
    const gap = record({ id: GAP_ID, kind: 'gap', title: 'Which instrument?', status: undefined });
    const answer = record({ id: RECORD_ID, kind: 'answer' });
    const resolved = { ...gap, status: 'resolved' as const, supersededBy: answer.id };
    expect(gapStatusOf(gap)).toBe('open');
    expect(isOpenGap(gap)).toBe(true);
    expect(isOpenGap({ ...gap, status: 'dropped' })).toBe(false);
    expect(recordsSupersededBy([resolved, answer], answer.id).map((item) => item.id)).toEqual([GAP_ID]);
    expect(recordsSupersededBy([resolved, answer], GAP_ID)).toEqual([]);
    expect(recordsCitingSource([gap, answer], 's_0123456789').map((item) => item.id)).toEqual([GAP_ID, RECORD_ID]);
    expect(recordsCitingSource([gap, answer], 's_ZZZZZZZZZZ')).toEqual([]);
    const stripped = withoutSourceCitations([gap, answer], 's_0123456789');
    expect(stripped.every((item) => item.citations.length === 0)).toBe(true);
    expect(stripped[0]?.title).toBe('Which instrument?');
  });
});

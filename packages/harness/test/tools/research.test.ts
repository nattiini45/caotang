/** The research record's three rows (sources-and-evidence.md §6): research.read, research.save and research.gap. */

import { describe, expect, it } from 'vitest';
import type { ReadingProjection, ResearchRecord } from '@caotang/sources';
import { capOf } from '../../src/metadata.js';
import { fitsCap } from '../../src/tokens.js';
import { createResearchWritePorts } from '../../src/tools/research-write-port.js';
import { makeHarness, makeState, run, runAsync, valueOf, refusalOf } from '../fixtures.js';

const STAMP = '2026-01-01T00:00:00.000Z';
const SOURCE_ID = 's_0123456789';

const citation = {
  id: 'c_1',
  sourceId: SOURCE_ID,
  address: { page: 0 },
  start: 0,
  end: 5,
  quote: 'first',
  status: 'verified' as const,
};

function record(over: Partial<ResearchRecord> = {}): ResearchRecord {
  return {
    id: 'r_0123456789',
    kind: 'answer',
    title: 'Dropout measure',
    body: 'The cohort dropout is measured on a different denominator.',
    citations: [{ ...citation, verifiedAt: STAMP }],
    origin: 'agent',
    createdAt: STAMP,
    updatedAt: STAMP,
    ...over,
  };
}

const PAGE: ReadingProjection = { version: 1, extractor: 'test', pages: [{ width: 100, height: 100, lines: ['first line of the page.'] }] };

function stateWithResearch() {
  const state = makeState();
  state.sources = {
    version: 1,
    sources: [{
      id: SOURCE_ID,
      kind: 'pdf',
      title: 'A Study',
      origin: { importedAt: STAMP, via: 'file' },
      sha256: 'a'.repeat(64),
      text: { extractor: 'test', sha256: 'b'.repeat(64), extractedAt: STAMP, pages: 1 },
      addedAt: STAMP,
      updatedAt: STAMP,
    }],
    annotations: [],
  };
  state.research = {
    version: 1,
    records: [
      record(),
      record({ id: 'r_AAAAAAAAAA', kind: 'gap', title: 'Which instrument?', body: 'Which of the two survey instruments?', citations: [], status: 'open' }),
    ],
  };
  return state;
}

function writeHarness() {
  const host = { readProjection: async (sourceId: string) => (sourceId === SOURCE_ID ? PAGE : undefined) };
  return makeHarness({ asyncPorts: createResearchWritePorts(host) }, stateWithResearch());
}

function readHarness(records: ResearchRecord[]) {
  const state = stateWithResearch();
  state.research = { version: 1, records };
  const host = { readProjection: async (sourceId: string) => (sourceId === SOURCE_ID ? PAGE : undefined) };
  return makeHarness({ asyncPorts: createResearchWritePorts(host) }, state);
}

/** A valid answer whose derived fields (1,999 superseding gaps, an escaped title, session ids) plus its excerpt fill the read cap. */
function bulkAnswerRecords(): { answer: ResearchRecord; gaps: ResearchRecord[] } {
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const idOf = (n: number): string => {
    let rest = n;
    let out = '';
    for (let i = 0; i < 10; i += 1) {
      out = alphabet[rest % 32]! + out;
      rest = Math.floor(rest / 32);
    }
    return `r_${out}`;
  };
  const answer = record({
    id: 'r_0000000000',
    title: '\u0000'.repeat(200),
    body: '\u0000'.repeat(5_000),
    sessionId: '\u0000'.repeat(200),
    turnId: '\u0000'.repeat(200),
  });
  const gaps = Array.from({ length: 1999 }, (_, index) => record({
    id: idOf(index + 1),
    kind: 'gap',
    title: 'A gap',
    status: 'resolved',
    body: 'x',
    citations: [],
    supersededBy: 'r_0000000000',
  }));
  return { answer, gaps };
}

describe('the research record rows', () => {
  it('research.read lists records newest first, filters by kind, and reads one record whole by id', () => {
    const harness = writeHarness();
    const listed = valueOf(run(harness, 'research.read', {})).data as { records: { id: string; kind: string; status?: string; citations: number }[]; total: number };
    expect(listed.total).toBe(2);
    expect(listed.records.map((item) => item.kind)).toEqual(['gap', 'answer']);
    expect(listed.records[0]?.status).toBe('open');
    const gaps = valueOf(run(harness, 'research.read', { kind: 'gap' })).data as { records: { kind: string }[]; total: number };
    expect(gaps.total).toBe(1);
    expect(gaps.records[0]?.kind).toBe('gap');
    const whole = valueOf(run(harness, 'research.read', { id: 'r_0123456789' })).data as { records: { body?: string; citations: number }[] };
    expect(whole.records[0]?.body).toContain('different denominator');
    expect(whole.records[0]?.citations).toBe(1);
  });

  it('research.read refuses an id the record does not hold', () => {
    const harness = writeHarness();
    expect(refusalOf(run(harness, 'research.read', { id: 'r_ZZZZZZZZZZ' })).code).toBe('not-found');
  });

  it('research.save is write-confirm, goes through the bus and stamps the record as agent-written', async () => {
    const harness = writeHarness();
    const unconfirmed = await runAsync(harness, 'research.save', { kind: 'finding', title: 'A finding', body: 'Provisional claim.' });
    expect(unconfirmed.ok).toBe(false);
    const outcome = await runAsync(harness, 'research.save', {
      kind: 'finding',
      title: 'A finding',
      body: 'Provisional claim.',
      citations: [citation],
      turnId: 'turn-1',
    }, { permission: { confirmed: true } });
    const data = valueOf(outcome).data as { recordId: string; created: boolean; kind: string; citations: number };
    expect(data).toMatchObject({ created: true, kind: 'finding', citations: 1 });
    const saved = harness.state.research?.records.find((item) => item.id === data.recordId);
    expect(saved).toMatchObject({ origin: 'agent', turnId: 'turn-1', title: 'A finding' });
    expect(saved?.citations[0]?.quote).toBe('first');
  });

  it('research.save refuses a citation that is not one', async () => {
    const harness = writeHarness();
    const refused = await runAsync(harness, 'research.save', {
      kind: 'finding',
      title: 'A finding',
      body: 'Provisional claim.',
      citations: [{ ...citation, id: 'not-a-citation' }],
    }, { permission: { confirmed: true } });
    expect(refusalOf(refused).message).toContain('not a citation');
  });

  it('research.gap opens, resolves and supersedes a gap through the bus', async () => {
    const harness = writeHarness();
    const opened = valueOf(await runAsync(harness, 'research.gap', { title: 'Does the cohort hold?', body: 'Needs support.' }, { permission: { confirmed: true } })).data as { recordId: string; status: string; created: boolean };
    expect(opened).toMatchObject({ status: 'open', created: true });
    const changed = valueOf(await runAsync(harness, 'research.gap', { id: opened.recordId, status: 'resolved', supersededBy: 'r_0123456789' }, { permission: { confirmed: true } })).data as { status: string };
    expect(changed.status).toBe('resolved');
    const gap = harness.state.research?.records.find((item) => item.id === opened.recordId);
    expect(gap).toMatchObject({ status: 'resolved', supersededBy: 'r_0123456789', origin: 'agent' });
    const listed = valueOf(run(harness, 'research.read', { id: 'r_0123456789' })).data as { records: { supersedes?: string[] }[] };
    expect(listed.records[0]?.supersedes).toEqual([opened.recordId]);
  });

  it('research.save keeps the existing citations when an update leaves them out', async () => {
    const harness = writeHarness();
    const outcome = await runAsync(harness, 'research.save', { id: 'r_0123456789', kind: 'answer', title: 'Edited title', body: 'Edited body.' }, { permission: { confirmed: true } });
    const data = valueOf(outcome).data as { citations: number; created: boolean };
    expect(data).toMatchObject({ created: false, citations: 1 });
    const saved = harness.state.research?.records.find((item) => item.id === 'r_0123456789');
    expect(saved?.citations).toHaveLength(1);
  });

  it('research.save refuses a citation that is not the stored passage, and derives verified metadata', async () => {
    const harness = writeHarness();
    const fabricated = await runAsync(harness, 'research.save', {
      kind: 'finding',
      title: 'Invented',
      body: 'Claim.',
      citations: [{ ...citation, quote: 'fabricated', end: 10, status: 'verified' }],
    }, { permission: { confirmed: true } });
    expect(refusalOf(fabricated).message).toContain('not the passage');
    expect(harness.state.research?.records.some((item) => item.title === 'Invented')).toBe(false);
    const checked = await runAsync(harness, 'research.save', {
      kind: 'finding',
      title: 'Checked',
      body: 'Claim.',
      citations: [{ ...citation, status: 'missing' }],
    }, { permission: { confirmed: true } });
    const data = valueOf(checked).data as { recordId: string; citations: number };
    expect(data.citations).toBe(1);
    const saved = harness.state.research?.records.find((item) => item.id === data.recordId);
    expect(saved?.citations[0]).toMatchObject({ quote: 'first', status: 'verified' });
    expect(saved?.citations[0]).toHaveProperty('verifiedAt');
  });

  it('research.gap refuses a citation that is not the stored passage', async () => {
    const harness = writeHarness();
    const refused = await runAsync(harness, 'research.gap', {
      title: 'Which instrument?',
      body: 'Still open.',
      citations: [{ ...citation, quote: 'fabricated', end: 10 }],
    }, { permission: { confirmed: true } });
    expect(refusalOf(refused).message).toContain('not the passage');
  });

  it('research.gap refuses a supersede target that does not exist', async () => {
    const harness = writeHarness();
    const refused = await runAsync(harness, 'research.gap', { id: 'r_AAAAAAAAAA', supersededBy: 'r_ZZZZZZZZZZ' }, { permission: { confirmed: true } });
    expect(refusalOf(refused).message).toContain('another record');
  });

  it('research.read keeps a cut list, its truncation note and its row count within the response cap', () => {
    const cap = capOf('research.read');
    const state = stateWithResearch();
    const harness = makeHarness({ asyncPorts: createResearchWritePorts({ readProjection: async (sourceId: string) => (sourceId === SOURCE_ID ? PAGE : undefined) }) }, state);
    for (let titleLength = 100; titleLength <= 200; titleLength += 1) {
      state.research = {
        version: 1,
        records: Array.from({ length: 120 }, (_, index) => record({ id: `r_${String(index).padStart(10, '0')}`, title: 'T'.repeat(titleLength), body: 'B'.repeat(180) })),
      };
      const outcome = run(harness, 'research.read', {});
      expect(outcome.ok).toBe(true);
      const data = valueOf(outcome).data as { records: { id: string }[]; total: number; note?: string; nextCursor?: string };
      expect(data.records.length).toBeLessThan(120);
      expect(data.nextCursor).toBe(data.records[data.records.length - 1]?.id);
      expect(data.note).toBe(`The list is longer than the ${cap}-token cap, so it stops at ${data.records.length} records. Continue with cursor “${String(data.nextCursor)}”.`);
      expect(fitsCap(data, cap)).toBe(true);
    }
  });

  it('research.read reads a record body longer than the response cap in ranges that continue at nextOffset', () => {
    const body = '\n'.repeat(20_000);
    const harness = readHarness([record({ body })]);
    let offset: number | undefined;
    let assembled = '';
    let reads = 0;
    for (; reads < 20; reads += 1) {
      const outcome = run(harness, 'research.read', offset === undefined ? { id: 'r_0123456789' } : { id: 'r_0123456789', offset });
      expect(outcome.ok).toBe(true);
      const data = valueOf(outcome).data as { records: { body?: string }[]; total: number; nextOffset?: number };
      expect(fitsCap(data, capOf('research.read'))).toBe(true);
      assembled += data.records[0]?.body ?? '';
      if (data.nextOffset === undefined) break;
      expect(data.nextOffset).toBeGreaterThan(offset ?? 0);
      offset = data.nextOffset;
    }
    expect(reads).toBeLessThan(20);
    expect(assembled).toBe(body);
  });

  it('research.read refuses an offset past the end of the body', () => {
    const harness = readHarness([record({ body: 'short' })]);
    expect(refusalOf(run(harness, 'research.read', { id: 'r_0123456789', offset: 6 })).code).toBe('invalid-params');
  });

  it('research.read lists every record across cursor pages, newest first, within the cap', () => {
    const cap = capOf('research.read');
    const records = Array.from({ length: 120 }, (_, index) => record({ id: `r_${String(index).padStart(10, '0')}`, title: 'T'.repeat(180), body: 'B'.repeat(180) }));
    const harness = readHarness(records);
    const expected = [...records].reverse().map((item) => item.id);
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    for (; pages < 10; pages += 1) {
      const outcome = run(harness, 'research.read', cursor === undefined ? {} : { cursor });
      expect(outcome.ok).toBe(true);
      const data = valueOf(outcome).data as { records: { id: string }[]; total: number; note?: string; nextCursor?: string };
      expect(fitsCap(data, cap)).toBe(true);
      expect(data.records.length).toBeGreaterThan(0);
      seen.push(...data.records.map((item) => item.id));
      if (data.nextCursor === undefined) break;
      expect(data.nextCursor).toBe(data.records[data.records.length - 1]?.id);
      expect(data.note).toBeDefined();
      cursor = data.nextCursor;
    }
    expect(pages).toBeLessThan(10);
    expect(seen).toEqual(expected);
  });

  it('research.read refuses a cursor that is not a record of the project', () => {
    const harness = readHarness([record()]);
    expect(refusalOf(run(harness, 'research.read', { cursor: 'r_ZZZZZZZZZZ' })).code).toBe('invalid-params');
  });

  it('research.read reads a body back by id when the record’s own derived fields would fill the cap', () => {
    const { answer, gaps } = bulkAnswerRecords();
    const harness = readHarness([answer, ...gaps]);
    let offset: number | undefined;
    let assembled = '';
    let reads = 0;
    for (; reads < 20; reads += 1) {
      const outcome = run(harness, 'research.read', offset === undefined ? { id: 'r_0000000000' } : { id: 'r_0000000000', offset });
      expect(outcome.ok).toBe(true);
      const data = valueOf(outcome).data as { records: { body?: string }[]; total: number; nextOffset?: number };
      expect(fitsCap(data, capOf('research.read'))).toBe(true);
      assembled += data.records[0]?.body ?? '';
      if (data.nextOffset === undefined) break;
      expect(data.nextOffset).toBeGreaterThan(offset ?? 0);
      offset = data.nextOffset;
    }
    expect(reads).toBeLessThan(20);
    expect(assembled).toBe(answer.body);
  });

  it('research.read still lists a record whose supersedes list fills the cap, so its id stays discoverable', () => {
    const cap = capOf('research.read');
    const { answer, gaps } = bulkAnswerRecords();
    const harness = readHarness([answer, ...gaps]);
    const outcome = run(harness, 'research.read', { kind: 'answer' });
    expect(outcome.ok).toBe(true);
    const data = valueOf(outcome).data as { records: { id: string; supersedes?: string[] }[]; total: number; note?: string; nextCursor?: string };
    expect(fitsCap(data, cap)).toBe(true);
    expect(data.records.map((item) => item.id)).toEqual([answer.id]);
    expect(data.note).toContain('left out');
    expect(data.nextCursor).toBeUndefined();
  });

  it('research.gap clears a gap’s supersededBy link when null is passed', async () => {
    const harness = writeHarness();
    const linked = await runAsync(harness, 'research.gap', { id: 'r_AAAAAAAAAA', status: 'resolved', supersededBy: 'r_0123456789' }, { permission: { confirmed: true } });
    expect(valueOf(linked).data).toMatchObject({ recordId: 'r_AAAAAAAAAA', status: 'resolved' });
    expect(harness.state.research?.records.find((item) => item.id === 'r_AAAAAAAAAA')?.supersededBy).toBe('r_0123456789');
    const cleared = await runAsync(harness, 'research.gap', { id: 'r_AAAAAAAAAA', supersededBy: null }, { permission: { confirmed: true } });
    expect(valueOf(cleared).data).toMatchObject({ recordId: 'r_AAAAAAAAAA', created: false });
    expect(harness.state.research?.records.find((item) => item.id === 'r_AAAAAAAAAA')).not.toHaveProperty('supersededBy');
    const read = valueOf(run(harness, 'research.read', { id: 'r_AAAAAAAAAA' })).data as { records: { supersededBy?: string }[] };
    expect(read.records[0]?.supersededBy).toBeUndefined();
  });
});

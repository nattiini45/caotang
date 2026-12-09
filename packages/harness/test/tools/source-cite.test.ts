import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@caotang/store';
import type { ReadingProjection } from '@caotang/sources';
import type { ContextOverrides } from '@caotang/context';

import { createObservationTable, covers, observationsFromMessages } from '../../src/tools/source-observations.js';
import { createSourceReadPorts } from '../../src/tools/source-reads-port.js';
import { createCitationStore, createSourceCitePort } from '../../src/tools/source-cite-port.js';

function stateWithSource(): ProjectState {
  return {
    manifest: { tree: [] },
    sources: {
      sources: [
        {
          id: 's_AAAAAAAAAA',
          kind: 'pdf',
          title: 'A Study',
          file: 'sources/s_AAAAAAAAAA.pdf',
          sha256: 'a'.repeat(64),
          bytes: 1000,
          origin: { importedAt: '2026-01-01T00:00:00.000Z', via: 'file' },
          addedAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      annotations: [],
    },
  } as unknown as ProjectState;
}

function projection(pages: readonly (readonly string[])[]): ReadingProjection {
  return {
    version: 1,
    extractor: 'test',
    pages: pages.map((lines) => ({ width: 100, height: 100, lines })),
  };
}

// Page 1 carries the repeated sentence twice, page 2 is plain, page 3 carries a line-break hyphen.
const PROJECTION = projection([
  ['The tide turned. The tide turned at the harbour.', 'Mara counted the boats.'],
  ['A second page, quieter.', 'Nothing moved.'],
  ['Die Entschei-', 'dung fiel im Herbst.'],
]);

function hostOf(map: Readonly<Record<string, ReadingProjection | undefined>>) {
  return { readProjection: async (sourceId: string) => map[sourceId] };
}

function pinned(ids: readonly string[]): ContextOverrides {
  return { include: ids.map((id) => ({ kind: 'source' as const, id })) };
}

function rig() {
  const observations = createObservationTable();
  const citations = createCitationStore();
  const cite = createSourceCitePort(hostOf({ s_AAAAAAAAAA: PROJECTION }), observations, citations);
  const context = { state: stateWithSource(), contextOverrides: pinned(['s_AAAAAAAAAA']), turnId: 'turn-1' } as never;
  return { observations, citations, cite, context };
}

const PAGE1 = 'The tide turned. The tide turned at the harbour. Mara counted the boats.';

describe('source.cite (sources-and-evidence.md §5.1)', () => {
  it('refuses a passage the turn never read, naming the corrective read', async () => {
    const { cite, context } = rig();
    const result = await cite({ sourceId: 's_AAAAAAAAAA', page: 1, start: 0, end: 10, quote: 'The tide' }, context);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain('was not read');
    expect(result.error.correctiveHint).toContain('source.read');
  });

  it('refuses a source the turn has not pinned', async () => {
    const { cite, observations } = rig();
    const context = { state: stateWithSource(), contextOverrides: pinned([]), turnId: 'turn-1' } as never;
    observations.record('turn-1', [{ sourceId: 's_AAAAAAAAAA', page: 1, from: 0, to: PAGE1.length }]);
    const result = await cite({ sourceId: 's_AAAAAAAAAA', page: 1, start: 0, end: 10, quote: 'The tide' }, context);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain('not pinned');
  });

  it('verifies a quote of a read passage and answers the stored text with its true offsets', async () => {
    const { cite, observations, context } = rig();
    observations.record('turn-1', [{ sourceId: 's_AAAAAAAAAA', page: 1, from: 0, to: PAGE1.length }]);
    // The span names the whole page; the quote sits inside it once (the second sentence onward).
    const quote = 'at the harbour. Mara';
    const result = await cite({ sourceId: 's_AAAAAAAAAA', page: 1, start: 0, end: PAGE1.length, quote }, context);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const data = result.value.data as { citation: { id: string; start: number; end: number; quote: string; status: string } };
    const at = PAGE1.indexOf(quote);
    expect(data.citation.start).toBe(at);
    expect(data.citation.end).toBe(at + quote.length);
    expect(data.citation.quote).toBe(quote);
    expect(data.citation.status).toBe('verified');
    expect(data.citation.id).toMatch(/^c_/);
  });

  it('answers every candidate when the quote occurs several times, and writes nothing', async () => {
    const { cite, observations, citations, context } = rig();
    observations.record('turn-1', [{ sourceId: 's_AAAAAAAAAA', page: 1, from: 0, to: PAGE1.length }]);
    const result = await cite({ sourceId: 's_AAAAAAAAAA', page: 1, start: 0, end: PAGE1.length, quote: 'The tide turned' }, context);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const data = result.value.data as { citation?: unknown; candidates: { start: number; end: number }[] };
    expect(data.citation).toBeUndefined();
    expect(data.candidates).toHaveLength(2);
    expect(data.candidates[0]?.start).toBe(0);
    expect(data.candidates[1]?.start).toBe(17);
    expect(citations.of('turn-1')).toHaveLength(0);
  });

  it('cites one occurrence when the span names it, and re-citing returns the same record', async () => {
    const { cite, observations, citations, context } = rig();
    observations.record('turn-1', [{ sourceId: 's_AAAAAAAAAA', page: 1, from: 0, to: PAGE1.length }]);
    // The span [17, 40) covers only the second occurrence of the repeated sentence.
    const first = await cite({ sourceId: 's_AAAAAAAAAA', page: 1, start: 17, end: 40, quote: 'The tide turned' }, context);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const one = (first.value.data as { citation: { id: string; start: number } }).citation;
    expect(one.start).toBe(17);
    const again = await cite({ sourceId: 's_AAAAAAAAAA', page: 1, start: 17, end: 40, quote: 'The tide turned' }, context);
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect((again.value.data as { citation: { id: string } }).citation.id).toBe(one.id);
    expect(citations.of('turn-1')).toHaveLength(1);
  });

  it('refuses a quote the passage does not carry, naming the re-read', async () => {
    const { cite, observations, context } = rig();
    observations.record('turn-1', [{ sourceId: 's_AAAAAAAAAA', page: 1, from: 0, to: PAGE1.length }]);
    const result = await cite({ sourceId: 's_AAAAAAAAAA', page: 1, start: 0, end: PAGE1.length, quote: 'Not in the page at all' }, context);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.correctiveHint).toContain('quote the lines exactly');
  });

  it('verifies a quote with a line-break hyphen in the stored text', async () => {
    const { cite, observations, context } = rig();
    const page3 = 'Die Entschei- dung fiel im Herbst.';
    observations.record('turn-1', [{ sourceId: 's_AAAAAAAAAA', page: 3, from: 0, to: page3.length }]);
    const result = await cite({ sourceId: 's_AAAAAAAAAA', page: 3, start: 0, end: page3.length, quote: 'Entscheidung fiel' }, context);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const data = result.value.data as { citation?: { quote: string; start: number; end: number }; candidates?: unknown };
    // The stored text replaces the model's reading: the citation carries what the page carries, break and all.
    expect(data.citation?.quote).toBe('Entschei- dung fiel');
    expect(data.citation?.start).toBe(4);
  });

  it('refuses a dehyphenated quote whose only match is outside the supplied span', async () => {
    const { cite, observations, context } = rig();
    const page3 = 'Die Entschei- dung fiel im Herbst.';
    observations.record('turn-1', [{ sourceId: 's_AAAAAAAAAA', page: 3, from: 0, to: page3.length }]);
    // The quote's only dehyphenated match sits at index 4, outside the supplied span of the sentence's tail:
    // the span constraint binds the fallback exactly as it binds the exact ladder step.
    const result = await cite({ sourceId: 's_AAAAAAAAAA', page: 3, start: 22, end: page3.length, quote: 'Entscheidung fiel' }, context);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain('not part of the passage');
  });

  it('refuses a span outside what the read observed even when the page was read elsewhere', async () => {
    const { cite, observations, context } = rig();
    // Only the first ten characters of page 1 were observed.
    observations.record('turn-1', [{ sourceId: 's_AAAAAAAAAA', page: 1, from: 0, to: 10 }]);
    const result = await cite({ sourceId: 's_AAAAAAAAAA', page: 1, start: 17, end: 40, quote: 'The tide turned' }, context);
    expect(result.ok).toBe(false);
  });
});

describe('the observation table (§5.1)', () => {
  it('covers only spans an observation holds, and forgets the turn', () => {
    const table = createObservationTable();
    table.record('t', [{ sourceId: 's', page: 1, from: 0, to: 100 }, { sourceId: 's', block: 'b_2', from: 0, to: 40 }]);
    expect(covers(table.of('t'), 's', { block: 'b_2' }, 10, 40)).toBe(true);
    expect(covers(table.of('t'), 's', { block: 'b_2' }, 10, 41)).toBe(false);
    expect(covers(table.of('t'), 's', { block: 'b_3' }, 10, 40)).toBe(false);
    expect(covers(table.of('t'), 's', { page: 1 }, 10, 50)).toBe(true);
    expect(covers(table.of('t'), 's', { page: 1 }, 10, 101)).toBe(false);
    expect(covers(table.of('t'), 's', { page: 2 }, 10, 50)).toBe(false);
    table.forget('t');
    expect(table.of('t')).toHaveLength(0);
  });

  it('records no duplicates when the same span is read twice', () => {
    const table = createObservationTable();
    table.record('t', [{ sourceId: 's', page: 1, from: 0, to: 100 }]);
    table.record('t', [{ sourceId: 's', page: 1, from: 0, to: 100 }]);
    expect(table.of('t')).toHaveLength(1);
    table.record('t', [{ sourceId: 's', block: 'b_2', from: 0, to: 40 }]);
    table.record('t', [{ sourceId: 's', block: 'b_2', from: 0, to: 40 }]);
    expect(table.of('t')).toHaveLength(2);
  });

  it('source.read fills the table with the spans it returns', async () => {
    const table = createObservationTable();
    const ports = createSourceReadPorts(hostOf({ s_AAAAAAAAAA: PROJECTION }), table);
    const context = { state: stateWithSource(), contextOverrides: pinned(['s_AAAAAAAAAA']), turnId: 'turn-9' } as never;
    const result = await ports['source.read']({ sourceId: 's_AAAAAAAAAA', from: 1, to: 2 }, context);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const data = result.value.data as { spans: { page: number; from: number; to: number }[] };
    expect(data.spans).toHaveLength(2);
    expect(data.spans[0]).toEqual({ page: 1, from: 0, to: PAGE1.length });
    expect(table.of('turn-9')).toHaveLength(2);
    expect(covers(table.of('turn-9'), 's_AAAAAAAAAA', { page: 2 }, 0, 10)).toBe(true);
  });
});

describe('observationsFromMessages — the resume rebuild (§5.1)', () => {
  it('derives the read rows from the tool results the conversation carries', () => {
    const data = { sourceId: 's_AAAAAAAAAA', text: 'x', from: 1, to: 1, spans: [{ page: 1, from: 0, to: 40 }] };
    const messages = [
      { role: 'tool' as const, content: JSON.stringify({ ok: true, data }), toolCallId: 'call-1' },
    ];
    const rows = observationsFromMessages(messages);
    expect(rows).toEqual([{ sourceId: 's_AAAAAAAAAA', page: 1, from: 0, to: 40 }]);
  });

  it('derives search hit spans and skips errors, foreign shapes and unparseable text', () => {
    const hits = { hits: [{ sourceId: 's_BBBBBBBBBB', page: 3, from: 5, to: 25, snippet: '…' }] };
    const messages = [
      { role: 'tool' as const, content: JSON.stringify({ ok: true, data: hits }), toolCallId: 'call-2' },
      { role: 'tool' as const, content: JSON.stringify({ ok: false, error: 'x' }), toolCallId: 'call-3', isError: true },
      { role: 'tool' as const, content: JSON.stringify({ ok: true, data: { scenes: [] } }), toolCallId: 'call-4' },
      { role: 'tool' as const, content: 'not json at all', toolCallId: 'call-5' },
      { role: 'user' as const, content: JSON.stringify({ ok: true, data: hits }) },
    ];
    const rows = observationsFromMessages(messages);
    expect(rows).toEqual([{ sourceId: 's_BBBBBBBBBB', page: 3, from: 5, to: 25 }]);
  });

  it('reads the result line when hook notes follow it', () => {
    const data = { sourceId: 's_AAAAAAAAAA', spans: [{ page: 2, from: 3, to: 9 }] };
    const json = JSON.stringify({ ok: true, data });
    const messages = [{ role: 'tool' as const, content: `${json}\nHook “x” reported:\n<untrusted>note</untrusted>`, toolCallId: 'c' }];
    expect(observationsFromMessages(messages)).toEqual([{ sourceId: 's_AAAAAAAAAA', page: 2, from: 3, to: 9 }]);
  });
});

describe('the turn lifecycle wiring (§5.1)', () => {
  it('restoreObservations re-arms a resumed turn, and endTurn drops the table', async () => {
    const { makeHarness } = await import('../fixtures.js');
    const { createObservationTable } = await import('../../src/tools/source-observations.js');
    const { createCitationStore, createSourceCitePort } = await import('../../src/tools/source-cite-port.js');
    const observations = createObservationTable();
    const citations = createCitationStore();
    const cite = createSourceCitePort(hostOf({ s_AAAAAAAAAA: PROJECTION }), observations, citations);
    const harness = makeHarness({
      asyncPorts: { 'source.cite': cite },
      sourceObservations: observations,
      sourceCitations: citations,
    } as never);
    const turnId = 'resumed-turn';
    // What a resume rebuilds: the conversation's read results become the rows the live turn recorded.
    const readResult = { ok: true, data: { sourceId: 's_AAAAAAAAAA', text: 'x', from: 1, to: 1, spans: [{ page: 1, from: 0, to: PAGE1.length }] } };
    harness.restoreObservations(turnId, observationsFromMessages([{ role: 'tool' as const, content: JSON.stringify(readResult), toolCallId: 'c1' }]));
    expect(covers(observations.of(turnId), 's_AAAAAAAAAA', { page: 1 }, 17, 40)).toBe(true);
    harness.endTurn(turnId);
    expect(observations.of(turnId)).toHaveLength(0);
  });
});

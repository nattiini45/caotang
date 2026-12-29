/** `research.save`, `research.gap` and a cited source's delete end to end through the command pipeline (§6.1, §5.4). */

import { describe, expect, it } from 'vitest';
import { isIdWithPrefix } from '@caotang/ids';
import {
  createActivityLog,
  createIdempotencyCache,
  createUndoStore,
  createViewState,
  execute,
  executeAsync,
  type BusContext,
  type Command,
  type CommandRegistry,
  type ExecutionOutcome,
} from '@caotang/bus';
import { recordsSupersededBy, type ResearchRecord } from '@caotang/sources';
import { createEmptyManifest, createProjectCommandRegistry, createProjectState, type ProjectState } from '../src/index.js';

const OPENED = new Date('2026-10-02T15:00:00.000Z');
const TICK = 1_760_000_000_000;
const clock = { now: () => TICK };
const STAMP = new Date(TICK).toISOString();
const SOURCE_ID = 's_7K2QX9M4A1';
const GAP_ID = 'r_AAAAAAAAAA';
const ANSWER_ID = 'r_BBBBBBBBBB';

const citation = {
  id: 'c_1',
  sourceId: SOURCE_ID,
  address: { page: 0 },
  start: 0,
  end: 5,
  quote: 'first',
  status: 'verified' as const,
};

function makeState(): ProjectState {
  const state = createProjectState(createEmptyManifest('The Lighthouse Keeper', OPENED));
  state.sources = {
    version: 1,
    sources: [{
      id: SOURCE_ID,
      kind: 'pdf',
      title: 'Crossing notes',
      origin: { importedAt: OPENED.toISOString(), via: 'file' },
      file: `sources/${SOURCE_ID}.pdf`,
      sha256: 'a'.repeat(64),
      text: { extractor: 'pdfjs', sha256: 'b'.repeat(64), extractedAt: OPENED.toISOString(), pages: 1 },
      addedAt: OPENED.toISOString(),
      updatedAt: OPENED.toISOString(),
    }],
    annotations: [],
  };
  return state;
}

function harness(permission?: BusContext<ProjectState>['permission']) {
  const state = makeState();
  const registry: CommandRegistry = createProjectCommandRegistry({ clock });
  const notified: ExecutionOutcome[] = [];
  const undo = createUndoStore({ dispatch: (command) => execute(command, bus, registry) });
  const bus: BusContext<ProjectState> = {
    state,
    view: createViewState(),
    read: () => state,
    ...(permission === undefined ? {} : { permission }),
    undo,
    log: createActivityLog(),
    idempotency: createIdempotencyCache(),
    notify: (outcome) => notified.push(outcome),
  };
  return {
    state,
    bus,
    registry,
    undo,
    async run(command: Command) {
      const result = await executeAsync(command, bus, registry);
      if (!result.ok) throw new Error(`${command.name} was refused: ${result.error.message}`);
      return result.value;
    },
  };
}

function command(name: Command['name'], params: Record<string, unknown>, issuedBy: 'user' | 'agent' = 'user'): Command {
  return { id: `cmd_${Math.random().toString(36).slice(2, 12)}`, name, params, issuedBy, createdAt: TICK };
}

function gapRecord(over: Partial<ResearchRecord> = {}): ResearchRecord {
  return {
    id: GAP_ID,
    kind: 'gap',
    title: 'Which survey instrument?',
    body: 'Which of the two survey instruments was used for the 2021 wave?',
    citations: [],
    origin: 'writer',
    status: 'open',
    createdAt: STAMP,
    updatedAt: STAMP,
    ...over,
  };
}

describe('research.save', () => {
  it('saves an answer with its citations, stamps its origin and undo removes it', async () => {
    const h = harness();
    const outcome = await h.run(command('research.save', {
      kind: 'answer',
      title: 'Dropout measure',
      body: 'The dropout rate is measured differently c_1.',
      citations: [citation],
      origin: 'agent',
      sessionId: 'sess-1',
      turnId: 'turn-1',
    }));
    const result = outcome.result as { recordId: string; created: boolean; citations: number };
    expect(isIdWithPrefix('r', result.recordId)).toBe(true);
    expect(result).toMatchObject({ created: true, citations: 1 });
    const saved = h.state.research?.records[0];
    expect(saved).toMatchObject({ id: result.recordId, kind: 'answer', title: 'Dropout measure', origin: 'agent', sessionId: 'sess-1', turnId: 'turn-1', createdAt: STAMP, updatedAt: STAMP });
    expect(saved?.citations[0]).toMatchObject({ id: 'c_1', sourceId: SOURCE_ID, address: { page: 0 }, quote: 'first', status: 'verified', verifiedAt: STAMP });
    const undone = h.undo.undo(outcome.undoGroupId!);
    expect(undone.ok).toBe(true);
    expect(h.state.research).toEqual({ version: 1, records: [] });
  });

  it('stamps an agent-issued save as agent origin and makes origin the issuer when it is left out', async () => {
    const h = harness({ confirmed: true });
    await h.run(command('research.save', { kind: 'finding', title: 'A finding', body: 'Provisional claim.' }, 'agent'));
    expect(h.state.research?.records[0]).toMatchObject({ kind: 'finding', origin: 'agent' });
    await h.run(command('research.save', { kind: 'finding', title: 'Writer finding', body: 'Mine.' }));
    expect(h.state.research?.records[1]?.origin).toBe('writer');
  });

  it('updates the title, body and citations of an existing record, and refuses a kind change or a gap', async () => {
    const h = harness();
    h.state.research = { version: 1, records: [{ ...gapRecord(), ...{ kind: 'finding' as const, status: undefined } }] };
    const id = h.state.research.records[0]!.id;
    await h.run(command('research.save', { id, kind: 'finding', title: 'Edited', body: 'Edited body.', citations: [citation] }));
    expect(h.state.research.records[0]).toMatchObject({ id, title: 'Edited', body: 'Edited body.', createdAt: STAMP, updatedAt: STAMP });
    expect(h.state.research.records[0]?.citations).toHaveLength(1);
    await expect(h.run(command('research.save', { id, kind: 'answer', title: 'Other kind', body: 'x' }))).rejects.toThrow(/kind cannot change/);
    h.state.research = { version: 1, records: [gapRecord()] };
    await expect(h.run(command('research.save', { id: GAP_ID, kind: 'finding', title: 'Not a gap', body: 'x' }))).rejects.toThrow(/research\.gap/);
  });

  it('keeps an existing record’s citations when an update leaves them out, and defaults a new record to none', async () => {
    const h = harness();
    h.state.research = { version: 1, records: [gapRecord({ id: ANSWER_ID, kind: 'answer', status: undefined, title: 'Answer', citations: [{ ...citation, status: 'verified', verifiedAt: STAMP }] })] };
    const updated = await h.run(command('research.save', { id: ANSWER_ID, kind: 'answer', title: 'Edited answer', body: 'Edited body.' }));
    expect((updated.result as { citations: number }).citations).toBe(1);
    expect(h.state.research!.records[0]?.citations).toHaveLength(1);
    const created = await h.run(command('research.save', { kind: 'finding', title: 'No citations', body: 'x' }));
    expect((created.result as { citations: number }).citations).toBe(0);
    expect(h.state.research!.records[1]?.citations).toEqual([]);
  });

  it('refuses a citation with no quote and a record past the 2,000-record cap', async () => {
    const h = harness();
    await expect(h.run(command('research.save', { kind: 'answer', title: 'Empty citation', body: 'x', citations: [{ ...citation, quote: '' }] }))).rejects.toThrow(/not a citation/);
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
    h.state.research = { version: 1, records: Array.from({ length: 2000 }, (_, index) => gapRecord({ id: idOf(index) })) };
    await expect(h.run(command('research.gap', { title: 'One too many', body: 'x' }))).rejects.toThrow(/2000 records/);
  });

  it('refuses two citations that share an id, naming the second', async () => {
    const h = harness();
    const citations = [
      { ...citation, id: 'c_1', start: 0, end: 5, quote: 'first' },
      { ...citation, id: 'c_1', start: 6, end: 10, quote: 'cond' },
    ];
    await expect(h.run(command('research.save', { kind: 'answer', title: 'Duplicate evidence', body: 'x c_1.', citations }))).rejects.toThrow(/citations\[1\]\.id "c_1"/);
    expect(h.state.research?.records ?? []).toHaveLength(0);
  });

  it('accepts only numeric c_N citation ids, the form the answer markers use', async () => {
    const h = harness();
    await expect(h.run(command('research.save', { kind: 'answer', title: 'Nonnumeric id', body: 'x', citations: [{ ...citation, id: 'c_alpha' }] }))).rejects.toThrow(/not a citation/);
    await h.run(command('research.save', { kind: 'answer', title: 'Numeric id', body: 'x c_12.', citations: [{ ...citation, id: 'c_12' }] }));
    expect(h.state.research?.records[0]?.citations[0]?.id).toBe('c_12');
  });
});

describe('research.gap', () => {
  it('opens, resolves, drops and reopens a gap with undo restoring it', async () => {
    const h = harness();
    const opened = await h.run(command('research.gap', { title: 'Which wave?', body: 'Was the 2021 wave surveyed twice?' }));
    const result = opened.result as { recordId: string; status: string; created: boolean };
    expect(result).toMatchObject({ status: 'open', created: true });
    expect(isIdWithPrefix('r', result.recordId)).toBe(true);
    expect(h.state.research?.records[0]).toMatchObject({ kind: 'gap', status: 'open', origin: 'writer' });
    await h.run(command('research.gap', { id: result.recordId, status: 'resolved' }));
    expect(h.state.research?.records[0]?.status).toBe('resolved');
    await h.run(command('research.gap', { id: result.recordId, status: 'dropped' }));
    expect(h.state.research?.records[0]?.status).toBe('dropped');
    const reopened = await h.run(command('research.gap', { id: result.recordId, status: 'open' }));
    h.undo.undo(reopened.undoGroupId!);
    expect(h.state.research?.records[0]?.status).toBe('dropped');
  });

  it('links a gap to the record that superseded it both ways, and refuses a missing or self target', async () => {
    const h = harness();
    h.state.research = { version: 1, records: [gapRecord(), gapRecord({ id: ANSWER_ID, kind: 'answer', status: undefined, title: 'Answer' })] };
    await h.run(command('research.gap', { id: GAP_ID, status: 'resolved', supersededBy: ANSWER_ID }));
    const records = h.state.research!.records;
    expect(records[0]).toMatchObject({ status: 'resolved', supersededBy: ANSWER_ID });
    expect(recordsSupersededBy(records, ANSWER_ID).map((record) => record.id)).toEqual([GAP_ID]);
    await expect(h.run(command('research.gap', { id: GAP_ID, supersededBy: 'r_ZZZZZZZZZZ' }))).rejects.toThrow(/another record/);
    await expect(h.run(command('research.gap', { id: GAP_ID, supersededBy: GAP_ID }))).rejects.toThrow(/another record/);
    await h.run(command('research.gap', { id: GAP_ID, supersededBy: null }));
    expect(h.state.research!.records[0]).not.toHaveProperty('supersededBy');
  });

  it('refuses superseding a gap with another gap, naming the answer or finding that answered it', async () => {
    const h = harness();
    const OTHER_GAP_ID = 'r_CCCCCCCCCC';
    h.state.research = { version: 1, records: [gapRecord(), gapRecord({ id: OTHER_GAP_ID, title: 'Another open question' })] };
    await expect(h.run(command('research.gap', { id: GAP_ID, supersededBy: OTHER_GAP_ID }))).rejects.toThrow(/answer or finding/);
    expect(h.state.research!.records[0]).not.toHaveProperty('supersededBy');
  });

  it('carries a gap’s citations and copies a writer stance', async () => {
    const h = harness();
    const outcome = await h.run(command('research.gap', {
      title: 'Does the cohort hold?',
      body: 'The sentence needs support.',
      citations: [{ ...citation, stance: 'counter' }],
    }));
    const record = h.state.research?.records[0];
    expect((outcome.result as { recordId: string }).recordId).toBe(record?.id);
    expect(record?.citations[0]).toMatchObject({ quote: 'first', stance: 'counter' });
  });

  it('refuses two citations that share an id', async () => {
    const h = harness();
    const citations = [
      { ...citation, id: 'c_1', start: 0, end: 5, quote: 'first' },
      { ...citation, id: 'c_1', start: 6, end: 10, quote: 'cond' },
    ];
    await expect(h.run(command('research.gap', { title: 'Which?', body: 'x c_1.', citations }))).rejects.toThrow(/citations\[1\]\.id "c_1"/);
    expect(h.state.research?.records ?? []).toHaveLength(0);
  });
});

describe('source.delete and the research record (§5.4)', () => {
  it('refuses deleting a source a record cites, naming the record, and deletes with deleteCitations', async () => {
    const h = harness();
    h.state.research = { version: 1, records: [gapRecord({ title: 'Survey instrument', citations: [{ ...citation, status: 'verified', verifiedAt: STAMP }] })] };
    const refused = await executeAsync(command('source.delete', { sourceId: SOURCE_ID }), h.bus, h.registry);
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error.message).toContain('Survey instrument');
      expect(refused.error.message).toContain('research record');
    }
    const outcome = await h.run(command('source.delete', { sourceId: SOURCE_ID, deleteCitations: true }));
    expect(h.state.sources?.sources).toHaveLength(0);
    expect(h.state.research?.records[0]?.citations).toHaveLength(0);
    const undone = h.undo.undo(outcome.undoGroupId!);
    expect(undone.ok).toBe(true);
    expect(h.state.sources?.sources).toHaveLength(1);
    expect(h.state.research?.records[0]?.citations).toHaveLength(1);
  });

  it('stamps a record that lost its citations as updated, and leaves a record that cited nothing else alone', async () => {
    const h = harness();
    const OLD = '2026-01-01T00:00:00.000Z';
    const cited = gapRecord({ title: 'Survey instrument', citations: [{ ...citation, status: 'verified', verifiedAt: STAMP }], updatedAt: OLD });
    const untouched = gapRecord({ id: ANSWER_ID, title: 'Unrelated gap', citations: [], updatedAt: OLD });
    h.state.research = { version: 1, records: [cited, untouched] };
    await h.run(command('source.delete', { sourceId: SOURCE_ID, deleteCitations: true }));
    expect(h.state.research?.records[0]?.citations).toHaveLength(0);
    expect(h.state.research?.records[0]?.updatedAt).toBe(STAMP);
    expect(h.state.research?.records[1]?.updatedAt).toBe(OLD);
  });
});

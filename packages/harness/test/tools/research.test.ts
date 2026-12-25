/** The research record's three rows (sources-and-evidence.md §6): research.read, research.save and research.gap. */

import { describe, expect, it } from 'vitest';
import type { ResearchRecord } from '@caotang/sources';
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

function stateWithResearch() {
  const state = makeState();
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
  return makeHarness({ asyncPorts: createResearchWritePorts() }, stateWithResearch());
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

  it('research.gap refuses a supersede target that does not exist', async () => {
    const harness = writeHarness();
    const refused = await runAsync(harness, 'research.gap', { id: 'r_AAAAAAAAAA', supersededBy: 'r_ZZZZZZZZZZ' }, { permission: { confirmed: true } });
    expect(refusalOf(refused).message).toContain('another record');
  });
});

/**
 * The pinned-source read rows over a block projection (sources-and-evidence.md §4.2): positions in reading order —
 * a block kind's positions are its blocks in file order, so `source.list` maps them, `source.read` reads a position
 * range under the cap, and the spans carry the block address the anchor uses.
 */

import { describe, expect, it } from 'vitest';

import type { ProjectState } from '@caotang/store';
import { ok, type CommandError, type ExecutionOutcome, type Result } from '@caotang/bus';

import { createObservationTable } from '../src/tools/source-observations.js';
import { createSourceReadPorts } from '../src/tools/source-reads-port.js';
import type { ToolValue } from '../src/types.js';

const projection = {
  version: 1 as const,
  extractor: 'plaintext-1',
  blocks: [
    { id: 'b_1', lines: ['The first paragraph of the study.'] },
    { id: 'b_2', lines: ['The second paragraph, with more to say.'] },
    { id: 'b_3', lines: ['A third and final paragraph.'] },
  ],
};

function stateWithTextSource(): ProjectState {
  return {
    sources: {
      sources: [{ id: 's_text', kind: 'text', title: 'Notes', authors: [], origin: { fileName: 'notes.txt', via: 'file', at: '2026-12-09T00:00:00Z' }, sha256: 'a'.repeat(64), file: 'sources/s_text.txt', text: { sha256: 'b'.repeat(64), extractor: 'plaintext-1', blocks: 3 }, annotations: [] }],
      annotations: [],
    },
  } as unknown as ProjectState;
}

function context(state: ProjectState) {
  return {
    state,
    turnId: 'turn-1',
    contextOverrides: { include: [{ kind: 'source' as const, id: 's_text' }] },
    dispatch: (): Result<ExecutionOutcome, CommandError> => ok({ done: [], outcome: { ok: true, value: undefined } }) as never,
    dispatchInherited: (): Result<ExecutionOutcome, CommandError> => ok({ done: [], outcome: { ok: true, value: undefined } }) as never,
  } as never;
}

function dataOf(result: Result<ToolValue, CommandError>): Record<string, unknown> {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`);
  return (result.value as { data: Record<string, unknown> }).data;
}

describe('source.list over a block projection', () => {
  it('maps the blocks in file order with their positions and leads', async () => {
    const ports = createSourceReadPorts({ readProjection: async () => projection });
    const result = await ports['source.list']({ sourceId: 's_text' }, context(stateWithTextSource()));
    const data = dataOf(result as never);
    const positions = data['positions'] as readonly { position: number; block: string; lead: string }[];
    expect(positions).toHaveLength(3);
    expect(positions[0]).toEqual({ position: 1, block: 'b_1', lead: 'The first paragraph of the study.' });
    expect(data['positionCount']).toBe(3);
  });
});

describe('source.read over a block projection', () => {
  it('reads a position range with spans carrying the block address', async () => {
    const ports = createSourceReadPorts({ readProjection: async () => projection });
    const result = await ports['source.read']({ sourceId: 's_text', from: 2 }, context(stateWithTextSource()));
    const data = dataOf(result as never);
    expect(data['text']).toBe('The second paragraph, with more to say.');
    expect(data['spans']).toEqual([{ block: 'b_2', from: 0, to: 'The second paragraph, with more to say.'.length }]);
  });

  it('records the read span in the observation table addressed by block', async () => {
    const observations = createObservationTable();
    const ports = createSourceReadPorts({ readProjection: async () => projection }, observations);
    await ports['source.read']({ sourceId: 's_text', from: 1, to: 2 }, context(stateWithTextSource()));
    const rows = observations.of('turn-1');
    expect(rows).toContainEqual({ sourceId: 's_text', block: 'b_1', from: 0, to: 'The first paragraph of the study.'.length });
    expect(rows).toContainEqual({ sourceId: 's_text', block: 'b_2', from: 0, to: 'The second paragraph, with more to say.'.length });
  });
});

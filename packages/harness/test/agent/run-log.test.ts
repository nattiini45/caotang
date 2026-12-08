/**
 * The run log (agent-harness §5.1): `planResume`'s verdicts, the writer, and the in-memory port. Every stored row is untrusted, so the
 * log is read back through the same checks a store's rows get.
 */

import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@caotang/gateway';
import { RunStatusTransitionError, rebuildDerived, setBody, type Manifest, type RunStatus } from '@caotang/store';

import { outcomeOfTurn, statusOfTurn } from '../../src/agent/run-log.js';

import {
  createAgentPorts,
  createAgentSession,
  createHarness,
  createMemoryRunLog,
  createRunWriter,
  NOT_LOGGED_NOTICE,
  newRunRecord,
  planResume,
  structureDigest,
  summarizeRun,
  RUN_LOG_VERSION,
  type RunEvent,
  type RunEventDraft,
} from '../../src/index.js';
import { CHAPTER_TWO, LANDING, STORM, makeState } from '../fixtures.js';
import { mockGateway } from './gateway.js';

const A = 'n_AAAAAAAAAA';
const B = 'n_BBBBBBBBBB';
const STEPS = [
  { tool: 'meta.set', params: { doc: A }, expect: 'one' },
  { tool: 'meta.set', params: { doc: B }, expect: 'two' },
  { tool: 'meta.set', params: { doc: A }, expect: 'three' },
];

/** A log built from drafts, numbered and stamped as the writer would. */
function log(...drafts: readonly RunEventDraft[]): RunEvent[] {
  return drafts.map((draft, seq) => ({ ...draft, seq, at: 1_000 + seq }) as RunEvent);
}

const start: RunEventDraft = { t: 'turn.start', v: RUN_LOG_VERSION, turnId: 't1', intent: 'Rename the scenes', wire: 'planner', native: false };
const card: RunEventDraft = {
  t: 'card.pending',
  turnId: 't1',
  kind: 'plan',
  steps: STEPS,
  proposals: [null, null, null],
  revisions: [null, null, null],
  done: [],
};
const approved: RunEventDraft = { t: 'card.decided', turnId: 't1', decision: 'approved' };
const intent = (index: number, expect: Record<string, number>): RunEventDraft => ({ t: 'step.intent', turnId: 't1', callId: `c.${index}`, index, tool: 'meta.set', expect, structure: 'S1' });
const applied = (index: number, after: Record<string, number>): RunEventDraft => ({ t: 'step.applied', turnId: 't1', callId: `c.${index}`, index, tool: 'meta.set', summary: `step ${index}`, after });
const user: RunEventDraft = { t: 'messages', turnId: 't1', appended: [{ role: 'user', content: 'Request: Rename the scenes' }] };

/** Revisions the project holds, by document. */
const project = (revisions: Record<string, number>) => (id: string) => revisions[id];

describe('turn outcomes', () => {
  it.each(['replied', 'applied', 'cancelled', 'failed'] as const)('keeps the %s report status when the writer did not stop it', (status) => {
    expect(outcomeOfTurn({ status })).toBe(status);
    expect(statusOfTurn(status)).toBe(status === 'failed' ? 'failed' : 'finished');
  });

  it('distinguishes Stop from a cancelled approval without changing the compatible lifecycle status', () => {
    expect(outcomeOfTurn({ status: 'cancelled', stop: { by: 'user', during: 'running' } })).toBe('stopped');
    expect(outcomeOfTurn({ status: 'cancelled' })).toBe('cancelled');
    expect(statusOfTurn('cancelled')).toBe('finished');
    expect(RUN_LOG_VERSION).toBe(3);
  });
});

describe('the memory run log lifecycle', () => {
  const statuses: readonly RunStatus[] = ['running', 'awaiting-approval', 'interrupted', 'finished', 'failed'];
  const transitions: Record<RunStatus, readonly RunStatus[]> = {
    running: statuses,
    'awaiting-approval': statuses,
    interrupted: ['running', 'interrupted', 'finished', 'failed'],
    finished: ['finished'],
    failed: ['failed'],
  };

  describe.each(['append', 'update'] as const)('%s', (operation) => {
    it.each(statuses.flatMap((from) => statuses.map((to) => ({ from, to, legal: transitions[from].includes(to) }))))(
      '$from → $to is legal: $legal',
      async ({ from, to, legal }) => {
        const port = createMemoryRunLog();
        const original = { ...newRunRecord('run_A', { projectId: 'p', intent: 'x', now: 1 }), status: from };
        await port.create(original);
        const before = log(start);
        await port.append('run_A', before);
        const patch = { status: to, updatedAt: 99, cannotResume: true, outcome: 'stopped' } as const;
        const batch = log(start, user, card).slice(1);
        const write = operation === 'append' ? port.append('run_A', batch, patch) : port.update('run_A', patch);
        if (legal) {
          await write;
          expect(await port.events('run_A')).toEqual(operation === 'append' ? [...before, ...batch] : before);
          expect(await port.open('p')).toEqual(to === 'finished' || to === 'failed' ? [] : [{ ...original, ...patch }]);
        } else {
          await expect(write).rejects.toBeInstanceOf(RunStatusTransitionError);
          await expect(write).rejects.toMatchObject({ runId: 'run_A', from, to });
          expect(await port.events('run_A')).toEqual(before);
          expect(await port.open('p')).toEqual(from === 'finished' || from === 'failed' ? [] : [original]);
          await port.append('run_A', batch, { status: from });
          expect(await port.events('run_A')).toEqual([...before, ...batch]);
        }
      },
    );
  });

  it('reads old rows without an outcome and preserves an optional outcome on later appends', async () => {
    const port = createMemoryRunLog();
    const original = newRunRecord('run_A', { projectId: 'p', intent: 'x', now: 1 });
    await port.create(original);
    expect(await port.open('p')).toEqual([original]);
    expect((await port.open('p'))[0]).not.toHaveProperty('outcome');
    await port.update('run_A', { status: 'interrupted', outcome: 'stopped' });
    await port.append('run_A', log(start), { updatedAt: 2 });
    expect((await port.open('p'))[0]).toMatchObject({ status: 'interrupted', outcome: 'stopped', updatedAt: 2 });
  });

  it.each(['finished', 'failed'] as const)('allows status-free appends and metadata updates to a terminal %s row', async (status) => {
    const port = createMemoryRunLog();
    await port.create({ ...newRunRecord('run_A', { projectId: 'p', intent: 'x', now: 1 }), status });
    await port.append('run_A', log(start), { updatedAt: 2 });
    await port.update('run_A', { cannotResume: true });
    await expect(port.update('run_A', { status: 'running' })).rejects.toBeInstanceOf(RunStatusTransitionError);
    expect(await port.open('p')).toEqual([]);
    expect(await port.events('run_A')).toEqual(log(start));
  });

  it('rejects duplicate sequence numbers within a batch before storing any events or patch', async () => {
    const port = createMemoryRunLog();
    const original = newRunRecord('run_A', { projectId: 'p', intent: 'x', now: 1 });
    await port.create(original);
    const batch = log(start, user);
    await expect(port.append('run_A', [...batch, ...batch], { status: 'finished', outcome: 'stopped' })).rejects.toThrow('a sequence number is taken');
    expect(await port.events('run_A')).toEqual([]);
    expect(await port.open('p')).toEqual([original]);
  });
});

describe('planResume', () => {
  it('reports the nodes a read rule kept from the conversation when its last turn began, none for a log that recorded nothing', () => {
    const resumed: RunEventDraft = { ...start, turnId: 't2', resumedFrom: 't1', withheld: [A] };
    const recorded = planResume(log(start, user, resumed), project({}));
    expect(recorded.ok && recorded.replay.withheld).toEqual([A]);
    const bare = planResume(log(start, user), project({}));
    expect(bare.ok && bare.replay.withheld).toEqual([]);
    expect(planResume(log({ ...start, withheld: [1] } as unknown as RunEventDraft), project({}))).toMatchObject({ ok: false, reason: 'schema' });
  });

  it('resumes cleanly after a step applied: the card comes back with that step done', () => {
    const events = log(start, user, card, approved, intent(0, { [A]: 1, [B]: 1 }), applied(0, { [A]: 2 }));
    const verdict = planResume(events, project({ [A]: 2, [B]: 1 }));
    expect(verdict).toMatchObject({ ok: true, kind: 'clean' });
    if (!verdict.ok) return;
    expect(verdict.replay.card?.completed).toEqual([0]);
    expect(verdict.replay.applied.map((step) => step.index)).toEqual([0]);
    expect(verdict.replay.intent).toBe('Rename the scenes');
  });

  it('re-runs a step the log began and never recorded, when no document moved since it began', () => {
    const events = log(start, user, card, approved, intent(0, { [A]: 1, [B]: 1 }), applied(0, { [A]: 2 }), intent(1, { [A]: 2, [B]: 1 }));
    const verdict = planResume(events, project({ [A]: 2, [B]: 1 }));
    expect(verdict).toMatchObject({ ok: true, kind: 're-run', rerun: { callId: 'c.1', index: 1 } });
  });

  it('refuses a step that began when the project’s structure moved, though no document did: a label or a node may have landed', () => {
    const events = log(start, user, card, approved, intent(0, { [A]: 1 }));
    expect(planResume(events, project({ [A]: 1 }), { structure: () => 'S1' })).toMatchObject({ ok: true, kind: 're-run' });
    expect(planResume(events, project({ [A]: 1 }), { structure: () => 'S2' })).toMatchObject({ ok: false, reason: 'revision-drift' });
  });

  it('refuses a step that began and whose document has moved: it may have landed, so it is not run twice', () => {
    const events = log(start, user, card, approved, intent(0, { [A]: 1, [B]: 1 }));
    const verdict = planResume(events, project({ [A]: 1, [B]: 2 }), { nameOf: (id) => (id === B ? 'Scene B' : id) });
    expect(verdict).toMatchObject({ ok: false, reason: 'revision-drift', docs: [B] });
    if (!verdict.ok) expect(verdict.detail).toContain('Scene B');
  });

  it('reports write-lost when a step the log says applied left a revision the project does not hold', () => {
    const events = log(start, user, card, approved, intent(0, { [A]: 1 }), applied(0, { [A]: 5 }));
    expect(planResume(events, project({ [A]: 4 }))).toMatchObject({ ok: false, reason: 'write-lost', docs: [A] });
    expect(planResume(events, project({}))).toMatchObject({ ok: false, reason: 'write-lost', docs: [A] });
  });

  it('reports revision-drift naming the document when the writer edited it after the agent’s write', () => {
    const events = log(start, user, card, approved, intent(0, { [A]: 1 }), applied(0, { [A]: 2 }));
    const verdict = planResume(events, project({ [A]: 3 }), { nameOf: () => 'The Landing' });
    expect(verdict).toMatchObject({ ok: false, reason: 'revision-drift', docs: [A] });
    if (!verdict.ok) expect(verdict.detail).toContain('The Landing');
  });

  it('does not let the writer’s edit to a document an earlier, closed card wrote block a run that is between cards', () => {
    const closed = log(start, user, card, approved, intent(0, { [A]: 1 }), applied(0, { [A]: 2 }), {
      t: 'messages',
      turnId: 't1',
      appended: [{ role: 'tool', toolCallId: 'x', content: '{}' }],
    });
    expect(planResume(closed, project({ [A]: 9 }))).toMatchObject({ ok: true, kind: 'clean' });
    // A write that did not land still stops it, whichever card made it.
    expect(planResume(closed, project({ [A]: 1 }))).toMatchObject({ ok: false, reason: 'write-lost' });
  });

  it('never re-sends an external step that began and was not recorded: it asks back', () => {
    const external: RunEventDraft = { t: 'step.intent', turnId: 't1', callId: 'c.0', index: 0, tool: 'mcp__notes__append', expect: { [A]: 1 }, structure: 'S1' };
    const verdict = planResume(log(start, user, card, approved, external), project({ [A]: 1 }));
    expect(verdict).toMatchObject({ ok: false, reason: 'ask-back' });
    if (!verdict.ok) expect(verdict.detail).toContain('mcp__notes__append');
  });

  it('refuses a log with an event kind, a version or a shape it does not know', () => {
    const base = log(start, user, card);
    expect(planResume([...base, { t: 'future.event', seq: 9, at: 1 }], project({}))).toMatchObject({ ok: false, reason: 'schema' });
    for (const v of [1, RUN_LOG_VERSION + 1]) expect(planResume(log({ ...start, v: v as never }), project({}))).toMatchObject({ ok: false, reason: 'schema' });
    expect(planResume(log(start, { ...card, proposals: [null] } as RunEventDraft), project({}))).toMatchObject({ ok: false, reason: 'schema' });
    expect(planResume([], project({}))).toMatchObject({ ok: false, reason: 'schema' });
    expect(planResume([{ t: 'turn.end', seq: 0 }, 7], project({}))).toMatchObject({ ok: false, reason: 'schema' });
  });

  it('replays writer-attached resources and refuses malformed rows', () => {
    const attachment = {
      untrusted: true,
      source: { serverKey: 's_AAAAAAAAAA', serverName: 'Story Bible', uri: 'wiki://bible/mara' },
      mimeType: 'text/markdown',
      text: 'Mara keeps the spare key.',
      tokens: 12,
    };
    const withAttachment = { ...start, attachments: [attachment] } as RunEventDraft;
    const verdict = planResume(log(withAttachment, user), project({}));
    expect(verdict).toMatchObject({ ok: true });
    if (verdict.ok) expect(verdict.replay.attachments).toEqual([attachment]);

    const malformed: readonly Record<string, unknown>[] = [
      { ...attachment, untrusted: false },
      { ...attachment, tokens: -1 },
      { ...attachment, tokens: 1.5 },
      { ...attachment, text: 42 },
      { ...attachment, mimeType: 7 },
      { ...attachment, source: { ...attachment.source, serverKey: 3 } },
      { ...attachment, source: { ...attachment.source, serverName: '' } },
      { ...attachment, source: { ...attachment.source, uri: null } },
    ];
    for (const row of malformed) {
      expect(planResume(log({ ...start, attachments: [row] } as unknown as RunEventDraft), project({})), JSON.stringify(row)).toMatchObject({ ok: false, reason: 'schema' });
    }
    expect(planResume(log({ ...start, attachments: Array.from({ length: 9 }, () => attachment) } as unknown as RunEventDraft), project({}))).toMatchObject({ ok: false, reason: 'schema' });
    expect(planResume(log({ ...start, attachments: attachment } as unknown as RunEventDraft), project({}))).toMatchObject({ ok: false, reason: 'schema' });
  });

  it('replays a turn whose context choices pin a source', () => {
    // Discuss selection pins the passage's source for the turn, and the pin rides turn.start's
    // contextOverrides; a reload must read it back or the whole session is lost (sources-and-evidence.md §4.1).
    const pinned = { ...start, contextOverrides: { include: [{ kind: 'source', id: 's_AAAAAAAAAA' }] } } as RunEventDraft;
    const verdict = planResume(log(pinned, user), project({}));
    expect(verdict).toMatchObject({ ok: true });
    if (verdict.ok) expect(verdict.replay.contextOverrides).toEqual({ include: [{ kind: 'source', id: 's_AAAAAAAAAA' }] });
  });

  it('replays writer-attached passages and excerpts and refuses malformed rows', () => {
    const passage = { kind: 'source-passage', sourceId: 's_AAAAAAAAAA', address: { page: 12 }, quote: 'The tide turned at the harbour.' };
    const excerpt = { kind: 'record-excerpt', recordId: 'r_AAAAAAAAAA', excerpt: 'Mara never lies.' };
    const withBoth = { ...start, attachments: [passage, excerpt] } as RunEventDraft;
    const verdict = planResume(log(withBoth, user), project({}));
    expect(verdict).toMatchObject({ ok: true });
    if (verdict.ok) expect(verdict.replay.attachments).toEqual([passage, excerpt]);

    const malformed: readonly Record<string, unknown>[] = [
      { ...passage, kind: 'passage' },
      { ...passage, sourceId: '' },
      { ...passage, sourceId: 7 },
      { ...passage, address: { page: 0 } },
      { ...passage, address: { page: 1.5 } },
      { ...passage, address: {} },
      { ...passage, address: 'p. 12' },
      { ...passage, quote: 42 },
      { ...excerpt, recordId: '' },
      { ...excerpt, excerpt: null },
      { kind: 'source-passage', sourceId: 's_AAAAAAAAAA', address: { block: 9 }, quote: 'x' },
    ];
    for (const row of malformed) {
      expect(planResume(log({ ...start, attachments: [row] } as unknown as RunEventDraft), project({})), JSON.stringify(row)).toMatchObject({ ok: false, reason: 'schema' });
    }
    // A block address is as good as a page.
    const block = { ...passage, address: { block: 'b_0000000007' } };
    expect(planResume(log({ ...start, attachments: [block] } as unknown as RunEventDraft), project({}))).toMatchObject({ ok: true });
  });

  it('replays loaded-skill snapshots and rejects malformed or duplicate entries', () => {
    const skill = { name: 'style', body: 'Write plainly.', pin: 'a'.repeat(64), allowedTools: ['doc.read'] };
    const saved: RunEventDraft = { t: 'skills.loaded', turnId: 't1', skills: [skill] };
    const replay = planResume(log(start, saved, user, card), project({}));
    expect(replay.ok && replay.replay.skills).toEqual([skill]);
    for (const skills of [[{ ...skill, pin: 'bad' }], [{ ...skill, allowedTools: [42] }], [skill, skill], [{ ...skill, body: null }]]) {
      expect(planResume(log(start, { ...saved, skills } as RunEventDraft), project({}))).toMatchObject({ ok: false, reason: 'schema' });
    }
    const empty = planResume(log(start, saved, { ...saved, skills: [] }, user, card), project({}));
    expect(empty.ok && empty.replay.skills).toEqual([]);
  });

  it('does not restore an earlier empty snapshot across an unfinished skill-load intent', () => {
    const saved: RunEventDraft = { t: 'skills.loaded', turnId: 't1', skills: [] };
    const loading: RunEventDraft = { t: 'skills.loading', turnId: 't1' };
    expect(planResume(log(start, saved, loading, user), project({}))).toMatchObject({ ok: false, reason: 'schema', detail: expect.stringContaining('no committed snapshot') });
    expect(planResume(log(start, saved, loading, saved, user, card), project({})).ok).toBe(true);
  });

  it.each([1, 2])('refuses version %s logs without the complete skill-exchange guarantee', (version) => {
    const rows = log(start, user, card);
    expect(planResume([{ ...rows[0], v: version }, ...rows.slice(1)], project({}))).toMatchObject({ ok: false, reason: 'schema' });
  });

  it('keeps the exchange fence until the snapshot after its messages commits', () => {
    const saved: RunEventDraft = { t: 'skills.loaded', turnId: 't1', skills: [] };
    const loading: RunEventDraft = { t: 'skills.loading', turnId: 't1' };
    const partial = log(start, saved, loading, user);
    expect(planResume(partial, project({}))).toMatchObject({ ok: false, reason: 'schema', detail: expect.stringContaining('no committed snapshot') });
    expect(planResume([...partial, { ...saved, seq: partial.length, at: 2_000 }], project({})).ok).toBe(true);
  });

  it.each(['cancelled', 'refused'] as const)('keeps a %s decision on the card, so a resume knows the writer closed it', (decision) => {
    const verdict = planResume(log(start, user, card, { t: 'card.decided', turnId: 't1', decision }), project({}));
    expect(verdict.ok && verdict.replay.card?.decision).toBe(decision);
  });

  it('refuses an event that carries no turn id, whichever kind it is', () => {
    const base = log(start, user, card, approved);
    const spend = { modelCalls: 1, promptTokens: 1, completionTokens: 1, estimatedTokens: 0, steps: 0, activeMs: 1 };
    const rows: readonly RunEventDraft[] = [
      intent(0, { [A]: 1 }),
      applied(0, { [A]: 2 }),
      { t: 'step.failed', turnId: 't1', callId: 'c.0', index: 0, tool: 'meta.set', error: 'It did not apply.' },
      { t: 'spend', turnId: 't1', spend, reservedCalls: 0 },
      { t: 'turn.end', turnId: 't1', status: 'applied', summary: 'Done.' },
    ];
    for (const row of rows) {
      const withoutTurn = { ...row, seq: base.length, at: 2_000 } as Record<string, unknown>;
      delete withoutTurn['turnId'];
      expect(planResume([...base, withoutTurn], project({})), row.t).toMatchObject({ ok: false, reason: 'schema' });
      expect(planResume([...base, { ...row, seq: base.length, at: 2_000 }], project({})), row.t).not.toMatchObject({ reason: 'schema' });
    }
  });

  it('refuses a spend that is negative, not a number, not finite, or a fractional call or step count, and keeps a fractional amount', () => {
    const spend = { modelCalls: 2, promptTokens: 100, completionTokens: 30, estimatedTokens: 0, steps: 0, activeMs: 5 };
    const logged = (changed: Record<string, unknown>) => planResume(log(start, user, { t: 'spend', turnId: 't1', spend: { ...spend, ...changed }, reservedCalls: 0 }), project({}));
    for (const changed of [{ modelCalls: -1 }, { promptTokens: Number.NaN }, { steps: Number.POSITIVE_INFINITY }, { activeMs: -0.5 }, { costUsd: -0.5 }, { costUsd: Number.NaN }, { modelCalls: 2.5 }, { steps: 1.7 }]) {
      const verdict = logged(changed);
      expect(verdict, JSON.stringify(changed)).toMatchObject({ ok: false, reason: 'schema' });
      if (!verdict.ok) expect(verdict.detail).toContain('damaged or from another version');
    }
    expect(logged({ activeMs: 1234.5, costUsd: 0.0125 })).toMatchObject({ ok: true });
    // Token counts are the provider's, and a proxy may report a fractional one: that is not a damaged log.
    expect(logged({ promptTokens: 100.5 })).toMatchObject({ ok: true });
  });

  it('asks back when a plan the app built stopped before its card, since there is no conversation to continue', () => {
    const verdict = planResume(log({ ...start, wire: 'plan' }), project({}));
    expect(verdict).toMatchObject({ ok: false, reason: 'ask-back' });
  });

  it('reads the conversation back byte for byte, reasoning signatures included', () => {
    const reply: ChatMessage = {
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 'call_1', name: 'meta.set', arguments: '{"doc":"n_A"}' }],
      reasoning: [{ kind: 'thinking', text: 'The scene needs a title.', signature: 'sig==/+Zk0 "quoted"' }],
    } as unknown as ChatMessage;
    const port = createMemoryRunLog();
    const events = log(start, { t: 'messages', turnId: 't1', appended: [user.t === 'messages' ? (user.appended[0] as ChatMessage) : reply, reply] });
    return port.create(newRunRecord('run_X', { projectId: 'p', intent: 'x', now: 1 })).then(async () => {
      await port.append('run_X', events);
      const stored = await port.events('run_X');
      const verdict = planResume(stored, project({}));
      expect(verdict.ok).toBe(true);
      if (!verdict.ok) return;
      expect(JSON.stringify(verdict.replay.messages[1])).toBe(JSON.stringify(reply));
      expect(verdict.replay.messages[1]).toEqual(reply);
    });
  });

  it('adds the model calls a crash lost to the spend the run started from', () => {
    const spend = { modelCalls: 2, promptTokens: 100, completionTokens: 30, estimatedTokens: 0, steps: 0, activeMs: 5 };
    const verdict = planResume(log(start, user, { t: 'spend', turnId: 't1', spend, reservedCalls: 1 }), project({}));
    expect(verdict.ok).toBe(true);
    if (verdict.ok) {
      expect(verdict.replay.spend).toEqual(spend);
      expect(verdict.replay.reservedCalls).toBe(1);
    }
  });
});

describe('structureDigest', () => {
  /** The manifest the store produces: a fixture project (one, because a new project draws its own id), not a shape written for the test. */
  const base = makeState().manifest;
  const real = (): Manifest => structuredClone(base);

  it('ignores what a save moves without the structure changing: the project stamp, a node’s stamp and the word-count cache', () => {
    const before = structureDigest(real());
    const saved = real();
    saved.project.modifiedAt = '2031-02-02T09:30:00.000Z';
    saved.derived.computedAt = '2031-02-02T09:30:00.000Z';
    saved.derived.wordCounts[LANDING] = 9999;
    for (const node of saved.tree) node.updatedAt = '2031-02-02T09:30:00.000Z';
    expect(structureDigest(saved)).toBe(before);
  });

  it('is unmoved by a real text write, though that write moves the node stamp and the word-count cache', () => {
    const state = makeState();
    const before = structureDigest(state.manifest);
    const was = structuredClone(state.manifest);
    setBody(state, LANDING, 'The ferry came in early today, to everyone’s surprise.', { now: new Date('2031-02-02T09:30:00.000Z') });
    // The `doc.write` command stamps the node as well, which `setBody` alone does not.
    state.manifest.tree.find((node) => node.id === LANDING)!.updatedAt = '2031-02-02T09:30:00.000Z';
    expect(state.manifest.derived.computedAt).not.toBe(was.derived.computedAt);
    expect(state.manifest.derived.wordCounts[LANDING]).not.toBe(was.derived.wordCounts[LANDING]);
    expect(state.manifest.tree.find((node) => node.id === LANDING)!.updatedAt).not.toBe(was.tree.find((node) => node.id === LANDING)!.updatedAt);
    expect(structureDigest(state.manifest)).toBe(before);
  });

  it('is unmoved when opening a project rebuilds an empty word-count cache and stamps it', () => {
    const state = makeState();
    state.manifest.derived.wordCounts = {};
    const before = structureDigest(state.manifest);
    rebuildDerived(state, { now: new Date('2031-02-02T09:30:00.000Z') });
    expect(Object.keys(state.manifest.derived.wordCounts).length).toBeGreaterThan(0);
    expect(structureDigest(state.manifest)).toBe(before);
  });

  it('changes when a node is renamed, when siblings swap places, when a node moves, and when its synopsis or the vocabulary changes', () => {
    const before = structureDigest(real());
    const renamed = real();
    renamed.tree.find((node) => node.id === LANDING)!.title = 'The Arrival';
    const reordered = real();
    reordered.tree.find((node) => node.id === STORM)!.order = 5;
    const moved = real();
    moved.tree.find((node) => node.id === STORM)!.parentId = CHAPTER_TWO;
    const synopsis = real();
    synopsis.tree.find((node) => node.id === STORM)!.synopsis = 'A gale.';
    const relabelled = real();
    relabelled.vocabulary.labels.push({ id: 'act-3', name: 'Act 3', color: '#000000' });
    for (const changed of [renamed, reordered, moved, synopsis, relabelled]) expect(structureDigest(changed)).not.toBe(before);
  });

  it('does not depend on the order keys were written in', () => {
    const manifest = real();
    const shuffled = Object.fromEntries(Object.entries(manifest).reverse());
    expect(structureDigest(shuffled)).toBe(structureDigest(manifest));
  });

  it('lets a step that began before a save be re-run, and refuses it when the structure moved', () => {
    const recorded = log(start, user, card, approved, { ...intent(0, { [A]: 1 }), structure: structureDigest(real()) } as RunEventDraft);
    const saved = real();
    saved.project.modifiedAt = '2031-02-02T09:30:00.000Z';
    saved.derived.wordCounts[LANDING] = 9999;
    expect(planResume(recorded, project({ [A]: 1 }), { structure: () => structureDigest(saved) })).toMatchObject({ ok: true, kind: 're-run' });
    const renamed = real();
    renamed.tree.find((node) => node.id === LANDING)!.title = 'The Arrival';
    expect(planResume(recorded, project({ [A]: 1 }), { structure: () => structureDigest(renamed) })).toMatchObject({ ok: false, reason: 'revision-drift' });
  });
});

describe('summarizeRun', () => {
  it('exposes only the latest unresolved reservation count for conservative goal recovery', () => {
    const spend = { modelCalls: 0, promptTokens: 0, completionTokens: 0, estimatedTokens: 0, steps: 0, activeMs: 0 };
    const pending: RunEventDraft = { t: 'spend', turnId: 't1', spend, reservedCalls: 1 };
    expect(summarizeRun(log(start, user, pending), project({}))).toMatchObject({ reservedCalls: 1 });
    expect(summarizeRun(log(start, user, pending, { ...pending, reservedCalls: 0 }), project({}))).toMatchObject({ reservedCalls: 0 });
  });
  it('counts the steps applied of the card’s, and says when a draft is out of date', () => {
    const drafted: RunEventDraft = { ...card, revisions: [{ [A]: 1 }, null, null] } as RunEventDraft;
    const events = log(start, user, drafted, approved, intent(1, { [A]: 1, [B]: 1 }), applied(1, { [B]: 2 }));
    const summary = summarizeRun(events, project({ [A]: 2, [B]: 2 }));
    expect(summary).toMatchObject({ intent: 'Rename the scenes', applied: 1, total: 3, resumable: true });
    expect(summary?.note).toContain('out of date');
  });

  it('says why a run cannot be resumed', () => {
    const events = log(start, user, card, approved, intent(0, { [A]: 1 }), applied(0, { [A]: 4 }));
    const summary = summarizeRun(events, project({ [A]: 2 }), { nameOf: () => 'The Landing' });
    expect(summary).toMatchObject({ resumable: false });
    expect(summary?.note).toContain('The Landing');
  });
});

describe('the run writer', () => {
  it.each([
    { revision: 0, stop: false },
    { revision: 1, stop: false },
    { revision: 0, stop: true },
    { revision: 1, stop: true },
  ])('persists plan revision $revision before displaying it, with stop during persistence: $stop', async ({ revision, stop }) => {
    const state = makeState();
    const port = createMemoryRunLog();
    const controller = new AbortController();
    let writeStarted = (): void => {};
    let releaseWrite = (): void => {};
    const started = new Promise<void>((resolve) => { writeStarted = resolve; });
    const released = new Promise<void>((resolve) => { releaseWrite = resolve; });
    let writes = 0;
    let decisions = 0;
    const visible: Promise<readonly unknown[]>[] = [];
    const session = createAgentSession({
      harness: createHarness({ state, ports: createAgentPorts() }),
      gateway: await mockGateway([]),
      decide: async () => decisions++ === 0 ? { action: 'edit', edits: [{ op: 'drop', index: 0 }] } : { action: 'cancel' },
      emit: (event) => {
        if (event.type === 'plan') visible.push(port.events('run_CARD'));
      },
      runLog: {
        projectId: 'p_CARD',
        newRunId: () => 'run_CARD',
        port: {
          ...port,
          append: async (runId, events, patch) => {
            if (events.some((event) => event.t === 'card.pending') && writes++ === revision) {
              writeStarted();
              await released;
            }
            await port.append(runId, events, patch);
          },
        },
      },
    });
    const pending = session.submitPlan('Add two notes.', {
      steps: [
        { tool: 'notes.append', params: { doc: LANDING, text: 'First note.' }, expect: 'A first note is added.' },
        { tool: 'notes.append', params: { doc: LANDING, text: 'Second note.' }, expect: 'A second note is added.' },
      ],
    }, { signal: controller.signal });
    await started;
    try {
      expect(visible).toHaveLength(revision);
      expect(decisions).toBe(revision);
      if (stop) controller.abort();
    } finally {
      releaseWrite();
    }
    expect((await pending).status).toBe('cancelled');
    expect(visible).toHaveLength(stop ? revision : 2);
    expect(decisions).toBe(stop ? revision : 2);
    for (const [index, rows] of visible.entries()) {
      expect(summarizeRun(await rows, (id) => state.documents.get(id)?.revision)).toMatchObject({
        intent: 'Add two notes.', applied: 0, total: 2 - index, resumable: true,
      });
    }
    expect((await port.events('run_CARD') as RunEvent[]).some((event) => event.t === 'step.applied')).toBe(false);
  });

  it('numbers and stamps events in the order they are given, one append each', async () => {
    const port = createMemoryRunLog();
    await port.create(newRunRecord('run_W', { projectId: 'p', intent: 'x', now: 1 }));
    const writer = createRunWriter({ port, runId: 'run_W', nextSeq: 0, clock: () => 77 });
    expect(await Promise.all([writer.append(start), writer.append(user), writer.append(card, { status: 'awaiting-approval' })])).toEqual([true, true, true]);
    const stored = (await port.events('run_W')) as RunEvent[];
    expect(stored.map((event) => [event.seq, event.t, event.at])).toEqual([
      [0, 'turn.start', 77],
      [1, 'messages', 77],
      [2, 'card.pending', 77],
    ]);
    expect((await port.open('p'))[0]?.status).toBe('awaiting-approval');
  });

  it('keeps the run going when an append fails: it says so once, marks the run as unable to resume, and writes nothing more', async () => {
    const port = createMemoryRunLog();
    await port.create(newRunRecord('run_F', { projectId: 'p', intent: 'x', now: 1 }));
    const notices: string[] = [];
    const writer = createRunWriter({ port, runId: 'run_F', nextSeq: 0, onNotice: (message) => notices.push(message) });
    await writer.append(start);
    port.failNextAppend();
    expect(await writer.append(user)).toBe(false);
    expect(await writer.append(card)).toBe(false);
    expect(writer.broken).toBe(true);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain(NOT_LOGGED_NOTICE);
    expect(notices[0]).toContain('the store refused the append');
    expect((await port.events('run_F')).length).toBe(1);
    expect((await port.open('p'))[0]).toMatchObject({ cannotResume: true });
  });

  it.each([false, true])('stores a numbered batch in one transaction, with no partial batch on failure: %s', async (fail) => {
    const port = createMemoryRunLog();
    await port.create(newRunRecord('run_BATCH', { projectId: 'p', intent: 'x', now: 1 }));
    const sizes: number[] = [];
    const writer = createRunWriter({ port: { ...port, append: async (id, events, patch) => {
      sizes.push(events.length);
      await port.append(id, events, patch);
    } }, runId: 'run_BATCH', nextSeq: 0, clock: () => 77 });
    await writer.append(start);
    if (fail) port.failNextAppend();
    expect(await writer.append([user, card], { status: 'awaiting-approval' })).toBe(!fail);
    expect(sizes).toEqual([1, 2]);
    const stored = await port.events('run_BATCH') as RunEvent[];
    expect(stored.map((event) => [event.seq, event.t, event.at])).toEqual(fail ? [[0, 'turn.start', 77]] : [[0, 'turn.start', 77], [1, 'messages', 77], [2, 'card.pending', 77]]);
    if (fail) expect((await port.open('p'))[0]?.cannotResume).toBe(true);
  });

  it('carries the cause of a failure that is not an append, once', () => {
    const notices: string[] = [];
    const writer = createRunWriter({ port: createMemoryRunLog(), runId: 'run_G', nextSeq: 0, onNotice: (message) => notices.push(message) });
    writer.fail('no space');
    writer.fail(new Error('again'));
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('no space');
    const bare: string[] = [];
    createRunWriter({ port: createMemoryRunLog(), runId: 'run_H', nextSeq: 0, onNotice: (message) => bare.push(message) }).fail();
    expect(bare).toEqual([NOT_LOGGED_NOTICE]);
  });
});

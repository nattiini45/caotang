/**
 * Agent-callable macros (extensibility.md §10): a macro the writer reviewed is a deferred registry row `macro.<slug>` that tool.search
 * finds and the planner may load, and calling it expands, preflights and runs exactly like the plan it expands to. A macro the writer
 * has not reviewed — or one edited since the review — is not listed, not found and not callable, and the refusal is the same one a
 * tool that does not exist gets.
 */

import type { ProjectMacro } from '@caotang/bus';
import { describe, expect, it } from 'vitest';

import { expandMacro, macroEntry, macroPin } from '../src/index.js';
import { plannerTools } from '../src/agent/protocol.js';
import { CHAPTER_ONE, callId, makeHarness, makeState, run, snapshotOf } from './fixtures.js';

const PARAMS = {
  kind: 'object' as const,
  description: 'The macro params.',
  properties: {
    chapter: { kind: 'string' as const, description: 'The chapter or scene.' },
    status: { kind: 'enum' as const, description: 'The status.', values: ['draft', 'revised', 'final'], default: 'revised' },
  },
  required: ['chapter'],
};

function macro(overrides: Partial<ProjectMacro> = {}): ProjectMacro {
  return structuredClone({
    id: 'm_7K2QX9M4A1',
    slug: 'revise-chapter',
    name: 'Revise chapter',
    description: 'Marks a chapter revised and notes it.',
    params: PARAMS,
    steps: [
      { tool: 'meta.set', params: { targets: [{ $param: 'chapter' }], status: { $param: 'status' } }, expect: 'The chapter is marked.' },
      { tool: 'notes.append', params: { doc: { $param: 'chapter' }, text: 'Revised.' }, expect: 'A note is added.' },
    ],
    ...overrides,
  }) as ProjectMacro;
}

/** A harness whose project holds `macros`, with the trust callback the app wires. `trusted` is the set of reviewed pins, live. */
function harnessWith(macros: readonly ProjectMacro[], trusted: Map<string, string>, state = makeState()) {
  state.manifest.macros = [...macros];
  const harness = makeHarness(
    {
      macros: { reviewedPin: (slug) => trusted.get(slug) },
    },
    state,
  );
  return { harness, state };
}

function trustedPinOf(item: ProjectMacro): Map<string, string> {
  return new Map([[item.slug, macroPin(item)]]);
}

describe('macroEntry', () => {
  it('builds a deferred extension row named macro.<slug>, with the derived risk and the macro’s own params', () => {
    const entry = macroEntry(macro());
    expect(entry).toBeDefined();
    expect(entry?.kind).toBe('macro');
    expect(entry?.meta.name).toBe('macro.revise-chapter');
    expect(entry?.meta.surface).toBe('extension');
    expect(entry?.meta.load).toBe('deferred');
    expect(entry?.meta.risk).toBe('write-auto');
    expect(entry?.params.required).toEqual(['chapter']);
  });

  it('is undefined for a macro that does not fit the registry, so a stale row is never registered', () => {
    expect(macroEntry(macro({ steps: [{ tool: 'book.delete', params: {}, expect: 'x' }] }))).toBeUndefined();
  });

  it('derives read risk for a read-only macro and write-confirm for one with a confirm step', () => {
    const reads = macro({ slug: 'count-words', steps: [{ tool: 'project.overview', params: {}, expect: 'x' }] });
    expect(macroEntry(reads)?.meta.risk).toBe('read');
    const confirm = macro({ steps: [{ tool: 'doc.import', params: { parent: CHAPTER_ONE, title: { $param: 'chapter' }, body: 'x' }, expect: 'x' }] });
    expect(macroEntry(confirm)?.meta.risk).toBe('write-confirm');
  });
});

describe('the pin a review approves', () => {
  it('is stable over key order and changes with any byte of the macro', () => {
    const one = macroPin(macro());
    expect(one).toMatch(/^[0-9a-f]{64}$/);
    expect(macroPin(macro())).toBe(one);
    expect(macroPin(macro({ description: 'Edited elsewhere.' }))).not.toBe(one);
    expect(macroPin(macro({ steps: [...macro().steps, { tool: 'project.overview', params: {}, expect: 'x' }] }))).not.toBe(one);
  });
});

describe('an unreviewed macro', () => {
  it('is not in the tools list, not found by tool.search, and not callable — with the answer a tool that does not exist gets', () => {
    const item = macro();
    const { harness } = harnessWith([item], new Map());
    expect(harness.tools().map((tool) => tool.name)).not.toContain('macro.revise-chapter');
    expect(plannerTools(harness.tools(), { all: true }).map((tool) => tool.name)).not.toContain('macro.revise-chapter');
    const found = run(harness, 'tool.search', { query: 'revise chapter macro' });
    expect(found.ok && JSON.stringify(found.value.data)).not.toContain('macro.revise-chapter');
    const called = run(harness, 'macro.revise-chapter', { chapter: 'The Landing' }, { permission: { approvedPlan: true } });
    expect(called.ok).toBe(false);
    if (!called.ok) expect(called.error.code).toBe('not-found');
  });

  it('stays uncallable when only the pin is wrong, as an edit outside Caotang leaves it', () => {
    const item = macro();
    const { harness } = harnessWith([item], new Map([[item.slug, 'f'.repeat(64)]]));
    expect(harness.tools().map((tool) => tool.name)).not.toContain('macro.revise-chapter');
    const called = run(harness, 'macro.revise-chapter', { chapter: 'The Landing' }, { permission: { approvedPlan: true } });
    expect(called.ok).toBe(false);
  });
});

describe('a reviewed macro', () => {
  it('is listed, found by tool.search and loadable for the planner', () => {
    const item = macro();
    const { harness } = harnessWith([item], trustedPinOf(item));
    expect(harness.tools().map((tool) => tool.name)).toContain('macro.revise-chapter');
    const found = run(harness, 'tool.search', { query: 'revise chapter macro' });
    expect(found.ok && JSON.stringify(found.value.data)).toContain('macro.revise-chapter');
    harness.preload('turn-pre', ['macro.revise-chapter']);
    expect(harness.loadedNativeTools().map((tool) => tool.name)).toContain('macro.revise-chapter');
  });

  it('runs as the expanded plan: same effect, same undo group entries and same log as the plan submitted directly', () => {
    const item = macro();
    const given = { chapter: 'The Landing', status: 'final' };
    const outcomes = ['macro', 'direct'].map((way) => {
      const state = makeState();
      const { harness } = harnessWith([item], trustedPinOf(item), state);
      const turnId = 'turn-macro';
      if (way === 'macro') {
        const outcome = run(harness, 'macro.revise-chapter', given, { turnId, permission: { approvedPlan: true } });
        expect(outcome.ok).toBe(true);
      } else {
        const plan = expandMacro(item, given);
        if (!plan.ok) throw new Error(plan.error.message);
        const result = harness.executePlan(plan.value, { turnId, callId: callId('plan') });
        expect(result.ok && result.value.status).toBe('applied');
      }
      harness.endTurn(turnId);
      const groups = harness.log.entries().filter((row) => row.undoGroupId !== undefined).map((row) => row.undoGroupId);
      const group = groups[0] === undefined ? undefined : harness.undo.group(groups[0]);
      return {
        snapshot: JSON.stringify([state.manifest.tree, [...state.documents.entries()]]),
        entries: group?.entries.map((entry) => entry.name),
        log: harness.log.entries().map((row) => row.command),
      };
    });
    expect(outcomes[0]?.entries?.length).toBeGreaterThan(1);
    expect(outcomes[0]?.entries).toEqual(outcomes[1]?.entries);
    expect(outcomes[0]?.log).toEqual(outcomes[1]?.log);
    expect(outcomes[0]?.snapshot).toBe(outcomes[1]?.snapshot);
  });

  it('answers the model with what ran: the macro’s name, each step and its effect', () => {
    const item = macro();
    const { harness } = harnessWith([item], trustedPinOf(item));
    const outcome = run(harness, 'macro.revise-chapter', { chapter: 'The Landing' }, { permission: { approvedPlan: true } });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.value.summary).toContain('Revise chapter');
      expect(JSON.stringify(outcome.value.data)).toContain('meta.set');
    }
  });

  it('runs a read-only macro with no approval at all, as a read runs', () => {
    const reads = macro({ slug: 'count-words', steps: [{ tool: 'project.overview', params: {}, expect: 'x' }] });
    const { harness } = harnessWith([reads], trustedPinOf(reads));
    const outcome = run(harness, 'macro.count-words', { chapter: 'x' });
    expect(outcome.ok).toBe(true);
  });

  it('holds a write-confirm macro to the confirm gate, exactly like a write-confirm tool', () => {
    const confirm = macro({ steps: [{ tool: 'doc.import', params: { parent: CHAPTER_ONE, title: { $param: 'chapter' }, body: 'x' }, expect: 'x' }] });
    const { harness, state } = harnessWith([confirm], trustedPinOf(confirm));
    const before = snapshotOf(state);
    const bare = run(harness, 'macro.revise-chapter', { chapter: 'The Landing' });
    expect(bare.ok).toBe(false);
    if (!bare.ok) expect(bare.error.code).toBe('permission-denied');
    expect(snapshotOf(state)).toBe(before);
    const granted = run(harness, 'macro.revise-chapter', { chapter: 'The Landing' }, { permission: { confirmed: true } });
    expect(granted.ok).toBe(true);
  });

  it('writes nothing when a step is refused in the preflight, as the plan run refuses', () => {
    const item = macro();
    const { harness, state } = harnessWith([item], trustedPinOf(item));
    const before = snapshotOf(state);
    const outcome = run(harness, 'macro.revise-chapter', { chapter: 'A chapter nobody wrote' }, { permission: { approvedPlan: true } });
    expect(outcome.ok).toBe(false);
    expect(snapshotOf(state)).toBe(before);
  });

  it('is refused when the macro left the project after the harness was built, and when an edit makes it unreviewed again', () => {
    const item = macro();
    const trusted = trustedPinOf(item);
    const { harness, state } = harnessWith([item], trusted);
    state.manifest.macros = [];
    const gone = run(harness, 'macro.revise-chapter', { chapter: 'The Landing' }, { permission: { approvedPlan: true } });
    expect(gone.ok).toBe(false);

    const edited = macro({ description: 'Edited in another editor.' });
    state.manifest.macros = [edited];
    const stale = run(harness, 'macro.revise-chapter', { chapter: 'The Landing' }, { permission: { approvedPlan: true } });
    expect(stale.ok).toBe(false);
    // The edit is trusted again only when the writer reviews the new bytes: the new pin, not the old one.
    trusted.set(edited.slug, macroPin(edited));
    const again = run(harness, 'macro.revise-chapter', { chapter: 'The Landing' }, { permission: { approvedPlan: true } });
    expect(again.ok).toBe(true);
  });

  it('never composes a macro inside a macro, even indirectly', () => {
    expect(macroEntry(macro({ steps: [{ tool: 'macro.revise-chapter', params: {}, expect: 'x' }] }))).toBeUndefined();
  });
});

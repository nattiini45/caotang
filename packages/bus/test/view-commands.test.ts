/**
 * The two binder/corkboard view commands — `view.setExpanded` and
 * `view.setCorkboardScope`, the binder's expansion overrides and the corkboard's
 * container.
 *
 * They follow the three original view commands' rules exactly: shape-only
 * validation, `mutates: 'view'`, no undo, an activity-log row with no `affected`
 * list, and nothing persisted. These tests pin those rules for the two new names
 * one by one, so a regression in either is named by the test that fails.
 */

import { describe, expect, it } from 'vitest';

import {
  COMMAND_REGISTRY,
  createViewState,
  isViewState,
  lookupCommand,
  type CommandName,
  type ViewState,
} from '../src/index.js';
import { createTestBus, okValue, refusalOf } from '../src/testing.js';
import { CHAPTER_ONE, MANUSCRIPT, THE_LANDING, UNKNOWN_ID, makeSnapshot } from './fixtures.js';

/** A bus over the shipped pieces, with the view state held where the test can read it. */
function bus(view: ViewState = createViewState()) {
  return createTestBus(COMMAND_REGISTRY, { name: 'project state, never handed to a view command' }, { read: () => makeSnapshot(), view });
}

function validate(name: CommandName, params: unknown) {
  const registration = lookupCommand(name);
  if (!registration.ok) throw new Error(`no registration for ${name}`);
  return registration.value.descriptor.validate(params, makeSnapshot());
}

/** What a refusal must say: `message` and `hint` are substrings. */
interface Expected {
  readonly code?: string;
  readonly message?: string;
  readonly hint?: string;
  readonly target?: string;
}

describe('the two view commands', () => {
  const NAMES = ['view.setExpanded', 'view.setCorkboardScope'] as const;

  it.each(NAMES)('%s is declared as a view command, granted as a read, and never undo-registered', (name) => {
    const { descriptor } = COMMAND_REGISTRY[name];
    expect(descriptor.mutates).toBe('view');
    expect(descriptor.agentRisk).toBe('read');
    expect(descriptor.undo).toBe('none');
  });

  it.each<[string, CommandName, unknown, Expected]>([
    [
      'refuses a non-boolean expanded and says what it wanted',
      'view.setExpanded',
      { nodeId: CHAPTER_ONE, expanded: 'yes' },
      { code: 'invalid-params', message: 'params.expanded must be a boolean', target: 'expanded' },
    ],
    [
      'refuses a missing expanded, not a silent false',
      'view.setExpanded',
      { nodeId: CHAPTER_ONE },
      { code: 'invalid-params', message: 'params.expanded must be a boolean' },
    ],
    [
      'refuses a blank node id with a hint, never a silent expansion of nothing',
      'view.setExpanded',
      { nodeId: '   ', expanded: true },
      { code: 'invalid-params', message: 'must not be blank', hint: 'folder to expand or collapse' },
    ],
    [
      'refuses a key it does not declare and names the accepted set',
      'view.setExpanded',
      { nodeId: CHAPTER_ONE, expanded: true, order: 3 },
      { code: 'invalid-params', message: '"order"', hint: 'accepts only: nodeId, expanded' },
    ],
    [
      'refuses a blank string, which names nothing',
      'view.setCorkboardScope',
      { nodeId: '' },
      { message: 'must not be blank', hint: 'or null to show the manuscript' },
    ],
    [
      'refuses a missing nodeId rather than reading absence as null',
      'view.setCorkboardScope',
      {},
      { code: 'invalid-params', message: 'params.nodeId must be a string' },
    ],
    ['refuses a number, and names the key', 'view.setCorkboardScope', { nodeId: 3 }, { code: 'invalid-params', target: 'nodeId' }],
    [
      'refuses a key it does not declare',
      'view.setCorkboardScope',
      { nodeId: null, expanded: true },
      { message: '"expanded"', hint: 'accepts only: nodeId' },
    ],
  ])('%s (%s)', (_, name, params, expected) => {
    const error = refusalOf(validate(name, params));
    if (expected.code !== undefined) expect(error.code).toBe(expected.code);
    if (expected.message !== undefined) expect(error.message).toContain(expected.message);
    if (expected.hint !== undefined) expect(error.correctiveHint).toContain(expected.hint);
    if (expected.target !== undefined) expect(error.target).toBe(expected.target);
  });
});

describe('view.setExpanded — the binder’s expansion override', () => {
  it('validates a folder id and a boolean, and nothing else', () => {
    expect(okValue(validate('view.setExpanded', { nodeId: CHAPTER_ONE, expanded: false }))).toEqual({ nodeId: CHAPTER_ONE, expanded: false });
  });

  it('does not check that the folder exists — a stale id is a stale flag, not a refusal', () => {
    expect(validate('view.setExpanded', { nodeId: UNKNOWN_ID, expanded: true }).ok).toBe(true);
  });

  it('writes the override, logs a view event with no affected list, and notifies once', () => {
    const h = bus();
    const result = h.send('view.setExpanded', { nodeId: CHAPTER_ONE, expanded: false });

    expect(result.ok).toBe(true);
    expect(h.view.expanded).toEqual({ [CHAPTER_ONE]: false });
    expect(h.undo.groups()).toEqual([]);
    expect(h.log.entries().map((entry) => entry.command)).toEqual(['view.setExpanded']);
    expect(h.log.entries()[0]?.affected).toEqual([]);
    expect(h.log.entries()[0]?.summary).toBe('collapsed a folder in the binder');
    expect(h.log.entries()[0]?.undoGroupId).toBeUndefined();
    expect(h.notified).toHaveLength(1);
  });

  it('keeps every other override when one folder changes', () => {
    const h = bus();
    h.send('view.setExpanded', { nodeId: CHAPTER_ONE, expanded: true });
    h.send('view.setExpanded', { nodeId: MANUSCRIPT, expanded: false });
    expect(h.view.expanded).toEqual({ [CHAPTER_ONE]: true, [MANUSCRIPT]: false });
  });

  it('an agent may issue it, because it is a read', () => {
    const result = bus().send('view.setExpanded', { nodeId: CHAPTER_ONE, expanded: true }, { issuedBy: 'agent', turnId: 't1' });
    expect(okValue(result).grant.risk).toBe('read');
  });
});

describe('view.setCorkboardScope — the container the corkboard shows', () => {
  it.each([CHAPTER_ONE, null])('accepts the container %s, null being the manuscript default', (nodeId) => {
    expect(validate('view.setCorkboardScope', { nodeId })).toEqual({ ok: true, value: { nodeId } });
  });

  it('sets the scope, clears it on null, and logs a digest with no affected list', () => {
    const h = bus();
    h.send('view.setCorkboardScope', { nodeId: CHAPTER_ONE });
    expect(h.view.corkboardScope).toBe(CHAPTER_ONE);
    expect(h.log.entries()[0]?.summary).toBe('showed a container on the corkboard');

    h.send('view.setCorkboardScope', { nodeId: null });
    expect(h.view.corkboardScope).toBeNull();
    expect(h.log.entries()[1]?.summary).toBe('showed the manuscript on the corkboard');
    expect(h.log.entries().every((entry) => entry.affected.length === 0)).toBe(true);
    expect(h.undo.groups()).toEqual([]);
    expect(h.notified).toHaveLength(2);
  });

  it('does not touch the selection, the expansion overrides or the active document', () => {
    const h = bus();
    h.view.selection = [THE_LANDING];
    h.view.activeDocId = THE_LANDING;
    h.send('view.setCorkboardScope', { nodeId: CHAPTER_ONE });
    expect(h.view.selection).toEqual([THE_LANDING]);
    expect(h.view.activeDocId).toBe(THE_LANDING);
    expect(h.view.expanded).toEqual({});
  });
});

describe('the view state carries the two new fields, and the guard checks them', () => {
  it('a fresh view state has no expansion overrides and the manuscript scope', () => {
    expect(createViewState()).toEqual({
      selection: [],
      activeDocId: null,
      scroll: {},
      expanded: {},
      corkboardScope: null,
    });
  });

  it('accepts the default, and rejects a state missing either new field', () => {
    expect(isViewState(createViewState())).toBe(true);
    const { expanded: _expanded, ...withoutExpanded } = createViewState();
    expect(isViewState(withoutExpanded)).toBe(false);
    const { corkboardScope: _scope, ...withoutScope } = createViewState();
    expect(isViewState(withoutScope)).toBe(false);
    expect(isViewState({ ...createViewState(), corkboardScope: 4 })).toBe(false);
  });
});

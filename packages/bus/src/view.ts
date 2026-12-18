/**
 * The `view.*` commands — [command-bus.md §2](docs/architecture/command-bus.md): their effect is ephemeral UI state the bus owns, so
 * they need no store, and `execute()` hands them `bus.view` because `mutates` is `'view'`. Nothing here is undoable (§2, §9), and the
 * pipeline registers nothing even for a descriptor that claims an undo (`test/pipeline.test.ts`).
 */

import type {
  CommandApply,
  ViewState,
  ViewSetActiveDocParams,
  ViewSetCorkboardScopeParams,
  ViewSetExpandedParams,
  ViewSetScrollParams,
  ViewSetSelectionParams,
} from './command.js';
import { ok } from './result.js';
import {
  describe,
  invalid,
  need,
  requireInteger,
  defineCommand,
  requireNonBlankString,
  requireStringArray,
} from './params.js';

/** A fresh view state. Nothing is persisted, so there is nothing to load. */
export function createViewState(): ViewState {
  return { selection: [], activeDocId: null, scroll: {}, expanded: {}, corkboardScope: null };
}

/** The shape check `execute()` runs before handing a view command its state, since `BusContext` is assembled by the app. */
export function isViewState(value: unknown): value is ViewState {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<ViewState>;
  return (
    Array.isArray(candidate.selection) &&
    (typeof candidate.activeDocId === 'string' || candidate.activeDocId === null) &&
    typeof candidate.scroll === 'object' &&
    candidate.scroll !== null &&
    typeof candidate.expanded === 'object' &&
    candidate.expanded !== null &&
    (typeof candidate.corkboardScope === 'string' || candidate.corkboardScope === null)
  );
}

/**
 * A view apply: `step` sets the state and returns the value it set with the digest's summary. It reports `affected: []`: a view apply
 * has no title to give (§8 wants titles, not ids, and the bus holds no project state), so the digest carries the fact.
 */
function viewApply<P>(step: (state: ViewState, params: P) => { readonly result: unknown; readonly summary: string }): CommandApply<P, ViewState> {
  return (state, params, context) => {
    const { result, summary } = step(state, params);
    context.report({ affected: [], summary });
    return result;
  };
}

export const viewSetSelectionApply = viewApply<ViewSetSelectionParams>((state, params) => {
  state.selection = [...params.nodeIds];
  return { result: { selection: state.selection }, summary: `selected ${countOf(state.selection.length, 'node')}` };
});

export const viewSetActiveDocApply = viewApply<ViewSetActiveDocParams>((state, params) => {
  state.activeDocId = params.docId;
  return { result: { activeDocId: state.activeDocId }, summary: 'switched the active document' };
});

export const viewSetScrollApply = viewApply<ViewSetScrollParams>((state, params) => {
  state.scroll = { ...state.scroll, [params.nodeId]: params.offset };
  return { result: { nodeId: params.nodeId, offset: params.offset }, summary: `scrolled to offset ${params.offset}` };
});

export const viewSetExpandedApply = viewApply<ViewSetExpandedParams>((state, params) => {
  state.expanded = { ...state.expanded, [params.nodeId]: params.expanded };
  return {
    result: { nodeId: params.nodeId, expanded: params.expanded },
    summary: `${params.expanded ? 'expanded' : 'collapsed'} a folder in the binder`,
  };
});

export const viewSetCorkboardScopeApply = viewApply<ViewSetCorkboardScopeParams>((state, params) => {
  state.corkboardScope = params.nodeId;
  return {
    result: { nodeId: params.nodeId },
    summary: params.nodeId === null ? 'showed the manuscript on the corkboard' : 'showed a container on the corkboard',
  };
});

/** "1 node" / "3 nodes" — for the digest, which is all a view event leaves behind. */
function countOf(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/**
 * The view commands validate shape only, never existence: a selection outlives a deleted node, and refusing to clear a stale one
 * would leave a selection the user cannot dismiss. §9 says "various"; these are the minimum shapes that make each name mean what it says.
 */
const VIEW_COMMAND = { mutates: 'view', agentRisk: 'read', undo: 'none' } as const;

export const viewSetSelection = defineCommand<ViewSetSelectionParams>('view.setSelection', {
  ...VIEW_COMMAND,
  params: ['nodeIds'],
  validate: (p) => {
    const nodeIds = need(requireStringArray(p, 'nodeIds'));
    return ok({ nodeIds });
  },
});

export const viewSetActiveDoc = defineCommand<ViewSetActiveDocParams>('view.setActiveDoc', {
  ...VIEW_COMMAND,
  params: ['docId'],
  validate: (p) => {
    // Blank after trim, not only empty: three spaces name no document either.
    const docId = need(requireNonBlankString(p, 'docId', {
      blankHint: 'pass the id of the document to focus',
    }));
    return ok({ docId });
  },
});

export const viewSetScroll = defineCommand<ViewSetScrollParams>('view.setScroll', {
  ...VIEW_COMMAND,
  params: ['nodeId', 'offset'],
  validate: (p) => {
    // A blank id would write a junk key into the scroll map.
    const nodeId = need(requireNonBlankString(p, 'nodeId', {
      blankHint: 'pass the id of the node being scrolled',
    }));
    const offset = need(requireInteger(p, 'offset', { min: 0 }));
    return ok({ nodeId, offset });
  },
});

// A deleted folder's flag is stale, not refused; the binder ignores it at render time.
export const viewSetExpanded = defineCommand<ViewSetExpandedParams>('view.setExpanded', {
  ...VIEW_COMMAND,
  params: ['nodeId', 'expanded'],
  validate: (p) => {
    const nodeId = need(requireNonBlankString(p, 'nodeId', {
      blankHint: 'pass the id of the folder to expand or collapse',
    }));
    const expanded = p['expanded'];
    if (typeof expanded !== 'boolean') {
      return invalid(
        `params.expanded must be a boolean, got ${describe(expanded)}`,
        'pass expanded as true or false',
        'expanded',
      );
    }
    return ok({ nodeId, expanded });
  },
});

export const viewSetCorkboardScope = defineCommand<ViewSetCorkboardScopeParams>('view.setCorkboardScope', {
  ...VIEW_COMMAND,
  params: ['nodeId'],
  validate: (p) => {
    // `null` (back to the manuscript) is read before the string rule that would refuse it.
    if (p['nodeId'] === null) return ok({ nodeId: null });
    const nodeId = need(requireNonBlankString(p, 'nodeId', {
      blankHint: 'pass the id of a container to show, or null to show the manuscript',
    }));
    return ok({ nodeId });
  },
});

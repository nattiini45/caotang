/**
 * The `view.*` commands — [command-bus.md §2](docs/architecture/command-bus.md): their effect is ephemeral UI state the bus owns, so
 * they need no store, and `execute()` hands them `bus.view` because `mutates` is `'view'`. Nothing here is undoable (§2, §9), and the
 * pipeline registers nothing even for a descriptor that claims an undo (`test/pipeline.test.ts`).
 */

import type {
  CommandApply,
  CommandDescriptor,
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
  refusing,
  requireDeclaredParams,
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
 * The applies. Each returns the value it set and reports `affected: []`: a view apply has no title to give (§8 wants titles, not ids,
 * and the bus holds no project state), so the digest carries the fact.
 */
export const viewSetSelectionApply: CommandApply<ViewSetSelectionParams, ViewState> = (
  state,
  params,
  context,
) => {
  state.selection = [...params.nodeIds];
  context.report({ affected: [], summary: `selected ${countOf(state.selection.length, 'node')}` });
  return { selection: state.selection };
};

export const viewSetActiveDocApply: CommandApply<ViewSetActiveDocParams, ViewState> = (
  state,
  params,
  context,
) => {
  state.activeDocId = params.docId;
  context.report({ affected: [], summary: 'switched the active document' });
  return { activeDocId: state.activeDocId };
};

export const viewSetScrollApply: CommandApply<ViewSetScrollParams, ViewState> = (
  state,
  params,
  context,
) => {
  state.scroll = { ...state.scroll, [params.nodeId]: params.offset };
  context.report({ affected: [], summary: `scrolled to offset ${params.offset}` });
  return { nodeId: params.nodeId, offset: params.offset };
};

export const viewSetExpandedApply: CommandApply<ViewSetExpandedParams, ViewState> = (
  state,
  params,
  context,
) => {
  state.expanded = { ...state.expanded, [params.nodeId]: params.expanded };
  context.report({
    affected: [],
    summary: `${params.expanded ? 'expanded' : 'collapsed'} a folder in the binder`,
  });
  return { nodeId: params.nodeId, expanded: params.expanded };
};

export const viewSetCorkboardScopeApply: CommandApply<ViewSetCorkboardScopeParams, ViewState> = (
  state,
  params,
  context,
) => {
  state.corkboardScope = params.nodeId;
  context.report({
    affected: [],
    summary: params.nodeId === null ? 'showed the manuscript on the corkboard' : 'showed a container on the corkboard',
  });
  return { nodeId: params.nodeId };
};

/** "1 node" / "3 nodes" — for the digest, which is all a view event leaves behind. */
function countOf(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/**
 * The view commands validate shape only, never existence: a selection outlives a deleted node, and refusing to clear a stale one
 * would leave a selection the user cannot dismiss. §9 says "various"; these are the minimum shapes that make each name mean what it says.
 */
const VIEW_COMMAND = { mutates: 'view', agentRisk: 'read', undo: 'none' } as const;

export const viewSetSelection: CommandDescriptor<ViewSetSelectionParams> = {
  ...VIEW_COMMAND,
  validate: refusing((params) => {
    const p = need(requireDeclaredParams('view.setSelection', params));
    const nodeIds = need(requireStringArray(p, 'nodeIds'));
    return ok({ nodeIds });
  }),
};

export const viewSetActiveDoc: CommandDescriptor<ViewSetActiveDocParams> = {
  ...VIEW_COMMAND,
  validate: refusing((params) => {
    const p = need(requireDeclaredParams('view.setActiveDoc', params));
    // Blank after trim, not only empty: three spaces name no document either.
    const docId = need(requireNonBlankString(p, 'docId', {
      blankHint: 'pass the id of the document to focus',
    }));
    return ok({ docId });
  }),
};

export const viewSetScroll: CommandDescriptor<ViewSetScrollParams> = {
  ...VIEW_COMMAND,
  validate: refusing((params) => {
    const p = need(requireDeclaredParams('view.setScroll', params));
    // A blank id would write a junk key into the scroll map.
    const nodeId = need(requireNonBlankString(p, 'nodeId', {
      blankHint: 'pass the id of the node being scrolled',
    }));
    const offset = need(requireInteger(p, 'offset', { min: 0 }));
    return ok({ nodeId, offset });
  }),
};

// A deleted folder's flag is stale, not refused; the binder ignores it at render time.
export const viewSetExpanded: CommandDescriptor<ViewSetExpandedParams> = {
  ...VIEW_COMMAND,
  validate: refusing((params) => {
    const p = need(requireDeclaredParams('view.setExpanded', params));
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
  }),
};

export const viewSetCorkboardScope: CommandDescriptor<ViewSetCorkboardScopeParams> = {
  ...VIEW_COMMAND,
  validate: refusing<ViewSetCorkboardScopeParams>((params) => {
    const p = need(requireDeclaredParams('view.setCorkboardScope', params));
    // `null` (back to the manuscript) is read before the string rule that would refuse it.
    if (p['nodeId'] === null) return ok({ nodeId: null });
    const nodeId = need(requireNonBlankString(p, 'nodeId', {
      blankHint: 'pass the id of a container to show, or null to show the manuscript',
    }));
    return ok({ nodeId });
  }),
};

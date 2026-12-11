/**
 * A goal run's write scope (agent-harness §7.2): which binder nodes it may write, the rules that refuse a write outside them before it
 * is drafted, and the writes a finished turn applied outside them anyway.
 */

import type { ProjectState, TreeNode } from '@caotang/store';

import { metadataFor } from '../metadata.js';
import { NO_RULES, type RulesProvider, type SourcedRule } from '../rules.js';
import type { TurnReport } from './events.js';

/** Which binder nodes a run may write: the whole project, or the named documents and everything under the named folders. */
export type WriteScope = { readonly mode: 'full' } | { readonly mode: 'doc'; readonly docIds: readonly string[] };

/** The nodes a write scope covers: the named nodes and everything under them. `undefined` is the whole project. */
export function writableNodes(scope: WriteScope, tree: readonly TreeNode[]): ReadonlySet<string> | undefined {
  if (scope.mode === 'full') return undefined;
  const children = new Map<string, string[]>();
  for (const node of tree) {
    if (node.parentId === null) continue;
    const list = children.get(node.parentId);
    if (list === undefined) children.set(node.parentId, [node.id]);
    else list.push(node.id);
  }
  const known = new Set(tree.map((node) => node.id));
  const out = new Set<string>();
  const queue = scope.docIds.filter((id) => known.has(id));
  for (let at = 0; at < queue.length; at += 1) {
    const id = queue[at] as string;
    if (out.has(id)) continue;
    out.add(id);
    queue.push(...(children.get(id) ?? []));
  }
  return out;
}

const SCOPE_NOTE = 'outside the write scope of the goal run';

/**
 * The rules that keep a goal run inside its write scope, in the rules' own terms: a write-deny on every subtree that holds no node of the
 * scope. They join the session's rules (`goalRules`), so the harness refuses an out-of-scope write at the preflight, before it is drafted or
 * carded, as it refuses any rule's. A folder that only contains the scope is not denied itself (a subtree rule covers the whole subtree),
 * so a write to such a folder is caught after the turn by `scopeBreaches`.
 */
export function writeScopeRules(scope: WriteScope, state: Pick<ProjectState, 'manifest'>): readonly SourcedRule[] {
  const tree = state.manifest.tree;
  const allowed = writableNodes(scope, tree);
  if (allowed === undefined) return [];
  const byId = new Map(tree.map((node) => [node.id, node]));
  const holds = new Set(allowed);
  for (const id of allowed) {
    for (let parent = byId.get(id)?.parentId; parent !== null && parent !== undefined && !holds.has(parent); parent = byId.get(parent)?.parentId) holds.add(parent);
  }
  const rules: SourcedRule[] = [];
  const visit = (parentId: string): void => {
    for (const node of tree) {
      if (node.parentId !== parentId || allowed.has(node.id)) continue;
      if (holds.has(node.id)) visit(node.id);
      else rules.push({ effect: 'deny', tool: '*', access: 'write', scope: { subtree: node.id }, note: SCOPE_NOTE, source: 'session' });
    }
  };
  const root = tree.find((node) => node.parentId === null);
  if (root !== undefined) visit(root.id);
  return rules;
}

/** The session's rules with a goal's write scope added, read at each call so a node added mid-run is inside or outside the scope as it lands. */
export function goalRules(base: RulesProvider | undefined, scope: WriteScope, state: ProjectState): RulesProvider {
  return () => {
    const set = base?.() ?? NO_RULES;
    const extra = writeScopeRules(scope, state);
    return extra.length === 0 ? set : { ...set, rules: [...set.rules, ...extra] };
  };
}

/**
 * The writes a finished turn applied outside the write scope, one sentence each. A call's nodes are worked out against the tree as it was
 * before the turn (`before`), so a rename the turn made does not hide its own target. A write whose nodes cannot be worked out is a breach:
 * a scope that cannot be checked is not taken to allow it. A write that names no binder node (an export, a vocabulary or filter change) is not judged; a codex write is judged by the documents it attaches to.
 */
export function scopeBreaches(report: TurnReport, state: ProjectState, before: readonly TreeNode[], scope: WriteScope): readonly string[] {
  const allowed = writableNodes(scope, before);
  if (allowed === undefined) return [];
  const view: ProjectState = { ...state, manifest: { ...state.manifest, tree: [...before] } };
  const out: string[] = [];
  // An external tool is not in the registry, so no document of it can be worked out. One that ran under a card was not a trusted read
  // (extensibility §4 rule 2: only a read the writer trusts runs without asking), so it is taken for a write. A plan card lists every
  // step, reads included, so only the cards that carry the call itself count (a one-step confirm card, which an external write always
  // gets, even inside a plan); a declined card means the call did not run under it.
  const carded = new Set(report.cards.filter((card) => card.kind !== 'plan' && card.decision !== 'cancelled').flatMap((card) => card.tools));
  for (const entry of report.trace) {
    if (entry.outcome !== 'ok') continue;
    const meta = metadataFor(entry.tool);
    if (meta === undefined) {
      if (carded.has(entry.tool)) out.push(`${entry.tool}: its documents could not be worked out`);
      continue;
    }
    if (meta.risk === 'read' || meta.risk === 'meta') continue;
    const targets = meta.targets;
    if (targets === 'project') continue;
    const worked = targets(entry.params, view);
    if (!worked.ok) {
      out.push(`${entry.tool}: its documents could not be worked out`);
      continue;
    }
    const outside = worked.value.writes.find((id) => !allowed.has(id));
    if (outside !== undefined) out.push(`${entry.tool}: ${before.find((node) => node.id === outside)?.title ?? outside}`);
  }
  return out;
}

/**
 * The binder's node applies — [command-bus.md §5 and §9](../../../docs/architecture/command-bus.md).
 *
 * `binder.move`, `binder.rename`, `binder.setSynopsis`, `binder.setMeta`, `binder.setPublish` and `binder.create` are
 * `inverse`: each computes its inverse from the values it observed, not the values it was handed, so an idempotent
 * instruction inverts to an equally inert command. `notes.set` and `notes.append` are `compensable`: the artifact is the
 * whole prior notes string.
 *
 * The one thing an exact inverse cannot restore: a `binder.setMeta` patch that both removes and re-adds one keyword
 * leaves it at the end of the list. `MetaPatch` has no position field, so the undo restores the set, not the order.
 */

import {
  PUBLISH_FIELD_NAMES,
  type ApplyContext,
  type BinderCreateParams,
  type BinderMoveParams,
  type BinderRenameParams,
  type BinderSetMetaParams,
  type BinderSetPublishParams,
  type BinderSetSynopsisParams,
  type MetaPatch,
  type NotesAppendParams,
  type NotesSetParams,
} from '@caotang/bus';

import {
  agentWriteSummary,
  countOf,
  inverseCommand,
  inverseWith,
  nodeTitle,
  requireNode,
  stampContent,
  stampFor,
  type ApplyMap,
  type CommandClock,
  type ProjectApply,
  type RestoreTable,
} from './apply-support.js';
import { createBinderNode } from './commands-media.js';
import { moveNode, siblingIndex, siblingOrderAt } from './state.js';
import type { TreeNode } from './manifest.js';

/**
 * The fields an agent's metadata write changed, named as the writer knows them: status, label, keywords. A write that
 * touched only keywords, or that changed nothing, is about the keywords.
 */
function agentMetaFields(status: boolean, label: boolean, keywords: boolean): string {
  const fields = [...(status ? ['status'] : []), ...(label ? ['label'] : []), ...(keywords ? ['keywords'] : [])];
  const last = fields.pop();
  if (last === undefined) return 'keywords';
  return fields.length === 0 ? last : `${fields.join(', ')} and ${last}`;
}

/**
 * `notes.append`'s divider line — agent-harness §3 row 6 (`— agent, <date>`), the `YYYY-MM-DD` of the clock seam's
 * reading. The UI renders it as a separator (ui-modules §2); the store writes it literally.
 */
function dividerLine(at: number): string {
  return `— agent, ${new Date(at).toISOString().slice(0, 10)}`;
}

/** The node's own report for a field write: the node, and the summary in the writer's or the agent's words. */
function reportNode(context: ApplyContext, node: TreeNode, agentWords: string, ownWords: string): void {
  context.report({ affected: [{ nodeId: node.id, title: node.title }], summary: agentWriteSummary(context, agentWords, ownWords) });
}

/** "set status, label on …", or "left … unchanged" when the dispatch wrote no value. */
function wroteWords(written: readonly string[], title: string): string {
  return written.length > 0 ? `set ${written.join(', ')} on "${title}"` : `left "${title}" unchanged`;
}

export function binderApplies(clock: CommandClock, restore: RestoreTable): ApplyMap {
  /**
   * The inverse a patch command registers. Only a dispatch that wrote something stamps, so only its inverse carries the
   * stamp to restore; a field-less inverse is refused by the bus as a changes-nothing request, and its undo is a no-op.
   */
  function registerPatchInverse<P extends Record<string, unknown>>(
    context: ApplyContext,
    name: 'binder.setMeta' | 'binder.setPublish',
    params: P,
    wrote: boolean,
    previousStamp: string | undefined,
  ): void {
    context.undo.inverse(
      wrote ? inverseWith(name, params, clock, restore, { updatedAt: previousStamp }) : inverseCommand(name, params, clock),
    );
  }

  const binderMove: ProjectApply<BinderMoveParams> = (state, params, context) => {
    const node = requireNode(state, params.nodeId);
    if (node.parentId === null) {
      throw new Error(`node "${node.id}" has no parent, so the position to restore it to cannot be read`);
    }
    // Both titles are read before the move: the row is about the tree as it was.
    const title = node.title;
    const parentTitle = nodeTitle(state, params.newParentId);
    // A position, not an order: §2's gap-encoding means no arithmetic on `order` survives a move.
    const from = { parentId: node.parentId, index: siblingIndex(state, node.parentId, node.id) };
    moveNode(state, params.nodeId, {
      parentId: params.newParentId,
      order: siblingOrderAt(state, params.newParentId, params.index, params.nodeId),
    });
    context.undo.inverse(
      inverseCommand('binder.move', { nodeId: params.nodeId, newParentId: from.parentId, index: from.index }, clock),
    );
    context.report({
      affected: [{ nodeId: params.nodeId, title }],
      summary: agentWriteSummary(context, `the agent’s move of “${title}”`, `moved "${title}" to position ${params.index} under "${parentTitle}"`),
    });
    return {
      nodeId: params.nodeId,
      from: { parentId: from.parentId, index: from.index },
      to: { parentId: params.newParentId, index: params.index },
    };
  };

  const binderRename: ProjectApply<BinderRenameParams> = (state, params, context) => {
    const node = requireNode(state, params.nodeId);
    const previousTitle = node.title;
    const previousStamp = node.updatedAt;
    node.title = params.title;
    stampFor(node, context.commandId, clock, restore, true);
    context.undo.inverse(
      inverseWith('binder.rename', { nodeId: params.nodeId, title: previousTitle }, clock, restore, { updatedAt: previousStamp }),
    );
    // The row names the new title: it records what this command did.
    reportNode(context, node, `the agent’s rename of “${previousTitle}” to “${params.title}”`, `renamed "${previousTitle}" to "${params.title}"`);
    return { nodeId: params.nodeId, title: params.title, previousTitle };
  };

  const binderSetSynopsis: ProjectApply<BinderSetSynopsisParams> = (state, params, context) => {
    const node = requireNode(state, params.nodeId);
    const previousSynopsis = node.synopsis;
    const previousStamp = node.updatedAt;
    node.synopsis = params.synopsis;
    stampFor(node, context.commandId, clock, restore, true);
    context.undo.inverse(
      inverseWith('binder.setSynopsis', { nodeId: params.nodeId, synopsis: previousSynopsis }, clock, restore, {
        updatedAt: previousStamp,
      }),
    );
    reportNode(context, node, `the agent’s synopsis for “${node.title}”`, `set the synopsis of "${node.title}"`);
    return { nodeId: params.nodeId, synopsis: params.synopsis, previousSynopsis };
  };

  const binderSetMeta: ProjectApply<BinderSetMetaParams> = (state, params, context) => {
    const node = requireNode(state, params.nodeId);
    const previousStamp = node.updatedAt;
    const previousStatus = node.status;
    const previousLabel = node.label;
    const previousKeywords = node.keywords;
    const previousStyle = node.style ?? null;
    const patch = params.patch;
    const inverse: MetaPatch = {};

    // `null` is "clear it" and absent is "no status", so the prior is compared and restored in that normalized form:
    // an inverse carrying `undefined` would normalize to an empty patch the bus refuses, leaving the stamp unrestored,
    // and comparing against the raw prior would count `undefined → null` as a write.
    const wroteStatus = patch.status !== undefined && patch.status !== (previousStatus ?? null);
    const wroteLabel = patch.label !== undefined && patch.label !== (previousLabel ?? null);
    // `normal` is the absence of a style (exporter.md §2), so setting it clears the field.
    const style = patch.style === 'normal' ? null : patch.style;
    const wroteStyle = style !== undefined && style !== previousStyle;
    const status = patch.status;
    const label = patch.label;
    if (status !== undefined && wroteStatus) {
      inverse.status = previousStatus ?? null;
      node.status = status;
    }
    if (label !== undefined && wroteLabel) {
      inverse.label = previousLabel ?? null;
      node.label = label;
    }
    if (style !== undefined && wroteStyle) {
      inverse.style = previousStyle;
      if (style === null) delete node.style;
      else node.style = style;
    }

    // The same rule as the bus's `resultingKeywords`, which validated this patch: remove first, case-insensitively, then
    // add what is still missing. The inverse is built from what the produced list actually changed.
    const removed = new Set((patch.keywords_remove ?? []).map((k) => k.toLowerCase()));
    const kept = node.keywords.filter((k) => !removed.has(k.toLowerCase()));
    const dropped = node.keywords.filter((k) => removed.has(k.toLowerCase()));
    const seen = new Set(kept.map((k) => k.toLowerCase()));
    const added: string[] = [];
    for (const keyword of patch.keywords_add ?? []) {
      const key = keyword.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        kept.push(keyword);
        added.push(keyword);
      }
    }
    if (patch.keywords_add !== undefined || patch.keywords_remove !== undefined) {
      node.keywords = kept;
    }

    // The list this dispatch produced, not the two halves of the patch: a remove and re-add leave it byte-identical.
    const keywordsChanged =
      node.keywords.length !== previousKeywords.length ||
      node.keywords.some((keyword, index) => keyword !== previousKeywords[index]);
    if (keywordsChanged) {
      if (dropped.length > 0) inverse.keywords_add = dropped;
      if (added.length > 0) inverse.keywords_remove = added;
    }

    // A dispatch that wrote no value touched no content (project-format §2), so it stamps nothing and remembers nothing;
    // an inverse of a forward that stamped still restores the stamp even when its replay changed nothing.
    const wroteSomething = wroteStatus || wroteLabel || wroteStyle || keywordsChanged;
    stampFor(node, context.commandId, clock, restore, wroteSomething);
    registerPatchInverse(context, 'binder.setMeta', { nodeId: params.nodeId, patch: inverse }, wroteSomething, previousStamp);

    // §8's digest names the fields this dispatch wrote, not the keys it was handed.
    const written: string[] = [];
    if (wroteStatus) written.push('status');
    if (wroteLabel) written.push('label');
    if (wroteStyle) written.push('style');
    if (keywordsChanged) {
      if (added.length > 0) written.push(countOf(added.length, 'keyword') + ' added');
      if (dropped.length > 0) written.push(countOf(dropped.length, 'keyword') + ' removed');
    }
    reportNode(
      context,
      node,
      `the agent’s ${agentMetaFields(patch.status !== undefined, patch.label !== undefined, keywordsChanged)} for “${node.title}”`,
      wroteWords(written, node.title),
    );
    return { nodeId: params.nodeId, patch, inversePatch: inverse };
  };

  /**
   * `binder.setPublish` — a document's publish metadata (web-publishing.md §2). A merge: a named key is set, `null`
   * deletes it, and an untouched key stays, including one the patch type does not know. The inverse carries every key
   * this dispatch wrote, with the value it held before (`null` where it held none).
   */
  const binderSetPublish: ProjectApply<BinderSetPublishParams> = (state, params, context) => {
    const node = requireNode(state, params.nodeId);
    const previousStamp = node.updatedAt;
    const previous = node.publish ?? {};
    const patch = params.patch;
    const inverse: Record<string, unknown> = {};
    const written: string[] = [];
    const next: Record<string, unknown> = { ...previous };
    for (const key of PUBLISH_FIELD_NAMES) {
      const value = patch[key];
      if (value === undefined) continue;
      const before = previous[key];
      if (value === null) {
        if (key in previous) {
          inverse[key] = before;
          delete next[key];
          written.push(key);
        }
      } else if (JSON.stringify(value) !== JSON.stringify(before)) {
        // A value the node already holds writes nothing — the same no-write rule as `binder.setMeta`'s.
        inverse[key] = before === undefined ? null : before;
        next[key] = value;
        written.push(key);
      }
    }
    const wroteSomething = written.length > 0;
    if (wroteSomething) {
      if (Object.keys(next).length === 0) delete node.publish;
      else node.publish = next;
    }
    stampFor(node, context.commandId, clock, restore, wroteSomething);
    registerPatchInverse(context, 'binder.setPublish', { nodeId: params.nodeId, patch: inverse }, wroteSomething, previousStamp);
    reportNode(context, node, `the agent’s publish metadata for “${node.title}”`, wroteWords(written, node.title));
    return { nodeId: params.nodeId, patch, inversePatch: inverse };
  };

  /**
   * `binder.create`, whose exact inverse is `project.deleteNode` of the node this dispatch created; the delete removes
   * the body record too when there is one. A child added later in the same group carries its own entry, and §5 undoes a
   * group in reverse, so the child goes first.
   */
  const binderCreate: ProjectApply<BinderCreateParams> = (state, params, context) => {
    // The media types (a shot, a dialogue container, a kind) are made in commands-media.ts.
    const created = createBinderNode(state, params, new Date(clock.now()));
    context.undo.inverse(inverseCommand('project.deleteNode', { nodeId: created.id }, clock));
    context.report({
      affected: [{ nodeId: created.id, title: created.title }],
      summary: agentWriteSummary(
        context,
        `the agent’s new ${created.type} “${created.title}”`,
        `created the ${created.type} "${created.title}" under "${nodeTitle(state, params.parentId)}"`,
      ),
    });
    return {
      nodeId: created.id,
      parentId: created.parentId,
      type: created.type,
      title: created.title,
      order: created.order,
    };
  };

  /** Writes a node's notes, with the whole prior string (and stamp) as the restore artifact. */
  function writeNotes(node: TreeNode, notes: string, context: ApplyContext): string {
    const before = node.notes;
    const beforeStamp = node.updatedAt;
    node.notes = notes;
    stampContent(node, clock);
    context.undo.compensate(`restore the notes of "${node.title}"`, () => {
      node.notes = before;
      node.updatedAt = beforeStamp;
    });
    return before;
  }

  const notesSet: ProjectApply<NotesSetParams> = (state, params, context) => {
    const node = requireNode(state, params.nodeId);
    const before = writeNotes(node, params.notes, context);
    reportNode(context, node, `the agent’s notes for “${node.title}”`, `set the notes of "${node.title}"`);
    return { nodeId: node.id, notes: params.notes, previousNotes: before };
  };

  /**
   * `notes.append`. An append has no inverse command (`notes.set` is a replacement, not a truncation), so the captured
   * prior text is the artifact. The blank line before the divider keeps it its own Markdown block; `divider: false` is for
   * a caller appending to notes it has already separated.
   */
  const notesAppend: ProjectApply<NotesAppendParams> = (state, params, context) => {
    const node = requireNode(state, params.nodeId);
    const block = params.divider === false ? params.text : `${dividerLine(clock.now())}\n${params.text}`;
    const before = writeNotes(node, node.notes === '' ? block : `${node.notes}\n\n${block}`, context);
    reportNode(context, node, `the agent’s added notes for “${node.title}”`, `appended to the notes of "${node.title}"`);
    return { nodeId: node.id, appended: block, notes: node.notes, previousNotes: before };
  };

  return {
    'binder.move': binderMove,
    'binder.rename': binderRename,
    'binder.setMeta': binderSetMeta,
    'binder.setSynopsis': binderSetSynopsis,
    'binder.setPublish': binderSetPublish,
    'binder.create': binderCreate,
    'notes.set': notesSet,
    'notes.append': notesAppend,
  };
}

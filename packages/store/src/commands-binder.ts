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
 * The fields an agent's metadata write changed, named as the writer knows them: status, label, keywords. A write that touched
 * only keywords, or that changed nothing, is about the keywords.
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
/**
 * `notes.append`'s divider line — agent-harness §3 row 6, verbatim
 * (`— agent, <date>`), and ui-modules §2's rule that it *"renders as a visual
 * separator, not literal text"*.
 *
 * The date is the `YYYY-MM-DD` of the capture instant. That is display-only
 * formatting of a value the clock seam already produced (§2's own rule for
 * `createdAt`: *"log/display only — never affects behavior"*), and it is read
 * from the seam rather than from `Date.now()` so a test can assert the line.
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
  // never mentioned.
  // The empty branch names no field: a patch can change nothing in any of
  // them, and "the keywords" would be a claim about a field the patch
  // never mentioned.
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
    // Both titles are read before the move, because §8's row is about what the
    // command did and a title is only a title of the tree as it was.
    const title = node.title;
    const parentTitle = nodeTitle(state, params.newParentId);
    // A position, not an order: §2's gap-encoding means no arithmetic on `order` survives a move.
    // Captured before the move, and as a *position* rather than an order:
    const from = { parentId: node.parentId, index: siblingIndex(state, node.parentId, node.id) };
    moveNode(state, params.nodeId, {
      parentId: params.newParentId,
      order: siblingOrderAt(state, params.newParentId, params.index, params.nodeId),
    });
    context.undo.inverse(
      inverseCommand('binder.move', { nodeId: params.nodeId, newParentId: from.parentId, index: from.index }, clock),
    );
    // §8. Reported last, after the capture: see `applyContext`.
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

    // `undefined` is "leave it alone" and only a present field is written, so an
    // inverse patch carries exactly the fields this dispatch **wrote** — each
    // with the value it held before. A field the dispatch named but did not
    // change carries nothing: there is nothing to put back.
    // **A previous value of `null` is how "no status" is restored.** `null` is
    // MetaPatch's "clear it" and `undefined` is "leave it alone", so an inverse
    // carrying `undefined` normalizes to an empty patch — and an empty patch is
    // what the bus refuses as a changes-nothing request, which would report a
    // successful undo while leaving the stamp this dispatch wrote unrestored. A
    // node that held no status at all (a hand-edited or legacy manifest, which
    // the loader tolerates and never defaults) therefore inverts to `null`,
    // which is the same "no status" the manifest's field type states.
    // **The prior is compared in that same normalized form**, because absent and
    // `null` are the same value: a node that holds no status holds `null`,
    // whatever the manifest row says. Comparing against the raw prior instead
    // would count `undefined → null` as a write — the forward would stamp and
    // mint a `{ status: null }` inverse, and the undo of that inverse would find
    // `previousStatus` already `null`, write nothing, and leave the forward's
    // stamp unrestored while reporting success. The same holds for the label.
    const wroteStatus = patch.status !== undefined && patch.status !== (previousStatus ?? null);
    const wroteLabel = patch.label !== undefined && patch.label !== (previousLabel ?? null);
    // `normal` is the absence of a style (exporter.md §2), so setting it clears the field and an inverse restores the
    // field's prior value, `null` when there was none; the comparison is in that same form for the reason the status's is.
    const style = patch.style === 'normal' ? null : patch.style;
    const wroteStyle = style !== undefined && style !== previousStyle;
    const status = patch.status;
    const label = patch.label;
    // A field that did not change is not written: the node keeps the value it
    // holds, and the digest below can honestly say the dispatch left it alone.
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

    // `resultingKeywords` in `descriptors.ts` is the shipped definition of what
    // this patch produces — it computes the post-patch list to check the keyword
    // limit — and it removes first, case-insensitively, then adds what is still
    // missing. The apply has to agree with it exactly, because §2's invariant is
    // that a command which passed validation cannot fail mid-apply, and the only
    // reason that can hold for keywords is that the two implementations are the
    // same rule. The inverse is built from what the produced list actually
    // changed, so adding a keyword that was already present inverts to a remove
    // that skips it rather than to a remove that would delete it.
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

    // **The list this dispatch produced, not the two halves of the patch.** A
    // remove and an add of the same keyword leave the list byte-identical, so
    // counting both halves would stamp a node and report a change that did not
    // happen — and would mint an inverse for a difference that is not there.
    const keywordsChanged =
      node.keywords.length !== previousKeywords.length ||
      node.keywords.some((keyword, index) => keyword !== previousKeywords[index]);
    if (keywordsChanged) {
      if (dropped.length > 0) inverse.keywords_add = dropped;
      if (added.length > 0) inverse.keywords_remove = added;
    }

    // The fields this dispatch **wrote**, as opposed to the keys it was handed:
    // a status equal to the one the node holds, a label equal to the current
    // one and a keyword re-added in another spelling each write no value
    // (agent-harness §3 keeps meta.set idempotent by design, and the bus's
    // validate accepts such a patch). project-format §2 bumps `updatedAt` for
    // content-touching mutations, and a dispatch that wrote no value touched no
    // content — so it stamps nothing, and it mints no restore-table entry:
    // there is nothing for the inverse to recall. The inverse it registers is
    // field-less — nothing was written, so nothing is to be put back — and the
    // bus refuses to dispatch it as a changes-nothing request, and its undo
    // reports that as the honest no-op it now is.
    // **The stamp is restored even when the replay changed nothing.** The
    // restore table is what says which dispatch is an inverse of a forward that
    // stamped: an entry under this dispatch's id exists only for one. The undo
    // of a keyword reorder is such an inverse whose replay produces the list it
    // found — the inverse cannot put the order back, which is the append-only
    // design's own limit — and it still has to put the stamp back, or the
    // forward's stamp survives the undo while the undo reports success.
    const wroteSomething = wroteStatus || wroteLabel || wroteStyle || keywordsChanged;
    stampFor(node, context.commandId, clock, restore, wroteSomething);
    registerPatchInverse(context, 'binder.setMeta', { nodeId: params.nodeId, patch: inverse }, wroteSomething, previousStamp);

    // §8's digest, built from the fields this dispatch **wrote** rather than the
    // keys it was handed — the two differ, and the difference is the interesting
    // case: `keywords_add: ['sea']` on a node that already carries `'sea'` writes
    // nothing, and a digest that said "set 1 keyword added" would be a claim
    // about a change that did not happen. The empty branch is therefore reachable
    // on a valid command, not only a defective one.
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
   * `binder.setPublish` — a document's publish metadata (web-publishing.md §2). The node field is an unknown-tolerant
   * record, so the apply is a merge: a named key is set, `null` deletes it and an untouched key stays — including a key
   * the patch type does not know, which a hand-edit may have written and a command must not drop. The inverse is one
   * patch carrying every key this dispatch wrote, with the value it held before (`null` where it held none), which the
   * replay reads as "put it back" or "remove what I added".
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
        // A named key whose value the node already holds writes nothing — same no-write rule as `binder.setMeta`'s,
        // so an idempotent re-dispatch neither stamps nor reports a change that did not happen.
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
  /**
   * `binder.create` — the other half, and the reason it was cut out.
   *
   * The inverse is `project.deleteNode` naming the node *this dispatch* created, and
   * that is what makes the pair exact: `addDocument` also creates the body record
   * and `addFolder` does not, and the delete removes whichever of the two it finds.
   * `issuedBy: 'user'` on the inverse is the rule every inverse in this file already
   * follows (see the header) — `project.deleteNode` is `agentRisk: 'never'`, so an
   * inverse carrying the original `issuedBy: 'agent'` would be refusable by any
   * flow, and §5's undo is a click, which is its own confirmation.
   *
   * The created node's children are the one thing this inverse does not cover, and
   * it does not need to: a child added by another command in the same group carries
   * its own entry, and §5 executes a group's entries in reverse order, so the child
   * goes before its parent.
   */
  const binderCreate: ProjectApply<BinderCreateParams> = (state, params, context) => {
    // The media types (a shot, a dialogue container, a kind) are made in commands-media.ts.
    // §2.1, dialogue-narrative.md §2.1); a prose folder or document is the same node it always was.
    const created = createBinderNode(state, params, new Date(clock.now()));
    // Undoing a created folder removes it. Its shots are created after it, so they are undone first.
    context.undo.inverse(inverseCommand('project.deleteNode', { nodeId: created.id }, clock));
    // §8: the node this dispatch created, with the title it was created under.
    // The parent is named from `params` rather than from `created.parentId`,
    // which is typed `string | null` for a root and cannot be here.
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
   * `notes.append` — the append half of the pair, and the one place §5's
   * "restore artifact" is not a body snapshot.
   *
   * The artifact is the whole prior `notes` string, which is what makes the undo
   * exact rather than approximate: an append has no inverse command (§9 gives
   * `notes.set` a different shape — a *replacement*, not a truncation — and
   * dispatching one would be a command the user's click did not mean), so the
   * captured value is the text. ui-modules §2's "renders as a visual separator,
   * not literal text" is a *rendering* rule over that stored string, so the
   * divider is written literally and the UI is what draws it as a rule.
   *
   * The separator is a blank line before the divider rather than a bare newline,
   * so the divider is its own Markdown block and cannot run into the previous
   * paragraph. `divider: false` is the escape hatch for a caller appending to
   * notes it has already separated.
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

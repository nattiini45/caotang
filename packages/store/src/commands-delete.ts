/**
 * `project.deleteNode` — the one command that removes a node ([command-bus.md §5](../../../docs/architecture/command-bus.md)).
 *
 * `compensable`, not `inverse`: the exact inverse would be a create carrying the removed subtree, and §9 has no such
 * command, so the artifact is the removed set itself, captured whole. The repairs the delete makes ride in the same
 * artifact: codex attachments to a removed id (which `read.ts` would drop at the next load anyway) and a comic book's
 * link to a deleted script (comics.md §3.1), so one undo puts back the nodes, the attachments and the link together.
 */

import { loadComicBook } from '@caotang/comic';
import type { ProjectDeleteNodeParams } from '@caotang/bus';

import { agentWriteSummary, nodeTitle, type ApplyMap, type ProjectApply } from './apply-support.js';
import { restoreReviewEntries, takeReviewEntries } from './commands-review.js';
import type { CodexEntry, TreeNode } from './manifest.js';
import { assetIdsInText, type UndoRetentionLedger } from './picture-retention.js';
import { removeNode } from './state.js';

export function deleteApplies(undoRetention: UndoRetentionLedger | undefined): ApplyMap {
  /**
   * `project.deleteNode` — the one command that removes a node, and the reason
   * `binder.create` had to wait for it.
   *
   * **`compensable`, not `inverse`, and §5's own table forces that.** The exact
   * inverse of a delete would be a create carrying the *removed subtree*, and §9's
   * closed set has no such command — so there is nothing to dispatch, and the
   * artifact is the removed set itself, captured whole (§5: "the command captured a
   * restore artifact at apply time"). The capture is the artifact, which is why the
   * node objects are pushed back rather than re-derived.
   *
   * **The attachment repair rides in the same artifact.** `read.ts` already drops
   * dangling attachment ids at load, and states why: an id that does not resolve now
   * will not resolve later, so keeping it "would only make the next manifest carry a
   * lie forward". This command knows the id is gone, so it repairs at the point of
   * knowledge rather than leaving the manifest to be repaired by the next open —
   * and the prior list travels in the artifact, so the undo restores the attachment
   * instead of losing it. An undo that removed a codex entry's attachment without
   * being able to put it back would be a *second* irreversible effect inside a
   * reversible command.
   */
  const projectDeleteNode: ProjectApply<ProjectDeleteNodeParams> = (state, params, context) => {
    const title = nodeTitle(state, params.nodeId);
    // `removeNode` drops the removed ids' counts along with their records, so the
    // restore artifact has to hold them — captured **before** the call, because
    // afterwards they are gone. Without this the undo would bring a subtree back
    // with bodies and no counts, and §5.1's "snapshotOf(state) === before" would
    // fail on the very command whose job is to be reversible.
    const countsBefore = { ...state.manifest.derived.wordCounts };
    const removed = removeNode(state, params.nodeId);
    const doomed = new Set(removed.map((entry) => entry.node.id));
    // A removed document's pending review goes with it: the offsets point into a body that is no longer there, and the
    // entries travel in the artifact below so the one undo restores the nodes and what was pending against them.
    const reviewTaken = takeReviewEntries(state, doomed);
    // A deleted node's captured body can spell an inline picture (pictures.md §6.6.1 root 4).
    undoRetention?.note(
      context.commandId,
      removed.flatMap((entry) => (entry.record === undefined ? [] : assetIdsInText(entry.record.body))),
      'a deleted node capture',
    );

    const attachments: { readonly entry: CodexEntry; readonly before: readonly string[] }[] = [];
    for (const entry of state.manifest.codex ?? []) {
      // **An optimization, not a guard** — measured, not assumed: removing this
      // `continue` fails zero tests, because filtering a list that names no removed
      // id returns the same list. It is here to avoid copying an unrelated entry's
      // attachments into the restore artifact, and it is recorded here so that no
      // future reader tries to hold a guarantee with it.
      if (!entry.attachments.some((id) => doomed.has(id))) continue;
      attachments.push({ entry, before: [...entry.attachments] });
      entry.attachments = entry.attachments.filter((id) => !doomed.has(id));
    }

    // A comic book whose script is deleted loses the link and keeps its pages (comics.md §3.1). The prior settings travel in the artifact,
    // so the one Undo restores the document and the link together.
    const unlinked: { readonly node: TreeNode; readonly before: Record<string, unknown> }[] = [];
    for (const node of state.manifest.tree) {
      const linked = node.type === 'folder' && node.kind === 'comic' ? loadComicBook(node.comic).value.scriptDocId : undefined;
      if (node.comic === undefined || linked === undefined || !doomed.has(linked)) continue;
      unlinked.push({ node, before: structuredClone(node.comic) });
      const rest = { ...node.comic };
      delete rest['scriptDocId'];
      if (Object.keys(rest).length === 0) delete node.comic;
      else node.comic = rest;
    }

    const under = removed.length > 1 ? ` and the ${removed.length - 1} nodes under it` : '';
    context.undo.compensate(`restore "${title}"${under}`, () => {
      for (const { node, before } of unlinked) node.comic = structuredClone(before);
      restoreReviewEntries(state, reviewTaken);
      // Ascending original index, so the removed set's *relative* order comes
      // back. Appended rather than spliced at a captured index: nothing reads a
      // node's position in the serialized array (the binder's order is
      // `parentId` + `order`), and a later command in the same group may have
      // added nodes, which would make a captured index point at the wrong slot.
      // **The `.sort()` is a no-op, and the order comes from somewhere else.**
      // Measured: removing it fails zero tests, because `removeNode` builds
      // `removed` by walking the tree in index order and pushing `{node, index}`,
      // so the list is ascending by construction and sorting an ascending list by
      // an ascending key is the identity. The guarantee is real; the line that
      // appears to hold it cannot fail — which is the same shape as the
      // `some(doomed)` optimization below, and it is recorded here for the same
      // reason. **The actual guarantee is `removeNode`'s construction order, three
      // files away**, and that is the thing a future edit to `removeNode` would
      // break. If that order ever stops being guaranteed, the sort stops being
      // decorative and becomes load-bearing; until then it is belt to braces
      // whose braces are elsewhere.
      for (const entry of [...removed].sort((a, b) => a.index - b.index)) {
        state.manifest.tree.push(entry.node);
        if (entry.record !== undefined) state.documents.set(entry.node.id, { ...entry.record });
        // The count `removeNode` dropped, back. Keyed off the captured map
        // rather than recomputed from the restored body, so the undo restores
        // the value that was there rather than today's reading of it — the
        // same distinction the body restore above makes.
        const count = countsBefore[entry.node.id];
        if (count !== undefined) state.manifest.derived.wordCounts[entry.node.id] = count;
      }
      for (const { entry, before } of attachments) entry.attachments = [...before];
    });

    // §8's `affected`, built from the captured node objects rather than by looking
    // the ids up: they are gone from the tree by now, and a title resolved after
    // the delete would be the id itself — §8's one thing it says not to do. The
    // whole removed set is listed, not just the node the command named, because a
    // subtree delete changes every node under it and every one of them is a node
    // a subscriber has to re-read.
    context.report({
      affected: removed.map((entry) => ({ nodeId: entry.node.id, title: entry.node.title })),
      summary: agentWriteSummary(context, `the agent’s deletion of “${title}”${under}`, `deleted "${title}"${under}`),
    });

    return {
      nodeId: params.nodeId,
      title,
      removedNodeIds: removed.map((entry) => entry.node.id),
      removedCount: removed.length,
      detachedCodexEntryIds: attachments.map(({ entry }) => entry.id),
    };
  };

  return { 'project.deleteNode': projectDeleteNode };
}

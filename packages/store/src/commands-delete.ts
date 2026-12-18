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
import type { CodexEntry, TreeNode } from './manifest.js';
import { assetIdsInText, type UndoRetentionLedger } from './picture-retention.js';
import { removeNode } from './state.js';

export function deleteApplies(undoRetention: UndoRetentionLedger | undefined): ApplyMap {
  const projectDeleteNode: ProjectApply<ProjectDeleteNodeParams> = (state, params, context) => {
    const title = nodeTitle(state, params.nodeId);
    // `removeNode` drops the removed ids' counts with their records, so they are captured before the call.
    const countsBefore = { ...state.manifest.derived.wordCounts };
    const removed = removeNode(state, params.nodeId);
    const doomed = new Set(removed.map((entry) => entry.node.id));
    // A deleted node's captured body can spell an inline picture (pictures.md §6.6.1 root 4).
    undoRetention?.note(
      context.commandId,
      removed.flatMap((entry) => (entry.record === undefined ? [] : assetIdsInText(entry.record.body))),
      'a deleted node capture',
    );

    const attachments: { readonly entry: CodexEntry; readonly before: readonly string[] }[] = [];
    for (const entry of state.manifest.codex ?? []) {
      // Skips copying an unrelated entry's attachments into the artifact; not a guard.
      if (!entry.attachments.some((id) => doomed.has(id))) continue;
      attachments.push({ entry, before: [...entry.attachments] });
      entry.attachments = entry.attachments.filter((id) => !doomed.has(id));
    }

    // A comic book whose script is deleted loses the link and keeps its pages (comics.md §3.1).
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
      // Appended in ascending original index, so the removed set's relative order comes back; the binder's order is
      // `parentId` + `order`, not the array position. `removeNode` already returns the set ascending by index.
      for (const entry of [...removed].sort((a, b) => a.index - b.index)) {
        state.manifest.tree.push(entry.node);
        if (entry.record !== undefined) state.documents.set(entry.node.id, { ...entry.record });
        // The captured count, not a recount: the undo restores the value that was there.
        const count = countsBefore[entry.node.id];
        if (count !== undefined) state.manifest.derived.wordCounts[entry.node.id] = count;
      }
      for (const { entry, before } of attachments) entry.attachments = [...before];
    });

    // §8's `affected` from the captured nodes (they are gone from the tree now), the whole removed set.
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

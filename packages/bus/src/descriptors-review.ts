/**
 * Review: the descriptor of the one command that changes a document's pending review — `review.set` (review.md, issue #439).
 * Its apply is the store's (`packages/store/src/commands-review.ts`), reached through the same registry as the rest of the
 * closed set (`registry.ts`).
 *
 * **It is `agentRisk: 'never'`.** A review entry is the writer's own record of what a redline left pending against a body:
 * which words were inserted, which were deleted, and what a reviewer said. Settling one changes what the document says, so an
 * agent that could write the entry could settle its own suggestions without the writer's answer. The agent has its own
 * suggestion path, and this command is not it.
 *
 * **The entry is read, never trusted.** `readEntry` is the same strict reader the manifest load uses, so a payload that
 * arrives here and a file that arrives on disk are held to one rule: unknown keys dropped, text clamped to the caps, and an
 * entry that cannot be read — or that holds nothing — refused rather than written as an empty review. `entry: null` is the
 * one way to clear a document's review.
 */

import { readEntry, type ReviewEntry } from '@caotang/review';

import { HINT_READ_TREE, defineCommand, findNode, invalid, notFound, requireString } from './params.js';
import { ok } from './result.js';

/**
 * `review.set`: the document's pending review, written whole or cleared. `entry` is `@caotang/review`'s entry as the
 * reader normalised it, so the params an apply receives are the params the manifest would hold.
 */
export type ReviewSetParams = { docId: string; entry: ReviewEntry | null };

export const reviewSet = defineCommand<ReviewSetParams>('review.set', {
  mutates: 'project',
  agentRisk: 'never',
  undo: 'inverse',
  params: ['docId', 'entry'],
  validate: (p, snapshot) => {
    const docId = requireString(p, 'docId');
    if (!docId.ok) return docId;
    // A review entry is offsets into a document's stored body, so only a document can hold one: a folder has no body to
    // anchor to, and an id no node carries would write an entry nothing reads.
    const node = findNode(snapshot, docId.value);
    if (!node) return notFound(`no node with id "${docId.value}"`, HINT_READ_TREE, docId.value);
    if (node.type !== 'document') {
      return invalid(
        `"${node.id}" is a ${node.type}, not a document — only a document holds a pending review`,
        'name a document node; the binder lists them',
        'docId',
      );
    }
    if (p['entry'] === null) return ok({ docId: docId.value, entry: null });
    const entry = readEntry(p['entry']);
    if (entry === null) {
      return invalid(
        'the entry is not a pending review this build can read',
        'send the suggestions and comments a redline left against the document, or null to clear its review',
        'entry',
      );
    }
    return ok({ docId: docId.value, entry });
  },
});

/**
 * The synopsis-specific task text and source view for `synopsis.fill`, shared by the in-app batch and its host-model brief.
 */

import type { ProjectState, TreeNode } from '@caotang/store';

/**
 * synopsis.fill's task text for one document (L7). The notes are in it for `notes` and `both`. For `notes` the
 * text is not sent, and the task says so: the focus layer lists an empty body as empty, and it has no stand-in
 * for a full document, so the model is told in words that the synopsis is drafted from the notes alone.
 */
export function synopsisInstruction(node: TreeNode, source: 'text' | 'notes' | 'both'): string {
  const notes = source !== 'text' && node.notes.trim() !== '' ? `\nNotes:\n${node.notes.trim()}` : '';
  const withheld = source === 'notes' ? '\nThe text of this document is not sent: write the synopsis from the notes alone.' : '';
  return `Document "${node.title}":${notes}${withheld}\nBrief: write the synopsis of this document.`;
}

/**
 * The view of one document a synopsis is drafted from (`source`, agent-harness §3 row 7). `notes` leaves the
 * text out of the focus layer, and `synopsisInstruction` says it was left out. Everything else is the document
 * as it is. A view, not a change: the project itself is not touched.
 */
export function synopsisSourceView(state: ProjectState, docId: string, source: 'text' | 'notes' | 'both'): ProjectState {
  if (source !== 'notes') return state;
  const record = state.documents.get(docId);
  if (record === undefined) return state;
  return { ...state, documents: new Map(state.documents).set(docId, { ...record, body: '' }) };
}

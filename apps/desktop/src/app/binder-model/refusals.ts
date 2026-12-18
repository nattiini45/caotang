/**
 * Where a new item goes and the words a refusal shows (ui-modules §2.2): the parent of New document and New folder from the
 * selection, the refusal text when New document would sit directly under the manuscript, and the words of every drop refusal
 * for the cursor and status line. Part of the binder model (binder-model.ts); the drop rules live in drops.ts.
 */
import { i18n, type MessageDescriptor } from '@lingui/core';
import { msg, t } from '@lingui/core/macro';
import { CHAPTERLESS_DOCUMENT_REFUSAL } from '@caotang/bus';
import { isStructuralFolder, type ProjectState } from '@caotang/store';
import type { DropRefusal } from './drops.js';
import { isContainer, isPart, isSectionId, nodeById } from './rows.js';

/* lingui-set comment="Interpolated values: refusal" */

/**
 * Where a new item goes when the user asks for one with a selection: inside a selected
 * folder or section, and beside a selected document (ui-modules §2.2, "selection's
 * parent"). With nothing selected it goes into the manuscript.
 */
export function newItemParent(state: ProjectState, selectedId: string | null): string {
  const node = selectedId === null ? undefined : nodeById(state, selectedId);
  if (!node) return 'manuscript';
  if (isContainer(node)) return node.id;
  return node.parentId ?? 'manuscript';
}

/**
 * What New document says, instead of making one, when its parent is the manuscript. A document there is the
 * chapterless case `shapeRefusal` refuses for a drop, so the button, Ctrl+N and the context menu give the same reason. The
 * bus refuses it too, in the same words, and a stopped tab's kept words
 * go back into a chapter (UnsentWords).
 */
export function newDocumentRefusalText(parentId: string): string | undefined {
  if (parentId !== 'manuscript') return undefined;
  // The first sentence is the bus's own refusal, which the bus states untranslated until its messages are ported (I6);
  // it is a placeholder rather than a separate app sentence so the translator sees one frame to write.
  return t`${{ refusal: CHAPTERLESS_DOCUMENT_REFUSAL }} Select a chapter first, or make one with New folder.`;
}

/**
 * Where a new folder goes (ui-modules §2.2). Folders nest, Part → Chapter → Scene (project-format §2), so a new folder goes
 * beside the chapter the selection is in, or inside the part that is selected:
 *
 *   - nothing selected: the manuscript;
 *   - a section: that section;
 *   - a part (a folder that holds folders): inside it, as a new chapter of that part;
 *   - a chapter, or anything inside one (a scene, a storyboard): beside that chapter, in its section or its part.
 *
 * A folder inside a chapter of scenes, which turns the chapter into a part, is made from the chapter's own menu (New folder
 * here), never from the toolbar.
 */
export function newFolderParent(state: ProjectState, selectedId: string | null): string {
  const seen = new Set<string>();
  let cursor = selectedId === null ? undefined : nodeById(state, selectedId);
  // Up to the nearest section or structural folder: a scene, a dialogue or a storyboard is not a place a folder is made beside.
  while (cursor && !seen.has(cursor.id) && !isSectionId(cursor.id) && !isStructuralFolder(cursor)) {
    seen.add(cursor.id);
    cursor = cursor.parentId === null ? undefined : nodeById(state, cursor.parentId);
  }
  if (!cursor || seen.has(cursor.id)) return 'manuscript';
  if (isSectionId(cursor.id)) return cursor.id;
  if (isPart(state, cursor.id)) return cursor.id;
  const parent = cursor.parentId === null ? undefined : nodeById(state, cursor.parentId);
  return parent !== undefined && isContainer(parent) && parent.id !== 'root' ? parent.id : 'manuscript';
}

/** The refusal text the drop cursor and the row's status line show. */
export function dropRefusalText(reason: DropRefusal): string {
  // The bus's own sentence for the same rule, so a drop, New document and a refused create say the same words.
  // It is the package's untranslated constant until the bus's messages are ported (I6).
  if (reason === 'chapterless') return CHAPTERLESS_DOCUMENT_REFUSAL;
  return i18n._(DROP_REFUSAL_TEXT[reason]);
}

const DROP_REFUSAL_TEXT = {
  'fixed-root': msg`Sections cannot be moved.`,
  'no-target': msg`Drop onto a row in the binder.`,
  'not-a-container': msg`A document cannot hold other items.`,
  'section-edge': msg`Drop it inside a section, not beside it.`,
  cycle: msg`An item cannot be moved into itself.`,
  'same-place': msg`That is already where it is.`,
} satisfies Readonly<Record<Exclude<DropRefusal, 'chapterless'>, MessageDescriptor>>;

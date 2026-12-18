/**
 * The binder's rows and the lookups they read (ui-modules §2.1): the two section roots, the row shapes, and the pure readers
 * over the project tree for a node's children, enclosing folders, subtree, word count and synopsis preview. Part of the binder
 * model (binder-model.ts); the drop rules live in drops.ts and the new-item and refusal words in refusals.ts.
 */
import { isStructuralFolder, partFolderIds, type ProjectState, type TreeNode } from '@caotang/store';

/** The two fixed roots the binder renders as section headers (project-format §2). */
export const SECTION_IDS = ['manuscript', 'research'] as const;
export type SectionId = (typeof SECTION_IDS)[number];

export function isSectionId(id: string): id is SectionId {
  return (SECTION_IDS as readonly string[]).includes(id);
}

/** §2.1: "synopsis tooltip on hover (first 120 chars)". */
export const SYNOPSIS_PREVIEW_CHARS = 120;

export interface SectionRow {
  readonly kind: 'section';
  readonly node: TreeNode;
  readonly depth: -1;
}

export interface NodeRow {
  readonly kind: 'node';
  readonly node: TreeNode;
  /** 0 for a child of a section, and one more for each level below that. */
  readonly depth: number;
  /** Folders, and any unknown container-like type, can hold children. */
  readonly container: boolean;
  readonly expanded: boolean;
  readonly hasChildren: boolean;
  /**
   * `part` for a folder that holds folders (Part → Chapter → Scene, project-format §2), `chapter` for any other folder, and absent
   * for a document or a storyboard. The row shows a part's role in words, so the structure reads without the indent.
   */
  readonly role?: 'part' | 'chapter';
}

export type BinderRow = SectionRow | NodeRow;

/** A node the binder can hold children in: a section or a folder. Documents never are. */
export function isContainer(node: TreeNode): boolean {
  return node.type === 'root' || node.type === 'folder';
}

/** A node the binder may move, rename or delete: anything that is not a fixed root. */
export function isMovable(node: TreeNode): boolean {
  return !isSectionId(node.id) && node.id !== 'root';
}

export function nodeById(state: ProjectState, id: string): TreeNode | undefined {
  return state.manifest.tree.find((node) => node.id === id);
}

/** Children of one parent, in sibling order. Ties break on id so the order is total. */
export function childrenOf(state: ProjectState, parentId: string | null): TreeNode[] {
  return state.manifest.tree
    .filter((node) => node.parentId === parentId)
    .sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * The folders a node sits in, nearest first: its parent folder, that folder's parent folder, and so on up to the manuscript or
 * research. A Fountain section is a binder folder (screenplay.md §2.2), so a screenplay scene's section is the first of these. The
 * manuscript and research are the binder's own sections, not Fountain ones, so they are never listed: a node directly under one has none.
 */
export function enclosingFolders(state: ProjectState, nodeId: string): TreeNode[] {
  const folders: TreeNode[] = [];
  const seen = new Set<string>([nodeId]);
  let parentId = nodeById(state, nodeId)?.parentId ?? null;
  while (parentId !== null && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = nodeById(state, parentId);
    if (parent === undefined || parent.type !== 'folder' || isSectionId(parent.id)) break;
    folders.push(parent);
    parentId = parent.parentId;
  }
  return folders;
}

/**
 * The binder's default expansion (ui-modules §2.1: "expanded one level"): a folder
 * directly under a section is open, and anything deeper starts closed. An explicit
 * `view.setExpanded` override always wins over this default.
 */
export function defaultExpanded(depth: number): boolean {
  return depth === 0;
}

/**
 * The rows the binder shows, top to bottom. Sections are always present; a node's
 * children appear only while its row is expanded, so a collapsed chapter hides its
 * scenes rather than rendering them off-screen.
 */
export function visibleRows(state: ProjectState, expanded: Readonly<Record<string, boolean>>): BinderRow[] {
  const rows: BinderRow[] = [];
  const parts = partFolderIds(state.manifest.tree);
  for (const sectionId of SECTION_IDS) {
    const section = nodeById(state, sectionId);
    if (!section) continue;
    rows.push({ kind: 'section', node: section, depth: -1 });
    walk(state, section.id, 0, expanded, parts, rows);
  }
  return rows;
}

function walk(
  state: ProjectState,
  parentId: string,
  depth: number,
  expanded: Readonly<Record<string, boolean>>,
  parts: ReadonlySet<string>,
  out: BinderRow[],
): void {
  for (const node of childrenOf(state, parentId)) {
    const container = isContainer(node);
    const isOpen = container && (expanded[node.id] ?? defaultExpanded(depth));
    const children = childrenOf(state, node.id);
    const role = isStructuralFolder(node) ? (parts.has(node.id) ? 'part' : 'chapter') : undefined;
    out.push({
      kind: 'node',
      node,
      depth,
      container,
      expanded: isOpen,
      hasChildren: children.length > 0,
      ...(role === undefined ? {} : { role }),
    });
    if (isOpen) walk(state, node.id, depth + 1, expanded, parts, out);
  }
}

/** Whether a node is a part: a folder that holds folders (`@caotang/store` `partFolderIds`). */
export function isPart(state: ProjectState, nodeId: string): boolean {
  return partFolderIds(state.manifest.tree).has(nodeId);
}

/** The node itself and every node beneath it. Fixed-point, like `removeNode`, so a deep subtree is complete. */
export function subtreeIds(state: ProjectState, rootId: string): Set<string> {
  const ids = new Set<string>([rootId]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const node of state.manifest.tree) {
      if (!ids.has(node.id) && node.parentId !== null && ids.has(node.parentId)) {
        ids.add(node.id);
        grew = true;
      }
    }
  }
  return ids;
}

/**
 * What a delete will remove, for the confirm dialog (ui-modules §2.2: "Dialog states
 * what is deleted: node + descendants + their docs"). Counts exclude the node itself
 * from `descendants`, and `words` sums only the documents the subtree owns.
 */
export interface SubtreeSummary {
  readonly title: string;
  readonly descendants: number;
  readonly documents: number;
  readonly words: number;
}

export function summarizeSubtree(state: ProjectState, nodeId: string): SubtreeSummary | undefined {
  const root = nodeById(state, nodeId);
  if (!root) return undefined;
  const ids = subtreeIds(state, nodeId);
  let documents = 0;
  let words = 0;
  for (const node of state.manifest.tree) {
    if (!ids.has(node.id) || node.type !== 'document') continue;
    documents += 1;
    words += wordCountOf(state, node.id);
  }
  return { title: root.title, descendants: ids.size - 1, documents, words };
}

/** §2.1's word count, from `derived.wordCounts` — allowed stale, so a missing entry is zero, not an error. */
export function wordCountOf(state: ProjectState, id: string): number {
  return state.manifest.derived.wordCounts[id] ?? 0;
}

/** The first 120 characters of a synopsis, for the row tooltip (§2.1). Empty text yields `undefined`. */
export function synopsisPreview(synopsis: string): string | undefined {
  const trimmed = synopsis.trim();
  if (trimmed.length === 0) return undefined;
  const chars = [...trimmed];
  return chars.length > SYNOPSIS_PREVIEW_CHARS ? `${chars.slice(0, SYNOPSIS_PREVIEW_CHARS).join('')}…` : trimmed;
}

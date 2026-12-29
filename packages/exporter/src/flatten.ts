/**
 * Stages 1 and 2 of the pipeline — select and flatten — [exporter.md §2](../../../docs/architecture/exporter.md).
 *
 * Pure: it reads the project state and returns a value. Nothing here touches a
 * port, a clock or a file, which is why `preview` can run on the same
 * function the compile runs (§4: the user sees the block list the artifact is
 * built from, not a second guess at it).
 *
 * ## What the walk does, in the order the spec states it
 *
 * The tree is walked depth-first in `order` (§2). A node is **included** when it
 * is named in `includeRootIds` or lies under a named node, so the compile follows
 * the binder's order and not the order the caller listed the roots in. The fixed
 * roots (`root`, `manuscript`, `research`) are containers and never headings.
 * A folder that holds folders is a **part** (`@caotang/store` `partFolderIds`,
 * project-format §2) and is written as a `chapter` block marked `part: true`,
 * numbered among the parts; every other folder is a chapter, numbered among the
 * chapters, so chapter numbers run on across parts. A block's `level` is its
 * folder's depth under the section: 1 for a part or a chapter directly under the
 * manuscript, 2 for a chapter inside a part.
 *
 * A heading is emitted **lazily**, when its first scene survives: a chapter whose
 * documents are all empty produces no heading, and the empty documents are
 * reported instead. A part's heading goes out with the first scene anywhere
 * inside it, ahead of that scene's chapter heading. A separator goes between two consecutive scenes of
 * the same chapter, or of the same loose run filed directly under the manuscript, and
 * never before a chapter's first scene, so the output has no stray rule at a chapter
 * boundary.
 */

import { FIXED_ROOT_IDS, countBody, partFolderIds, type ProjectState, type TreeNode } from '@caotang/store';
import { SCENE_STYLE_ROWS, sceneStyleOf, type SceneStyleRow } from './scene-style.js';
import { figureEntriesOf, tableEntriesOf } from './matter.js';
import type { ExportSelection, FlatBlock } from './types.js';

/** The front and back matter a recipe's options ask for (exporter.md §2, Front and back matter). */
export interface FlattenMatter {
  readonly abstract?: string;
  readonly abbreviations?: string;
  readonly appendix?: string;
  readonly declaration?: string;
  readonly declarationHeading?: string;
  readonly listOfFigures?: boolean;
  readonly listOfTables?: boolean;
  readonly declarationPage?: boolean;
}

export interface FlattenOptions {
  /** Whether to lead with the title page (exporter.md §2 `titlepage`, default on). */
  readonly titlePage: boolean;
  /** The scene styles a stored value is read against (exporter.md §2). Absent is the build's own rows. */
  readonly sceneStyles?: readonly SceneStyleRow[];
  /** The front and back matter pages the recipe's options add. Absent: none beside the title page. */
  readonly matter?: FlattenMatter;
}

export interface FlattenResult {
  readonly blocks: readonly FlatBlock[];
  /** Labels of the empty documents left out, e.g. `Chapter 3 → The Call`. */
  readonly skippedDocs: readonly string[];
  /** Human-readable notes, one per skip and per selection the tree could not resolve. */
  readonly notes: readonly string[];
  readonly wordCount: number;
  readonly chapterCount: number;
  /** The part headings written (a folder that holds chapters). Not counted in `chapterCount`. */
  readonly partCount: number;
  readonly sceneCount: number;
}

/** A folder the walk is currently inside, and whether its heading has been written. */
interface ChapterContext {
  readonly node: TreeNode;
  readonly level: number;
  /** Whether the folder holds folders, and so is written as a part heading. */
  readonly part: boolean;
  /** The part this folder sits in, whose heading must be out before this one's. */
  readonly parent: ChapterContext | undefined;
  emitted: boolean;
  number: number;
  scenes: number;
}

const FIXED = new Set<string>(FIXED_ROOT_IDS);

/** The `label` a skip is reported under: the chapter and the document, when there is one. */
export function documentLabel(chapter: string | undefined, title: string): string {
  return chapter === undefined ? title : `${chapter} → ${title}`;
}

export function flatten(state: ProjectState, selection: ExportSelection, options: FlattenOptions): FlattenResult {
  const tree = state.manifest.tree;
  const byId = new Map(tree.map((node) => [node.id, node] as const));

  const childrenOf = new Map<string, TreeNode[]>();
  for (const node of tree) {
    if (node.parentId === null) continue;
    const siblings = childrenOf.get(node.parentId) ?? [];
    siblings.push(node);
    childrenOf.set(node.parentId, siblings);
  }
  for (const siblings of childrenOf.values()) {
    // `order` is gap-encoded (project-format §2), so ties are possible only in a
    // hand-edited file; the id breaks them so the walk is deterministic either way.
    siblings.sort((a, b) => a.order - b.order || compareIds(a.id, b.id));
  }

  const styleRows = options.sceneStyles ?? SCENE_STYLE_ROWS;
  const selected = new Set(selection.includeRootIds);
  const blocks: FlatBlock[] = [];
  const skippedDocs: string[] = [];
  const notes: string[] = [];
  let wordCount = 0;
  let chapterCount = 0;
  let partCount = 0;
  let sceneCount = 0;
  const parts = partFolderIds(tree);
  let looseScenes = 0;
  /** The chapter the previous emitted scene belonged to — drives the separator. */
  let previousChapter: ChapterContext | undefined;
  let previousEmitted = false;

  for (const id of selection.includeRootIds) {
    if (!byId.has(id)) notes.push(`no node "${id}" in the tree, so it contributed nothing`);
  }

  const scene = (node: TreeNode, chapter: ChapterContext | undefined): void => {
    const label = documentLabel(chapter?.node.title, node.title);
    if (node.excludeFromCompile === true) {
      skippedDocs.push(label);
      notes.push(`skipped: ${label} (excluded from compile)`);
      return;
    }
    const body = state.documents.get(node.id)?.body;
    if (body === undefined) {
      skippedDocs.push(label);
      notes.push(`skipped: ${label} (no document record)`);
      return;
    }
    if (selection.docFilter !== undefined && !selection.docFilter({ id: node.id, title: node.title, body })) {
      return;
    }
    if (body.trim() === '') {
      skippedDocs.push(label);
      notes.push(`skipped: ${label} (empty)`);
      return;
    }

    // The headings not yet written, outermost first: the parts the scene sits in, then its own chapter (or part).
    const pending: ChapterContext[] = [];
    for (let open = chapter; open !== undefined && !open.emitted; open = open.parent) pending.unshift(open);
    for (const folder of pending) {
      folder.emitted = true;
      if (folder.part) {
        partCount += 1;
        folder.number = partCount;
      } else {
        chapterCount += 1;
        folder.number = chapterCount;
      }
      // The folder's synopsis rides along when it has one: the Fountain renderer writes it as the section's `=` line, so a
      // section's synopsis survives a round trip (screenplay.md §2.2). The prose renderers have no use for it and ignore it.
      const synopsis = folder.node.synopsis;
      blocks.push({
        kind: 'chapter',
        title: folder.node.title,
        level: folder.level,
        number: folder.number,
        ...(synopsis.trim() === '' ? {} : { synopsis }),
        ...(folder.part ? { part: true as const } : {}),
      });
    }
    // A separator is for a scene that follows another scene **in the same chapter**. Two loose scenes filed directly
    // under the manuscript share no chapter folder, so both carry `chapter === undefined`; the comparison alone still
    // separates them, and still excludes a chapter boundary, where the two chapters differ.
    if (previousEmitted && previousChapter === chapter) {
      blocks.push({ kind: 'separator' });
    }

    let number: number;
    if (chapter !== undefined) {
      chapter.scenes += 1;
      number = chapter.scenes;
    } else {
      looseScenes += 1;
      number = looseScenes;
    }
    // Read from the manifest, never computed. A style the rows do not name (an unknown stored value) is a normal scene.
    const style = sceneStyleOf(node.style, styleRows);
    blocks.push({ kind: 'scene', docId: node.id, title: node.title, body, number, ...(style === undefined ? {} : { style }) });
    wordCount += countBody(body).words;
    sceneCount += 1;
    previousChapter = chapter;
    previousEmitted = true;
  };

  const subtreeHasSelection = (node: TreeNode): boolean =>
    (childrenOf.get(node.id) ?? []).some((child) => selected.has(child.id) || subtreeHasSelection(child));

  const visit = (node: TreeNode, inherited: boolean, chapter: ChapterContext | undefined, level: number): void => {
    const include = inherited || selected.has(node.id);

    if (node.type === 'document') {
      if (include) scene(node, chapter);
      return;
    }

    if (node.type === 'root' || node.type === 'folder') {
      if (node.type === 'folder' && !FIXED.has(node.id) && node.excludeFromCompile === true && (include || subtreeHasSelection(node))) {
        notes.push(`skipped: ${node.title} (excluded from compile)`);
        return;
      }
      let nextChapter = chapter;
      let nextLevel = level;
      // A selected document inside an unselected folder still needs its folder's
      // heading, so the context is made whether or not the folder is included.
      if (node.type === 'folder' && !FIXED.has(node.id)) {
        nextLevel = level + 1;
        nextChapter = { node, level: nextLevel, part: parts.has(node.id), parent: chapter, emitted: false, number: 0, scenes: 0 };
      }
      for (const child of childrenOf.get(node.id) ?? []) visit(child, include, nextChapter, nextLevel);
      return;
    }

    // An unknown node type (a media-track kind, say) is inert in v0.1: it is named
    // when it was asked for, and its subtree is not walked.
    if (include) notes.push(`skipped: "${node.title}" is a ${node.type} node, which this exporter does not compile`);
  };

  for (const root of tree) {
    if (root.parentId === null) visit(root, false, undefined, 0);
  }

  if (options.titlePage) blocks.unshift({ kind: 'frontmatter', fmKind: 'titlepage' });
  addMatter(blocks, options);

  return { blocks, skippedDocs, notes, wordCount, chapterCount, partCount, sceneCount };
}

/**
 * The front and back matter a recipe's options ask for, in reading order (exporter.md §2, Front and back matter): the
 * front pages after the title page (abstract, list of figures, list of tables, abbreviations) and the back pages at the
 * end (appendix, then the declaration as the book's last page). A text left blank adds no page; a list lists what the
 * compiled scenes already hold.
 */
function addMatter(blocks: FlatBlock[], options: FlattenOptions): void {
  const matter = options.matter;
  if (matter === undefined) return;
  const front: FlatBlock[] = [];
  const abstract = matter.abstract?.trim() ?? '';
  if (abstract !== '') front.push({ kind: 'frontmatter', fmKind: 'abstract', text: abstract });
  if (matter.listOfFigures === true) front.push({ kind: 'frontmatter', fmKind: 'list-of-figures', entries: figureEntriesOf(blocks) });
  if (matter.listOfTables === true) front.push({ kind: 'frontmatter', fmKind: 'list-of-tables', entries: tableEntriesOf(blocks) });
  const abbreviations = matter.abbreviations?.trim() ?? '';
  if (abbreviations !== '') front.push({ kind: 'frontmatter', fmKind: 'abbreviations', text: abbreviations });
  blocks.splice(options.titlePage ? 1 : 0, 0, ...front);

  const appendix = matter.appendix?.trim() ?? '';
  if (appendix !== '') blocks.push({ kind: 'backmatter', bmKind: 'appendix', text: appendix });
  if (matter.declarationPage === true) {
    const heading = matter.declarationHeading?.trim() ?? '';
    const text = matter.declaration?.trim() ?? '';
    blocks.push({
      kind: 'backmatter',
      bmKind: 'declaration',
      ...(heading === '' ? {} : { heading }),
      ...(text === '' ? {} : { text }),
      signatureLine: true,
    });
  }
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

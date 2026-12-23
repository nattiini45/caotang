/**
 * The splitter's walk (import-core.md §3): blocks and their roles become the proposed tree of Parts, chapters and scenes, front
 * and back matter, and which chunk owns each block. Footnotes, comments and deleted text then go to the chunk that owns their
 * block; what has no home is kept under "Unreferenced notes" (decision 3).
 */
import type { Survey } from './detect.js';
import { blockMd, type Fact } from './facts.js';
import type { ImportBlock, ImportDocument } from './model.js';
import type { Role, Roles } from './roles.js';
import type { ChunkDestination, SplitLabels } from './rules.js';
import type { ProposedChunk, ProposedDoc, ProposedFolder, ProposedNode } from './split.js';

interface Chunk {
  id: string;
  title: string;
  startBlock: number;
  endBlock: number;
  parts: string[];
  words: number;
  footnotes: string[];
  notes: string[];
  /** A break waiting for content: written as `***` only between content. */
  pendingBreak: boolean;
  /** Blocks this chunk owns (for moving them when an empty chunk is dropped). */
  owned: number[];
  /** A part's own text before its first chapter, rather than a scene. */
  text: boolean;
}

function newChunk(id: string, title: string, start: number, text = false): Chunk {
  return { id, title, startBlock: start, endBlock: start, parts: [], words: 0, footnotes: [], notes: [], pendingBreak: false, owned: [], text };
}

function chunkBody(c: Chunk): string {
  const body = c.parts.join('\n\n');
  return c.footnotes.length ? `${body}${body ? '\n\n' : ''}${c.footnotes.join('\n')}` : body;
}

function proposedChunk(c: Chunk, kind: ProposedChunk['kind'], destination: ChunkDestination): ProposedChunk {
  const out: ProposedChunk = { id: c.id, kind, title: c.title, body: chunkBody(c), startBlock: c.startBlock, endBlock: c.endBlock, words: c.words, destination };
  if (c.notes.length) out.notes = c.notes.join('\n\n');
  return out;
}

function footnoteDefinition(label: string, md: string): string {
  const lines = md.trim().split('\n');
  return `[^${label}]: ${lines.map((l, k) => (k === 0 || !l.trim() ? l : `    ${l}`)).join('\n')}`;
}

export function validIndex(i: number, n: number): boolean {
  return Number.isInteger(i) && i >= 0 && i < n;
}

function commentNote(cm: { md: string; author?: string }): string {
  return cm.author ? `${cm.author}: ${cm.md}` : cm.md;
}

function lastChunkId(tree: ProposedNode[], back: ProposedChunk[]): string | undefined {
  if (back.length) return back[back.length - 1]?.id;
  for (let k = tree.length - 1; k >= 0; k--) {
    const node = tree[k] as ProposedNode;
    if (node.kind === 'doc') return node.id;
    const inner = lastChunkId(node.children, []);
    if (inner) return inner;
  }
  return undefined;
}

export interface Orphans {
  nodeId?: string;
  footnotes: { blockIndex: number; label: string }[];
  comments: number[];
  deletions: number[];
}

export interface Built {
  tree: ProposedNode[];
  front?: ProposedChunk;
  back: ProposedChunk[];
  owner: (string | undefined)[];
  partCount: number;
  reached: Set<number>;
  placed: { footnotes: number; comments: number; deletions: number };
  orphans: Orphans;
}

export function buildTree(doc: ImportDocument, s: Survey, roles: Roles, labels: SplitLabels): Built {
  const { blocks, facts, rules } = s;
  const hasStructure = roles.some((r) => r && (r.type === 'chapter' || r.type === 'part'));
  const n = blocks.length;
  const tree: ProposedNode[] = [];
  const back: ProposedChunk[] = [];
  const owner: (string | undefined)[] = new Array(n);
  const reached = new Set<number>();
  const flatten = rules.parts === 'flatten';
  let partCount = 0;

  let front: Chunk | null = null;
  let backChunk: Chunk | null = null;
  let part: ProposedFolder | null = null;
  const partStack: ProposedFolder[] = [];
  let chapter: ProposedFolder | null = null;
  let scene: Chunk | null = null;
  /** Before the first boundary (front matter), in the body, or in back matter. */
  let mode: 'front' | 'body' | 'back' = hasStructure ? 'front' : 'body';
  const pendingOwners: number[] = [];
  const chunkById = new Map<string, Chunk>();

  if (!hasStructure) {
    chapter = { kind: 'folder', id: 'chapter-0', role: 'chapter', title: labels.manuscript, startBlock: 0, words: 0, children: [] };
    tree.push(chapter);
  }

  const closeScene = (): void => {
    if (!scene) return;
    const sc = scene;
    scene = null;
    if (sc.parts.length === 0 && !sc.title) {
      // Untitled and empty (only break markers): nothing to keep. Its blocks move on to the next chunk.
      pendingOwners.push(...sc.owned);
      return;
    }
    const docNode: ProposedDoc = {
      kind: 'doc',
      id: sc.id,
      role: sc.text ? 'text' : 'scene',
      title: sc.title,
      body: chunkBody(sc),
      startBlock: sc.startBlock,
      endBlock: sc.endBlock,
      words: sc.words,
    };
    chunkById.set(sc.id, sc);
    if (sc.text) {
      if (part && !flatten) part.children.push(docNode);
      else tree.push(docNode);
    } else if (chapter) chapter.children.push(docNode);
  };
  /** A part, chapter or back-matter boundary closes the open chapter and any back matter. */
  const closeBoundary = (): void => {
    closeScene();
    chapter = null;
    if (mode === 'back' && backChunk) {
      chunkById.set(backChunk.id, backChunk);
      back.push(proposedChunk(backChunk, 'back', rules.backMatter));
      backChunk = null;
    }
  };
  /** The boundary at block `i` starts the body or back matter. */
  const enter = (i: number, next: typeof mode): void => {
    reached.add(i);
    closeBoundary();
    mode = next;
  };

  const target = (i: number): Chunk => {
    if (mode === 'front') {
      if (!front) front = newChunk('front', labels.beforeChapterOne, i);
      return front;
    }
    if (mode === 'back') return backChunk as Chunk;
    // Before a part's first chapter, the part's own text.
    scene ??= chapter ? newChunk(`scene-${i}`, '', i) : newChunk(`text-${i}`, part ? part.title : '', i, true);
    return scene;
  };
  const own = (c: Chunk, i: number): void => {
    for (const k of pendingOwners) {
      owner[k] = c.id;
      c.owned.push(k);
    }
    pendingOwners.length = 0;
    owner[i] = c.id;
    c.owned.push(i);
  };
  /** A boundary's block that is its title or marker waits for the chunk after it; true when it is not content. */
  const consumed = (role: Role, i: number): boolean => {
    if (role.consume) pendingOwners.push(i);
    return role.consume;
  };

  /** What each boundary does at its block; true when the block is the boundary's own and not content. */
  const boundaries: { readonly [K in Role['type']]: (role: Role, i: number) => boolean } = {
    part: (role, i) => {
      enter(i, 'body');
      partCount++;
      const depth = role.partDepth ?? 0;
      part = { kind: 'folder', id: `part-${i}`, role: 'part', title: role.title ?? '', startBlock: i, words: 0, children: [] };
      if (!flatten) {
        partStack.length = depth;
        const parent = depth > 0 ? partStack[depth - 1] : undefined;
        if (parent !== undefined) parent.children.push(part);
        else tree.push(part);
        partStack[depth] = part;
      }
      pendingOwners.push(i);
      return true;
    },
    chapter: (role, i) => {
      enter(i, 'body');
      if (role.topLevel) {
        part = null;
        partStack.length = 0;
      } else if (!flatten && role.partDepth !== undefined) {
        partStack.length = role.partDepth;
        part = role.partDepth === 0 ? null : (partStack[role.partDepth - 1] ?? null);
      }
      const folder: ProposedFolder = { kind: 'folder', id: `chapter-${i}`, role: 'chapter', title: role.title ?? '', startBlock: i, words: 0, children: [] };
      chapter = folder;
      if (part && flatten) folder.keywords = [part.title];
      if (part && !flatten) part.children.push(folder);
      else tree.push(folder);
      return consumed(role, i);
    },
    back: (role, i) => {
      enter(i, 'back');
      part = null;
      partStack.length = 0;
      backChunk = newChunk(`back-${i}`, role.title ?? '', i);
      own(backChunk, i);
      return true;
    },
    scene: (role, i) => {
      // A scene role in front or back matter, or in a part's own text, is not a split: the block is written as content.
      if (mode !== 'body' || !chapter) return false;
      reached.add(i);
      closeScene();
      scene = newChunk(`scene-${i}`, role.consume && role.reason.source === 'heading' ? (role.title ?? '') : '', i);
      return consumed(role, i);
    },
  };

  for (let i = 0; i < n; i++) {
    const b = blocks[i] as ImportBlock;
    const f = facts[i] as Fact;
    if (s.skipped(i)) {
      if (s.toc.has(i) && !rules.skipToc && f.text) {
        const c = target(i);
        own(c, i);
        c.parts.push(b.kind === 'heading' || b.kind === 'para' ? b.md : f.text);
        c.endBlock = i;
      } else pendingOwners.push(i);
      continue;
    }
    const role = roles[i];
    if (role !== undefined && boundaries[role.type](role, i)) continue;

    // Content.
    if (b.kind === 'pagebreak' || f.empty) continue;
    const c = target(i);
    own(c, i);
    c.endBlock = i;
    if (f.marker !== null && b.kind !== 'image' && b.kind !== 'other') {
      // An unsplit break: `***` between content (project-format.md §3), never at the start or end of a chunk.
      if (c.parts.length > 0) c.pendingBreak = true;
      continue;
    }
    if (c.pendingBreak) {
      c.parts.push('***');
      c.pendingBreak = false;
    }
    if (b.kind === 'image') c.parts.push(`![${b.alt.replace(/[[\]]/gu, '')}](${b.assetRef})`);
    else if (b.kind !== 'break') c.parts.push(b.md);
    c.words += f.words;
  }
  closeBoundary();

  // Blocks still waiting for an owner (a title or a heading at the very end) go to the last chunk, or the first one.
  const frontChunk = front as Chunk | null;
  if (pendingOwners.length > 0) {
    const lastId = lastChunkId(tree, back) ?? frontChunk?.id;
    if (lastId) for (const k of pendingOwners) owner[k] = lastId;
  }
  // Title and TOC blocks belong to the front matter when there is one.
  if (frontChunk) {
    if (s.titleIndex >= 0) owner[s.titleIndex] = frontChunk.id;
    for (const k of s.toc) owner[k] = frontChunk.id;
  }

  const allChunks = new Map(chunkById);
  if (frontChunk) allChunks.set(frontChunk.id, frontChunk);
  const { placed, orphans } = placeNotes(doc, owner, allChunks, labels, lastChunkId(tree, []) ?? lastChunkId([], back) ?? frontChunk?.id);

  // Re-render bodies and notes now the side tables are in.
  const render = (node: ProposedDoc | ProposedChunk): void => {
    const c = allChunks.get(node.id);
    if (!c) return;
    node.body = chunkBody(c);
    if (c.notes.length) node.notes = c.notes.join('\n\n');
  };
  const patch = (node: ProposedNode): void => (node.kind === 'doc' ? render(node) : node.children.forEach(patch));
  tree.forEach(patch);
  back.forEach(render);

  // Word totals.
  const sum = (node: ProposedNode): number => {
    if (node.kind === 'doc') return node.words;
    node.words = node.children.reduce((a, child) => a + sum(child), 0);
    return node.words;
  };
  tree.forEach(sum);

  const frontOut = frontChunk ? proposedChunk(frontChunk, 'front', rules.frontMatter) : undefined;
  const keepFront = frontOut !== undefined && (frontOut.body || frontOut.notes);
  return { tree, ...(keepFront ? { front: frontOut } : {}), back, owner, partCount, reached, placed, orphans };
}

/** The chunk that owns block `i`, else the nearest block before it with an owner, else after. */
function nearestOwner(owner: (string | undefined)[], i: number): string | undefined {
  if (!validIndex(i, owner.length)) return undefined;
  for (let k = i; k >= 0; k--) if (owner[k]) return owner[k];
  for (let k = i + 1; k < owner.length; k++) if (owner[k]) return owner[k];
  return undefined;
}

/**
 * Footnotes go to the scene that holds their reference, comments and deleted text to the chunk that owns their block (decision 3).
 * What has no home is kept under "Unreferenced notes" on `orphanHome` and counted apart: nothing an import removes is lost silently.
 */
function placeNotes(
  doc: ImportDocument,
  owner: (string | undefined)[],
  chunks: Map<string, Chunk>,
  labels: SplitLabels,
  orphanHome: string | undefined,
): { placed: Built['placed']; orphans: Orphans } {
  const { blocks } = doc;
  const n = blocks.length;
  const md = (i: number): string => blockMd(blocks[i] as ImportBlock);
  const placed = { footnotes: 0, comments: 0, deletions: 0 };
  const orphanFootnotes: { blockIndex: number; label: string; md: string }[] = [];
  const orphanComments: { blockIndex: number; md: string; author?: string }[] = [];
  const orphanDeletions: { blockIndex: number; text: string }[] = [];
  // Label → first block holding `[^label]`, built once and only when a definition is not on its reference's block (linear time).
  let refIndex: Map<string, number> | undefined;
  const referenceIndex = (): Map<string, number> => {
    const map = new Map<string, number>();
    for (let i = 0; i < n; i++) for (const [, label, close] of md(i).matchAll(/\[\^([^\]\s]*)(\]?)/gu)) if (label && close && !map.has(label)) map.set(label, i);
    return map;
  };
  for (const fn of doc.footnotes ?? []) {
    let holder = validIndex(fn.blockIndex, n) && md(fn.blockIndex).includes(`[^${fn.label}]`) ? fn.blockIndex : -1;
    // A reader that keyed the definition to the wrong block: the block that really holds the reference wins.
    if (holder < 0) holder = (refIndex ??= referenceIndex()).get(fn.label) ?? -1;
    const id = holder >= 0 ? owner[holder] : undefined;
    const c = id ? chunks.get(id) : undefined;
    if (c) {
      c.footnotes.push(footnoteDefinition(fn.label, fn.md));
      placed.footnotes++;
    } else orphanFootnotes.push(fn);
  }
  // A comment or deletion on a block that carries no text (an empty paragraph, a page break) goes with the nearest block before it, else after.
  const noteOn = <T extends { blockIndex: number }>(item: T, note: string, count: 'comments' | 'deletions', orphaned: T[]): void => {
    const id = nearestOwner(owner, item.blockIndex);
    const c = id ? chunks.get(id) : undefined;
    if (c) {
      c.notes.push(note);
      placed[count]++;
    } else orphaned.push(item);
  };
  for (const cm of doc.comments ?? []) noteOn(cm, commentNote(cm), 'comments', orphanComments);
  for (const del of doc.deletions ?? []) noteOn(del, labels.deletion(del.text), 'deletions', orphanDeletions);

  let home: string | undefined;
  if (orphanFootnotes.length || orphanComments.length || orphanDeletions.length) {
    const c = orphanHome ? chunks.get(orphanHome) : undefined;
    if (c) {
      home = orphanHome;
      const lines = [
        ...orphanFootnotes.map((fn) => `${labels.footnote(fn.label)}: ${fn.md.trim()}`),
        ...orphanComments.map(commentNote),
        ...orphanDeletions.map((del) => labels.deletion(del.text.trim())),
      ];
      c.notes.push(`**${labels.unreferencedNotes}**\n\n${lines.join('\n\n')}`);
    }
  }
  return {
    placed,
    orphans: {
      ...(home ? { nodeId: home } : {}),
      footnotes: orphanFootnotes.map((fn) => ({ blockIndex: fn.blockIndex, label: fn.label })),
      comments: orphanComments.map((cm) => cm.blockIndex),
      deletions: orphanDeletions.map((del) => del.blockIndex),
    },
  };
}

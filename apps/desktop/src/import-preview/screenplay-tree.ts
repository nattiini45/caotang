/**
 * The screenplay structure every screenplay-file preview shares: Fountain sections nest by depth, and each scene is a screenplay
 * document under its section. Highland adds package pictures through the hooks; Fountain and Final Draft use the same tree directly.
 */

import { t } from '@lingui/core/macro';
import { IMPORT_TREE_TITLE_MAX } from '@caotang/bus';
import type { ImportedScene, ImportedScript } from '@caotang/screenplay';

import type { PreviewBlock, PreviewMarker, PreviewNode } from './model.js';

interface DraftNode {
  id: string;
  role: 'part' | 'chapter' | 'scene';
  title: string;
  startBlock: number;
  endBlock: number;
  words: number;
  children: DraftNode[];
  body?: string;
  synopsis?: string;
  kind?: 'screenplay';
  fields?: Readonly<Record<string, string | readonly string[]>>;
}

export interface ScreenplayTreeToken {
  readonly ref: string;
  readonly name: string;
}

export interface ScreenplayTreeOptions {
  /** Rewrites a scene body before it is shown and committed (Highland's package picture refs). */
  readonly rewriteBody?: (body: string) => string;
  /** Picture tokens an importing package carries; tokens no rewritten body uses are gathered into one Pictures chapter. */
  readonly pictureTokens?: readonly ScreenplayTreeToken[];
  readonly pictures?: boolean;
  /** Source metadata a scene carries into the preview's fields (a Final Draft scene colour as its label). */
  readonly sceneExtras?: (scene: ImportedScene) => Partial<Pick<PreviewNode, 'fields'>>;
}

export interface ScreenplayTreePlan {
  readonly blocks: PreviewBlock[];
  readonly markers: PreviewMarker[];
  readonly tree: PreviewNode[];
  readonly scenes: number;
  readonly chapters: number;
  readonly parts: number;
  readonly words: number;
  /** Preview nodes before exclusions, for the shared commit-limit preflight. */
  readonly nodes: number;
  /** Titles shortened because the binder's title limit cannot hold them. */
  readonly losses: readonly string[];
}

function wordsIn(text: string): number {
  return text.split(/\s+/).filter((word) => word !== '').length;
}

/** The Fountain structure as the preview's tree: sections nest by depth, each scene is a screenplay document under its section. */
export function screenplayScriptPlan(script: ImportedScript, options: ScreenplayTreeOptions = {}): ScreenplayTreePlan {
  const blocks: PreviewBlock[] = [];
  const markers: PreviewMarker[] = [];
  const root: DraftNode[] = [];
  const open: { readonly depth: number; readonly node: DraftNode }[] = [];
  let loose: DraftNode | null = null;
  let scenes = 0;
  let chapters = 0;
  let parts = 0;
  let words = 0;
  let sectionIndex = 0;
  let sceneIndex = 0;
  let bodyText = '';
  const losses: string[] = [];

  const fitTitle = (title: string): string => {
    if ([...title].length <= IMPORT_TREE_TITLE_MAX) return title;
    const value = String(IMPORT_TREE_TITLE_MAX);
    losses.push(t`“${title}” is too long; text after ${value} characters is left out.`);
    return [...title].slice(0, IMPORT_TREE_TITLE_MAX).join('');
  };
  const fitSynopsis = (synopsis: string, title: string): string => {
    if ([...synopsis].length <= 2000) return synopsis;
    const value = '2000';
    losses.push(t`The synopsis of “${title}” is too long; text after ${value} characters is left out.`);
    return [...synopsis].slice(0, 2000).join('');
  };

  const siblingsAt = (depth: number): DraftNode[] => {
    while (open.length > 0 && (open[open.length - 1]?.depth ?? 0) >= depth) open.pop();
    return open.length > 0 ? (open[open.length - 1] as { node: DraftNode }).node.children : root;
  };

  for (const node of script.nodes) {
    if (node.kind === 'section') {
      const siblings = siblingsAt(node.depth);
      const startBlock = blocks.length;
      const title = fitTitle(node.title.trim() === '' ? t`Untitled` : node.title);
      blocks.push({ kind: 'heading', text: title });
      markers.push({ blockIndex: startBlock, kind: node.depth === 1 ? 'part' : 'chapter', reason: t({ message: `the section “${{ name: title }}”`, comment: 'Why the import preview split here; the value is the Fountain or Final Draft section title.' }) });
      if (node.synopsis !== '') blocks.push({ kind: 'para', text: node.synopsis });
      const chapter: DraftNode = {
        id: `section-${sectionIndex++}`,
        role: node.depth === 1 ? 'part' : 'chapter',
        title,
        startBlock,
        endBlock: Math.max(startBlock, blocks.length - 1),
        words: 0,
        children: [],
        ...(node.synopsis === '' ? {} : { synopsis: fitSynopsis(node.synopsis, title) }),
      };
      siblings.push(chapter);
      open.push({ depth: node.depth, node: chapter });
      if (node.depth === 1) parts += 1;
      else chapters += 1;
      continue;
    }

    // A scene: under the innermost open section, or one chapter the import makes for the scenes before the first section.
    let siblings: DraftNode[];
    if (open.length > 0) siblings = (open[open.length - 1] as { node: DraftNode }).node.children;
    else {
      if (loose === null) {
        loose = { id: 'loose-scenes', role: 'chapter', title: t`Imported scenes`, startBlock: blocks.length, endBlock: blocks.length, words: 0, children: [] };
        root.push(loose);
        chapters += 1;
      }
      siblings = loose.children;
    }
    const body = options.rewriteBody?.(node.body) ?? node.body;
    bodyText += `${body}\n`;
    const startBlock = blocks.length;
    const lines = body.split('\n').filter((line) => line.trim() !== '');
    lines.forEach((line, i) => {
      blocks.push({ kind: i === 0 && node.heading !== null ? 'heading' : 'para', text: line });
    });
    if (node.heading !== null) markers.push({ blockIndex: startBlock, kind: 'scene', reason: t({ message: `the scene heading “${{ name: node.heading }}”`, comment: 'Why the import preview split here; the value is the screenplay scene heading.' }) });
    const sceneWords = wordsIn(body);
    words += sceneWords;
    const title = fitTitle(node.nodeTitle ?? node.title);
    const scene: DraftNode = {
      id: `scene-${sceneIndex++}`,
      role: 'scene',
      title,
      startBlock,
      endBlock: Math.max(startBlock, blocks.length - 1),
      words: sceneWords,
      children: [],
      body,
      kind: 'screenplay',
      ...(node.synopsis === '' ? {} : { synopsis: fitSynopsis(node.synopsis, title) }),
      ...(options.sceneExtras?.(node) ?? {}),
    };
    siblings.push(scene);
    scenes += 1;
  }

  // Pictures the script does not place: a chapter of their own, so they ride along too (the keep-everything rule).
  const tokens = options.pictureTokens ?? [];
  const unplaced = options.pictures === true ? tokens.filter((token) => !bodyText.includes(`](${token.ref})`)) : [];
  if (unplaced.length > 0) {
    const startBlock = blocks.length;
    blocks.push({ kind: 'heading', text: t`Pictures` });
    for (const token of unplaced) blocks.push({ kind: 'image', text: token.name });
    const body = unplaced.map((token) => `![${token.name}](${token.ref})`).join('\n\n');
    const scene: DraftNode = { id: 'pictures-scene', role: 'scene', title: t`Pictures`, startBlock, endBlock: Math.max(startBlock, blocks.length - 1), words: 0, children: [], body, kind: 'screenplay' };
    root.push({ id: 'pictures', role: 'chapter', title: t`Pictures`, startBlock, endBlock: Math.max(startBlock, blocks.length - 1), words: 0, children: [scene] });
    chapters += 1;
    scenes += 1;
  }

  // A folder's selection range reaches through every descendant, so clicking a scene inside it selects that scene.
  const extendRanges = (nodes: DraftNode[]): number => {
    let end = 0;
    for (const node of nodes) {
      node.endBlock = Math.max(node.endBlock, extendRanges(node.children));
      end = Math.max(end, node.endBlock);
    }
    return end;
  };
  extendRanges(root);
  const countNodes = (nodes: readonly DraftNode[]): number => nodes.reduce((sum, node) => sum + 1 + countNodes(node.children), 0);

  return { blocks, markers, tree: root, scenes, chapters, parts, words, nodes: countNodes(root), losses };
}

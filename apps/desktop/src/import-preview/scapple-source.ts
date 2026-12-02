/**
 * The Scapple import on the shared preview (#295): one board document, cards grouped by their background shapes, or a
 * writer-chosen note style classified into codex entries. The `.scap` XML itself is read in the reader Worker; this source owns
 * only the mapping and the preview's re-plans. Typed relations are the arrows; undirected lines stay as text because Caotang
 * relations are directed.
 */
/* lingui-set comment="The Scapple import. Interpolated values: file, title, value and count." */

import { plural, t } from '@lingui/core/macro';
import type { ScappleBoard, ScappleError, ScappleLoss, ScappleNote } from '@caotang/import-scapple';
import { codexImportCommands, CODEX_RELATION_MAX, IMPORT_TREE_PICTURES_MAX, IMPORT_TREE_TEXT_MAX } from '@caotang/bus';
import { escapePlainMarkdown } from '@caotang/import-read/text';

import { formatCount } from '../i18n/locale.js';
import type { ImportPreviewSource, PreviewBlock, PreviewCodexRow, PreviewNode, PreviewPlan, PreviewSettings, ScanExtra } from './model.js';
import { ReaderHost } from './reader-host.js';

const MODE = 'scapple-mode';
const STYLE = 'scapple-style';
const TYPE = 'scapple-type';
const words = (text: string): number => text.split(/\s+/).filter((word) => word !== '').length;
const noteTitle = (note: ScappleNote): string => {
  const id = note.id;
  return note.text.trim().split('\n')[0]?.trim().slice(0, 80) || note.image?.name || t`Note ${id}`;
};
const noteCiteQuote = (note: ScappleNote): string => escapePlainMarkdown(note.text.trim().split('\n')[0]?.trim().slice(0, 80) || note.image?.name || t`(empty note)`);
const sorted = (notes: readonly ScappleNote[]): ScappleNote[] => [...notes].sort((left, right) => left.y - right.y || left.x - right.x || left.id - right.id);
const escapePlainMarkdownLines = (text: string): string => text.split('\n').map((line) => escapePlainMarkdown(line)).join('\n');
const noteImageRef = (board: ScappleBoard, note: ScappleNote): string => `import:scapple-${board.notes.indexOf(note)}`;

export function scappleErrorText(error: ScappleError): string {
  if (error.kind === 'bad-xml') {
    const message = error.message;
    return t`This Scapple board could not be read: ${message}`;
  }
  if (error.kind === 'not-scapple') return t`This file is not a Scapple board.`;
  if (error.kind === 'unsupported-version') {
    const version = error.version;
    return t`This Scapple board uses version ${version}, which this import does not know.`;
  }
  if (error.kind === 'too-large') return t`This Scapple board is too large to import.`;
  return t`This Scapple board carries no notes.`;
}

export function scappleLossText(loss: ScappleLoss): string {
  const title = loss.title ?? '';
  const value = loss.value ?? '';
  if (loss.subject === 'dangling-connection') return t`Connections from “${title}” name missing notes ${value}.`;
  if (loss.subject === 'duplicate-id') return t`Note id ${value} is used more than once; both notes import, but connections to it may be ambiguous.`;
  if (loss.subject === 'invalid-note') return t`A note without a valid numeric id was left out.`;
  if (loss.subject === 'truncated-text') return t`The text of ${title} is too long; text after ${value} characters is left out.`;
  if (loss.subject === 'truncated-connections') return t`${title} has more than ${value} connections in one list; the rest are left out.`;
  if (loss.subject === 'invalid-connection') return t`Connection entries of “${title}” are not numeric ids or ranges and were left out.`;
  if (loss.subject === 'invalid-image') return t`The image “${title}” is not valid base64, so it was left out.`;
  if (loss.subject === 'unsupported-image') {
    return loss.detail === 'size'
      ? t`The image “${title}” is too large, so it was left out.`
      : t`The image “${title}” is not a PNG, JPEG or WebP picture, so it is named but not imported.`;
  }
  if (loss.subject === 'formatting') return t`Inline bold, italic and font ranges in Scapple notes are flattened to plain text.`;
  if (loss.subject === 'board-settings') return t`Scapple board display and print settings are not imported.`;
  if (loss.subject === 'appearance') return t`Positions, colours, borders, fonts and alignment of the notes are not kept; reading order, background-shape grouping and the chosen style classification carry the board's structure.`;
  if (loss.subject === 'inferred-style') return t`Scapple does not store a style reference on its notes, so style membership is inferred by matching the file's style properties against each note's appearance.`;
  return t`XML warnings stayed literal, beginning with ${value}.`;
}

function noteMarkdown(board: ScappleBoard, note: ScappleNote, includeImage = true): string {
  const text = note.text.trim() === '' && note.image !== undefined ? note.image.name : note.text.trim();
  const escaped = escapePlainMarkdownLines(text === '' ? t`(empty note)` : text);
  return note.image?.supported === true && includeImage ? `${escaped}\n\n![${escapePlainMarkdown(note.image.name)}](${noteImageRef(board, note)})` : escaped;
}

function connectionLines(board: ScappleBoard, note: ScappleNote, forBoard = false): readonly string[] {
  const byId = new Map(board.notes.map((candidate) => [candidate.id, candidate] as const));
  const names = new Map(board.notes.map((candidate) => [candidate.id, noteTitle(candidate)]));
  const lines: string[] = [];
  for (const target of [...new Set(note.pointsTo)]) {
    const name = names.get(target);
    if (name !== undefined) lines.push(`- → ${escapePlainMarkdown(name)}`);
  }
  for (const target of [...new Set(note.connected)]) {
    const name = names.get(target);
    const other = byId.get(target);
    const incoming = other?.pointsTo.includes(note.id) === true;
    if (incoming) {
      if (!forBoard) lines.push(`- ← ${escapePlainMarkdown(name ?? `Note ${target}`)}`);
      continue;
    }
    if (note.pointsTo.includes(target) || name === undefined) continue;
    if (forBoard && other?.connected.includes(note.id) === true && target < note.id) continue;
    lines.push(`- — ${escapePlainMarkdown(name)}`);
  }
  return lines;
}

function notePage(board: ScappleBoard, note: ScappleNote, includeImage = true): string {
  const connections = connectionLines(board, note);
  const heading = t`Connections`;
  return `${noteMarkdown(board, note, includeImage)}${connections.length === 0 ? '' : `\n\n## ${heading}\n\n${connections.join('\n')}`}`;
}

function pushBlocks(body: string, blocks: PreviewBlock[]): void {
  for (const line of body.split('\n')) {
    if (line.trim() === '') continue;
    if (line.startsWith('## ')) blocks.push({ kind: 'heading', text: line.slice(3) });
    else if (line.startsWith('![')) blocks.push({ kind: 'image', text: line });
    else blocks.push({ kind: 'para', text: line });
  }
}

interface TextBudget {
  remaining: number;
  truncated: number;
  omitted: number;
}

const freshTextBudget = (limit = IMPORT_TREE_TEXT_MAX): TextBudget => ({ remaining: limit, truncated: 0, omitted: 0 });

function fitBody(body: string, budget: TextBudget): string {
  // Canonical serialization ends a non-empty document in one newline. Charge it here so text that fits the preview still fits the commit.
  const charge = (text: string): number => text.length + (text === '' ? 0 : 1);
  if (charge(body) <= budget.remaining) {
    budget.remaining -= charge(body);
    return body;
  }
  const available = budget.remaining - 1;
  if (available <= 0) {
    budget.omitted += 1;
    return '';
  }
  let kept = '';
  for (const block of body.split('\n\n')) {
    const candidate = kept === '' ? block : `${kept}\n\n${block}`;
    if (candidate.length > available) break;
    kept = candidate;
  }
  if (kept === '') budget.omitted += 1;
  else if (kept !== body) budget.truncated += 1;
  budget.remaining -= charge(kept);
  return kept;
}

function shapeOf(board: ScappleBoard, note: ScappleNote): number | undefined {
  const x = note.x + note.width / 2;
  const y = note.y + note.height / 2;
  const containing = board.shapes.filter((shape) => x >= shape.x && y >= shape.y && x <= shape.x + shape.width && y <= shape.y + shape.height);
  return containing.sort((left, right) => left.width * left.height - right.width * right.height)[0]?.id;
}

function codexSelection(board: ScappleBoard, settings: PreviewSettings): { readonly style: string; readonly type: string; readonly notes: readonly ScappleNote[] } {
  const style = settings.chips[STYLE] ?? board.styles[0]?.name ?? '';
  const type = settings.chips[TYPE] ?? 'character';
  return { style, type, notes: sorted(board.notes.filter((note) => note.styles.includes(style))) };
}

function cardNodes(board: ScappleBoard, notes: readonly ScappleNote[], blocks: PreviewBlock[], includeImage: (note: ScappleNote) => boolean, budget: TextBudget): readonly PreviewNode[] {
  const groups = new Map<number | undefined, ScappleNote[]>();
  for (const note of notes) {
    const shape = shapeOf(board, note);
    groups.set(shape, [...(groups.get(shape) ?? []), note]);
  }
  const tree: PreviewNode[] = [];
  for (const [shape, grouped] of groups.entries()) {
    const children = sorted(grouped).map((note) => {
      const body = fitBody(notePage(board, note, includeImage(note)), budget);
      const start = blocks.length;
      pushBlocks(body, blocks);
      return {
        id: `scapple-note-${note.id}`,
        role: 'back' as const,
        title: noteTitle(note),
        startBlock: start,
        endBlock: Math.max(start, blocks.length - 1),
        words: words(body),
        body,
        synopsis: note.text.trim(),
        place: 'research' as const,
      };
    });
    if (shape === undefined) tree.push(...children);
    else if (children.length > 0) {
      tree.push({
        id: `scapple-shape-${shape}`,
        role: 'container',
        title: t`Scapple group ${shape}`,
        startBlock: children[0]?.startBlock ?? 0,
        endBlock: children.at(-1)?.endBlock ?? 0,
        words: 0,
        place: 'research',
        children,
      });
    }
  }
  return tree;
}

/** A Scapple board in the shared preview. */
export function scapplePreviewSource(fileName: string, bytes: Uint8Array): ImportPreviewSource {
  const host = new ReaderHost();
  let board: ScappleBoard | null = null;
  let loaded = false;

  const imageRows = () => {
    const current = board;
    if (current === null) return [];
    return current.notes.flatMap((note) => {
      const image = note.image;
      return image?.supported === true ? [{ ref: noteImageRef(current, note), name: image.name, bytes: image.bytes.length, alt: image.name, data: () => image.bytes }] : [];
    });
  };
  const images = () => imageRows().slice(0, IMPORT_TREE_PICTURES_MAX);
  let keptImageCache: { readonly source: ScappleBoard; readonly notes: ReadonlySet<ScappleNote> } | undefined;
  const includeImage = (note: ScappleNote) => {
    const current = board;
    if (current === null || note.image?.supported !== true) return false;
    if (keptImageCache?.source !== current) {
      keptImageCache = { source: current, notes: new Set(current.notes.filter((candidate) => candidate.image?.supported === true).slice(0, IMPORT_TREE_PICTURES_MAX)) };
    }
    return keptImageCache.notes.has(note);
  };

  const build = (settings: PreviewSettings): { readonly tree: readonly PreviewNode[]; readonly blocks: readonly PreviewBlock[]; readonly textBudget: TextBudget } => {
    if (board === null) return { tree: [], blocks: [], textBudget: freshTextBudget() };
    const current = board;
    const blocks: PreviewBlock[] = [];
    const mode = settings.chips[MODE] ?? 'board';
    const budget = freshTextBudget();
    if (mode === 'board') {
      const notes = sorted(current.notes);
      const bodies = notes.map((note) => noteMarkdown(current, note, includeImage(note)));
      const connections = notes.flatMap((note) => {
        const lines = connectionLines(current, note, true);
        return lines.length === 0 ? [] : [`- ${escapePlainMarkdown(noteTitle(note))}`, ...lines.map((line) => `  ${line}`)];
      });
      const heading = t`Connections`;
      const joined = `${bodies.join('\n\n')}${connections.length === 0 ? '' : `\n\n## ${heading}\n\n${connections.join('\n')}`}`;
      const body = fitBody(joined, budget);
      const start = blocks.length;
      pushBlocks(body, blocks);
      return {
        blocks,
        textBudget: budget,
        tree: [{
          id: 'scapple-board',
          role: 'back',
          title: t`Scapple: ${{ file: fileName.replace(/\.scap$/i, '') }}`,
          startBlock: start,
          endBlock: Math.max(start, blocks.length - 1),
          words: words(body),
          body,
          place: 'research',
        }],
      };
    }
    if (mode === 'cards') return { blocks, textBudget: budget, tree: cardNodes(current, current.notes, blocks, includeImage, budget) };
    const selected = codexSelection(current, settings).notes;
    const selectedNotes = new Set(selected);
    return { blocks, textBudget: budget, tree: cardNodes(current, current.notes.filter((note) => !selectedNotes.has(note)), blocks, includeImage, budget) };
  };

  const plan = (settings: PreviewSettings): PreviewPlan => {
    const { tree, blocks, textBudget } = build(settings);
    const losses = (board?.losses ?? []).map((loss) => ({ message: scappleLossText(loss), ...(loss.count === undefined ? {} : { count: loss.count }) }));
    if (board !== null && board.notes.some((note) => note.connected.length > 0)) {
      losses.push((settings.chips[MODE] ?? 'board') === 'codex'
        ? { message: t`Undirected Scapple lines are written as text; only arrows become typed codex relations.` }
        : { message: t`Scapple connections and arrows are written as text in this mode; typed codex relations need the style-classified mode.` });
    }
    if (board !== null && (settings.chips[MODE] ?? 'board') === 'codex') {
      const ids = new Set(board.notes.map((note) => note.id));
      if (board.notes.some((note) => new Set(note.pointsTo.filter((target) => ids.has(target))).size > CODEX_RELATION_MAX)) {
        const relationCap = CODEX_RELATION_MAX;
        losses.push({ message: t`Only the first ${relationCap} arrows from one note become typed codex relations; the rest stay as text.` });
      }
    }
    let pageBudget: TextBudget | undefined;
    if (board !== null && (settings.chips[MODE] ?? 'board') === 'codex') {
      pageBudget = freshTextBudget(codexImportCommands.CODEX_IMPORT_PAGES_TEXT_MAX);
      for (const note of codexSelection(board, settings).notes) fitBody(notePage(board, note, includeImage(note)), pageBudget);
    }
    if (textBudget.truncated + textBudget.omitted + (pageBudget?.truncated ?? 0) + (pageBudget?.omitted ?? 0) > 0) {
      const title = fileName;
      const value = formatCount(IMPORT_TREE_TEXT_MAX);
      losses.push({ message: t`The text of ${title} is too long; text after ${value} characters is left out.` });
    }
    const omittedImages = board === null ? 0 : imageRows().length - IMPORT_TREE_PICTURES_MAX;
    if (omittedImages > 0) losses.push({ message: t`Some embedded images were left out because they exceed the image limits.`, count: omittedImages });
    return {
      blocks,
      markers: [],
      tree,
      counts: { words: blocks.reduce((sum, block) => sum + words(block.text), 0), parts: 0, chapters: 0, scenes: 0, images: images().length, comments: 0, footnotes: 0 },
      losses,
      flags: [],
    };
  };

  return {
    fileName,
    readOnly: true,
    title: t`Import “${{ file: fileName }}”`,
    intro: t`Choose whether the board stays one Research document, becomes grouped cards, or classifies a Scapple style into codex entries.`,
    load: async (progress, signal) => {
      progress(t`Reading ${{ file: fileName }}…`);
      await host.open({ kind: 'open', reader: 'scapple', bytes }, signal);
      const reply = await host.read({ kind: 'read', reader: 'scapple' }, signal);
      if (reply.kind !== 'scapple') throw new Error(t`It is not a Scapple import.`);
      if (!reply.result.ok) throw new Error(scappleErrorText(reply.result.error));
      board = reply.result.value;
      loaded = true;
    },
    prepared: () => loaded,
    dispose: () => host.dispose(),
    chips: () => {
      const chips = [{
        id: MODE,
        label: t`Scapple notes become`,
        value: 'board',
        options: [
          { value: 'board', label: t`one Research document` },
          { value: 'cards', label: t`Research cards grouped by background shapes` },
          { value: 'codex', label: t`style-classified codex entries` },
        ],
      }];
      if ((board?.styles.length ?? 0) > 0) {
        const styles = board?.styles ?? [];
        chips.push(
          { id: STYLE, label: t`Classify style`, value: styles[0]?.name ?? '', options: styles.map((style) => ({ value: style.name, label: style.name })) },
          { id: TYPE, label: t`As codex type`, value: 'character', options: [
            { value: 'character', label: t`character` },
            { value: 'location', label: t`location` },
            { value: 'object', label: t`object` },
            { value: 'lore', label: t`lore` },
            { value: 'subplot', label: t`subplot` },
            { value: 'other', label: t`other` },
          ] },
        );
      }
      return chips;
    },
    options: () => [],
    plan,
    codexRows: (settings): readonly PreviewCodexRow[] => {
      if (board === null || settings === undefined || (settings.chips[MODE] ?? 'board') !== 'codex') return [];
      const selection = codexSelection(board, settings);
      const pageBudget = freshTextBudget(codexImportCommands.CODEX_IMPORT_PAGES_TEXT_MAX);
      return selection.notes.map((note) => {
        const arrows = note.pointsTo.flatMap((target) => {
          const targetNote = board?.notes.find((candidate) => candidate.id === target);
          if (targetNote === undefined) return [];
          const rowId = selection.notes.includes(targetNote) ? `scapple-codex-${board?.notes.indexOf(targetNote) ?? 0}` : undefined;
          return [{ target: noteTitle(targetNote), ...(rowId === undefined ? {} : { targetRowId: rowId }) }];
        }).slice(0, CODEX_RELATION_MAX);
        const body = fitBody(notePage(board!, note, includeImage(note)), pageBudget);
        return {
          id: `scapple-codex-${board?.notes.indexOf(note) ?? 0}`,
          name: noteTitle(note),
          type: selection.type,
          description: note.text.trim().slice(0, 2000),
          page: { title: noteTitle(note), body },
          cite: { quote: noteCiteQuote(note) },
          preferPage: true,
          ...(arrows.length === 0 ? {} : { relations: arrows }),
        };
      });
    },
    pictures: images,
    scanExtra: (): readonly ScanExtra[] => board === null ? [] : [{ label: t`Titles`, text: board.notes.map(noteTitle).join('\n') }],
    report: () => {
      const count = board?.notes.length ?? 0;
      const imageCount = images().length;
      const arrowCount = board?.notes.reduce((sum, note) => sum + note.pointsTo.length, 0) ?? 0;
      return [{
        heading: t`Scapple`,
        label: t`What the board carried`,
        lines: [
          plural(count, { one: '# note', other: '# notes' }),
          plural(arrowCount, { one: '# arrow', other: '# arrows' }),
          plural(imageCount, { one: '# embedded image', other: '# embedded images' }),
        ],
      }];
    },
    importLabel: (preview, settings) => {
      const countDocuments = (nodes: readonly PreviewNode[]): number => nodes.reduce((sum, node) => sum + (node.role === 'container' ? countDocuments(node.children ?? []) : 1), 0);
      const documents = countDocuments(preview.tree) + (board !== null && settings !== undefined && (settings.chips[MODE] ?? 'board') === 'codex' ? codexSelection(board, settings).notes.length : 0);
      return plural(documents, { one: 'Import # document', other: 'Import # documents' });
    },
  };
}

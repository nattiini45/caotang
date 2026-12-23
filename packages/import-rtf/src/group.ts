/**
 * The reader's state per RTF group: what the group is read as, its character and paragraph properties, and where its text goes.
 * A group starts as a copy of its parent (`childOf`) and is dropped at its `}`, so properties never leak out of a group.
 */

import type { Run } from './markdown.js';
import type { Align } from './model.js';
import type { Pict } from './pict.js';
import type { Dest } from './words.js';

export interface CharProps {
  b: boolean;
  i: boolean;
  ul: boolean;
  strike: boolean;
  hidden: boolean;
  deleted: boolean;
  caps: boolean;
  script: boolean;
  font: number;
  fs: number;
  cf: number;
  highlight: number;
}

export interface ParaProps {
  align: Align;
  style: number;
  outline: number | undefined;
  ls: number;
  ilvl: number;
  intbl: boolean;
  pagebb: boolean;
}

export interface Field {
  inst: string;
  /** Where the field's shown text starts: the paragraph object and the run index in it. */
  start?: { readonly para: Para; readonly run: number };
}

export interface StyleDef {
  index: number;
  kind: 'para' | 'other';
  outline: number | undefined;
  name: string;
}

export interface Group {
  dest: Dest;
  /** The group has seen no token yet, so its first control word may name a destination. */
  fresh: boolean;
  starred: boolean;
  uc: number;
  chr: CharProps;
  par: ParaProps;
  sink: Sink;
  field: Field | undefined;
  inToc: boolean;
  /** For `infofield`: the metadata key. For `nextgraphic`: `named` once the file name has ended. */
  key?: string;
  style?: StyleDef;
  pict?: Pict;
  /** For `listtext` and `fldinst`, `atnauthor`, `infofield`, `nextgraphic`: the text collected. */
  collect?: { text: string };
}

export interface Para {
  runs: Run[];
  listText?: string;
  /** Characters per font size (half-points), for the paragraph's size signal. */
  sizes: Map<number, number>;
  chars: number;
  boldChars: number;
  capsChars: number;
  /** Swallow the attachment character Cocoa writes after a `\NeXTGraphic` group. */
  swallow: boolean;
  /** Runs before this index are not merged with new text: a field's shown text starts here. */
  barrier: number;
}

export const newPara = (): Para => ({ runs: [], sizes: new Map(), chars: 0, boldChars: 0, capsChars: 0, swallow: false, barrier: 0 });

/** One finished table cell, or one paragraph of a cell being built. */
export interface Cell {
  md: string;
  text: string;
}

/** Where text goes: the body (blocks) or a note (a footnote's or a comment's paragraphs). */
export interface Sink {
  readonly kind: 'body' | 'note';
  para: Para;
  /** A note's paragraphs as Markdown. */
  readonly paras: string[];
  /** The body's table row being built: each finished cell, and the paragraphs of the cell in progress. */
  cells: Cell[];
  cellParts: Cell[];
  /** For a footnote: its label and the block that holds its reference. */
  readonly label?: string;
  readonly blockIndex?: number;
  readonly author?: string;
}

export const newSink = (kind: 'body' | 'note', extra: Partial<Pick<Sink, 'label' | 'blockIndex' | 'author'>> = {}): Sink => ({
  kind,
  para: newPara(),
  paras: [],
  cells: [],
  cellParts: [],
  ...extra,
});

export const defaultChar = (font: number): CharProps => ({
  b: false,
  i: false,
  ul: false,
  strike: false,
  hidden: false,
  deleted: false,
  caps: false,
  script: false,
  font,
  fs: 24,
  cf: 0,
  highlight: 0,
});

export const defaultPara = (): ParaProps => ({ align: 'left', style: 0, outline: undefined, ls: 0, ilvl: 0, intbl: false, pagebb: false });

/** The document's own group, before `{\rtf1`. */
export const rootGroup = (sink: Sink): Group => ({
  dest: 'body',
  fresh: true,
  starred: false,
  uc: 1,
  chr: defaultChar(0),
  par: defaultPara(),
  sink,
  field: undefined,
  inToc: false,
});

/** A new group inside `parent`: everything inherited, the properties copied so the child's changes stay its own. */
export const childOf = (parent: Group): Group => ({ ...parent, fresh: true, starred: false, chr: { ...parent.chr }, par: { ...parent.par } });

/** A cell's paragraphs as one cell. */
export const joinCell = (parts: readonly Cell[]): Cell => ({ md: parts.map((p) => p.md).join(' '), text: parts.map((p) => p.text).join(' ') });

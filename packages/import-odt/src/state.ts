/**
 * The OpenDocument reader walk state (#298): the style map, changed regions, counters and tables a document walk
 * fills — blocks, notes, comments, assets, dropped counts and the annotation/body nesting — plus the initial state
 * and the style-drop counter shared by paragraph and span walks. Filled by body.ts, inline.ts and reader.ts.
 */

import type { ImportAsset, ImportBlock, ImportComment, ImportFootnote, LossWarning } from '@caotang/import-core';

import type { OdtStyle } from './styles.js';
import type { OdtChanges, OdtDropped, OdtOptions } from './types.js';

export const EMPTY_DROPPED: OdtDropped = { underline: 0, fonts: 0, colours: 0, indents: 0, unsafeLinks: 0, textBoxes: 0, svg: 0, otherPictures: 0 };

/** A changed region: what was inserted or deleted, and its text. */
export interface Region {
  kind: 'insertion' | 'deletion';
  text: string;
  md: string;
}

export interface State {
  styles: Map<string, OdtStyle>;
  regions: Map<string, Region>;
  options: Required<Pick<OdtOptions, 'tracked' | 'underlineAs' | 'images' | 'comments'>> & { unit: string | undefined; refPrefix: string };
  blocks: ImportBlock[];
  losses: LossWarning[];
  notes: ImportFootnote[];
  comments: ImportComment[];
  assets: ImportAsset[];
  imageTargets: Map<string, string>;
  orderedLists: Set<string>;
  /** A flat document's pictures, decoded from the frame's own base64. */
  inlineImages: Map<string, Uint8Array>;
  remoteImages: string[];
  changes: OdtChanges;
  dropped: OdtDropped;
  deletions: { blockIndex: number; text: string }[];
  noteIndex: number;
  imageIndex: number;
  /** Inside an insertion the writer rejected: its text is not read. */
  suppressed: number;
  /** The annotation open at this point, with the text it anchors. */
  annotation: { text: string } | null;
  /** Inside a note, annotation or cell body, whose text is not the paragraph's own. */
  inBody: number;
}

/** Count the style features the reader drops for one span or paragraph. */
export function countStyleDrops(state: State, style: OdtStyle, underline: boolean): void {
  if (underline && style.underline === true) state.dropped.underline += 1;
  if (style.font) state.dropped.fonts += 1;
  if (style.colour) state.dropped.colours += 1;
  if (style.indent) state.dropped.indents += 1;
}

export function newState(options: OdtOptions): State {
  return {
    styles: new Map(),
    regions: new Map(),
    options: {
      tracked: options.tracked ?? 'accept',
      underlineAs: options.underlineAs ?? 'italic',
      images: options.images ?? true,
      comments: options.comments ?? true,
      unit: options.unit,
      refPrefix: options.refPrefix ?? 'import:odt-image-',
    },
    blocks: [],
    losses: [],
    notes: [],
    comments: [],
    assets: [],
    imageTargets: new Map(),
    orderedLists: new Set(),
    inlineImages: new Map(),
    remoteImages: [],
    changes: { insertions: 0, deletions: 0 },
    dropped: { ...EMPTY_DROPPED },
    deletions: [],
    noteIndex: 0,
    imageIndex: 0,
    suppressed: 0,
    annotation: null,
    inBody: 0,
  };
}

/**
 * What the registry joins for the comic tools (comics.md §3.2): `table.ts` keys `COMIC_DEFINITIONS` by tool
 * name, and `ACCEPT_EDITS_TOOLS` takes `comic.letter` only.
 */

import type { CommandError } from '@caotang/bus';

import type { ObjectSpec } from '../../schema.js';
import type { CallParams, PrepareFn } from '../../types.js';
import { comicDeriveParams, prepareComicDerive } from './derive.js';
import { comicLetterParams, prepareComicLetter, refineComicLetter } from './letter.js';
import type { ComicToolName } from './metadata.js';
import { comicScriptFromPagesParams, prepareComicScriptFromPages } from './script.js';

export type ComicDefinition = {
  readonly kind: 'native';
  readonly params: ObjectSpec;
  readonly prepare: PrepareFn;
  readonly refine?: (params: CallParams) => CommandError | undefined;
};

/** The registry definitions, in `table.ts`'s `Definition` shape, keyed by tool name. */
export const COMIC_DEFINITIONS: Readonly<Record<ComicToolName, ComicDefinition>> = {
  'comic.derive': { kind: 'native', params: comicDeriveParams, prepare: prepareComicDerive },
  'comic.letter': { kind: 'native', params: comicLetterParams, prepare: prepareComicLetter, refine: refineComicLetter },
  'comic.scriptFromPages': { kind: 'native', params: comicScriptFromPagesParams, prepare: prepareComicScriptFromPages },
};

/** The write-auto tools `ACCEPT_EDITS_TOOLS` takes (comics.md §3.2): `comic.letter` only; the other two are confirm-class. */
export const COMIC_ACCEPT_EDITS_TOOLS: readonly ComicToolName[] = ['comic.letter'];

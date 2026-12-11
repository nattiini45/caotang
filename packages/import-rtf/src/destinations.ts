/**
 * RTF destinations: which one a group's first control word opens (`openDestination`), and how each takes control words, text and
 * the end of the group that opened it (`DESTINATIONS`). Body text and notes share one table of words that act (`bodyWord`);
 * the words that only set a property of their group are the tables in words.ts.
 */

import { DEFAULT_CODE_PAGE } from './codepage.js';
import { defaultChar, defaultPara, newSink, type Group } from './group.js';
import { PICT_KINDS, newPict } from './pict.js';
import type { Reader } from './reader.js';
import { COLLECT_DESTS, DOC_CODE_PAGES, HEADERS, INFO_FIELDS, PLAIN_DESTS, PROPERTY_WORDS, SKIPPED, SYMBOLS, outlineOf, type Dest } from './words.js';

type WordHandler = (r: Reader, g: Group, word: string, param: number | undefined) => void;

/** How a destination takes a control word, text, and the end of the group that opened it. */
interface Destination {
  readonly word: WordHandler;
  readonly text: (r: Reader, g: Group, text: string) => void;
  /** When absent, the group's end finishes a field the group opened. */
  readonly close?: (r: Reader, g: Group, parent: Group) => void;
}

type Opener = (r: Reader, g: Group) => void;

const skip: Opener = (_r, g) => {
  g.dest = 'skip';
};

const opensAs =
  (dest: Dest, collecting: boolean): Opener =>
  (_r, g) => {
    g.dest = dest;
    if (collecting) g.collect = { text: '' };
  };

/** What each destination word does to the fresh group it opens. */
const OPENERS: ReadonlyMap<string, Opener> = new Map<string, Opener>([
  ...[...SKIPPED].map((word): [string, Opener] => [word, skip]),
  ...[...HEADERS].map((word): [string, Opener] => [word, (r, g) => {
    skip(r, g);
    r.loss('unsupported', 'Page headers and footers are not imported.');
  }]),
  ...[...PLAIN_DESTS].map(([word, dest]): [string, Opener] => [word, opensAs(dest, false)]),
  ...[...COLLECT_DESTS].map(([word, dest]): [string, Opener] => [word, opensAs(dest, true)]),
  ['footnote', (r, g) => {
    if (g.sink.kind === 'note') g.dest = 'skip';
    else r.openFootnote();
  }],
  ['annotation', (r) => {
    r.openNote('annotation', newSink('note', { blockIndex: r.blocks.length, ...(r.pendingAuthor === undefined ? {} : { author: r.pendingAuthor }) }));
    r.pendingAuthor = undefined;
  }],
  ['field', (_r, g) => {
    g.field = { inst: '' };
  }],
  ['fldrslt', (_r, g) => {
    if (g.field === undefined) return;
    g.field.start = { para: g.sink.para, run: g.sink.para.runs.length };
    g.sink.para.barrier = g.sink.para.runs.length;
    if (/^\s*TOC\b/i.test(g.field.inst)) g.inToc = true;
  }],
  ['pict', (_r, g) => {
    g.dest = 'pict';
    g.pict = newPict();
  }],
  ['shppict', () => undefined],
  ...['shp', 'shpgrp'].map((word): [string, Opener] => [word, (r, g) => {
    skip(r, g);
    r.loss('text-box', 'Text boxes and drawn shapes are not imported.');
  }]),
  ['object', (r, g) => {
    g.dest = 'object';
    r.loss('embedded-object', 'Embedded objects are kept as the picture or text the file shows for them, where it has one.');
  }],
  ['result', (_r, g) => {
    if (g.dest === 'object') g.dest = 'body';
  }],
]);

/** The first control word of a fresh group can make it a destination. Returns true when it did (the word is then consumed). */
export function openDestination(r: Reader, g: Group, word: string): boolean {
  if (g.dest === 'skip') return true;
  const open = OPENERS.get(word);
  if (open !== undefined) {
    open(r, g);
    return true;
  }
  const key = g.dest === 'info' ? INFO_FIELDS.get(word) : undefined;
  if (key !== undefined) {
    g.dest = 'infofield';
    g.key = key;
    g.collect = { text: '' };
    return true;
  }
  if (g.dest === 'info' || g.starred) {
    g.dest = 'skip';
    return true;
  }
  return false;
}

/** Words in body text and notes: a property of the group, the document's code page, a symbol, or a word that acts. */
function bodyWord(r: Reader, g: Group, word: string, param: number | undefined): void {
  const property = PROPERTY_WORDS.get(word);
  const codePage = DOC_CODE_PAGES.get(word);
  const symbol = SYMBOLS.get(word);
  if (property !== undefined) property(g, param);
  else if (codePage !== undefined) r.docCodePage = codePage;
  else if (symbol !== undefined) r.text(symbol);
  else ACTION_WORDS.get(word)?.(r, g, param);
}

/** The body words that act on the document rather than set a property of their group. */
const ACTION_WORDS: ReadonlyMap<string, (r: Reader, g: Group, param: number | undefined) => void> = new Map([
  ['ansicpg', (r, _g, param) => {
    r.docCodePage = param ?? DEFAULT_CODE_PAGE;
  }],
  ['deff', (r, g, param) => {
    r.defaultFont = param ?? 0;
    g.chr.font = r.defaultFont;
  }],
  ['pard', (_r, g) => {
    g.par = defaultPara();
  }],
  ['plain', (r, g) => {
    g.chr = defaultChar(r.defaultFont);
  }],
  ['par', (r) => r.endParagraph('par')],
  ['line', (r) => r.raw('\\\n', '\n')],
  ['tab', (r) => r.text('\t')],
  ['page', (r, g) => r.pageBreak(g)],
  ['sect', (r, g) => r.pageBreak(g)],
  ['cell', (r) => r.endParagraph('cell')],
  ['nestcell', (r) => r.endParagraph('cell')],
  ['row', (r) => r.endRow()],
  ['nestrow', (r) => r.endRow()],
]);

function fontWord(r: Reader, word: string, param: number | undefined): void {
  if (word === 'f') {
    r.curFont = param ?? 0;
    if (!r.fonts.has(r.curFont)) r.fonts.set(r.curFont, { charset: undefined, cpg: undefined });
    return;
  }
  const font = r.curFont === undefined ? undefined : r.fonts.get(r.curFont);
  if (font === undefined) return;
  if (word === 'fcharset') font.charset = param;
  else if (word === 'cpg') font.cpg = param;
}

function styleWord(g: Group, word: string, param: number | undefined): void {
  const starts = word === 's' || word === 'cs' || word === 'ds' || word === 'ts';
  if (g.dest === 'stylesheet' && (starts || (!g.fresh && g.style === undefined))) {
    // A style group with no \s (style 0, "Normal") starts with its formatting.
    g.dest = 'style';
    g.style = { index: 0, kind: 'para', outline: undefined, name: '' };
  }
  if (g.style === undefined) return;
  if (starts) {
    g.style.index = param ?? 0;
    g.style.kind = word === 's' ? 'para' : 'other';
  } else if (word === 'outlinelevel') {
    g.style.outline = outlineOf(param) ?? g.style.outline;
  }
}

/** The text a collecting group gathered, when it is the group that started collecting. */
const collected = (g: Group, parent: Group): string | undefined => (g.collect !== undefined && g.collect !== parent.collect ? g.collect.text : undefined);

const ignore = (): void => undefined;

const body: Destination = { word: bodyWord, text: (r, g, text) => r.bodyText(g, text) };

const note: Destination = {
  ...body,
  close: (r, g, parent) => {
    if (g.sink !== parent.sink) r.finishNote(g.sink);
  },
};

/** A destination whose text is collected whole; `close` uses it. Inside, only `\uc`, `\f`, `\tab` and symbols count. */
const collect = (close: Destination['close']): Destination => ({
  word: (_r, g, word, param) => {
    if (word === 'uc') g.uc = Math.max(0, param ?? 1);
    else if (word === 'f') g.chr.font = param ?? 0;
    else if (g.collect !== undefined) g.collect.text += word === 'tab' ? '\t' : (SYMBOLS.get(word) ?? '');
  },
  text: (_r, g, text) => {
    if (g.collect !== undefined) g.collect.text += text;
  },
  close,
});

/** How each destination takes words, text and its end; `close` runs only for the group that opened the destination. */
export const DESTINATIONS: Readonly<Record<Dest, Destination>> = {
  body,
  footnote: note,
  annotation: note,
  // Words in `\info` that open no field, and in an object's own group, are read as body words; their text is not kept.
  info: { word: bodyWord, text: ignore },
  object: { word: bodyWord, text: ignore },
  skip: { word: ignore, text: ignore },
  fonttbl: {
    word: (r, _g, word, param) => fontWord(r, word, param),
    text: (r, _g, text) => {
      if (text.includes(';')) r.curFont = undefined;
    },
  },
  stylesheet: { word: (_r, g, word, param) => styleWord(g, word, param), text: ignore },
  style: {
    word: (_r, g, word, param) => styleWord(g, word, param),
    text: (_r, g, text) => {
      if (g.style !== undefined) g.style.name += text;
    },
    close: (r, g, parent) => {
      if (g.style === undefined || g.style === parent.style || g.style.kind !== 'para') return;
      g.style.name = g.style.name.replace(/;\s*$/, '').trim();
      r.styles.set(g.style.index, g.style);
    },
  },
  listtable: { word: (r, _g, word, param) => r.lists.listWord(word, param), text: ignore },
  listoverridetable: { word: (r, _g, word, param) => r.lists.overrideWord(word, param), text: ignore },
  pict: {
    word: (_r, g, word) => {
      if (g.pict !== undefined && PICT_KINDS.has(word)) g.pict.kind = word;
    },
    text: ignore,
    close: (r, g, parent) => {
      if (g.pict !== undefined && g.pict !== parent.pict) r.finishPict(g.pict, parent);
    },
  },
  infofield: collect((r, g, parent) => {
    const value = collected(g, parent)?.trim();
    if (g.key !== undefined && value !== undefined && value.length > 0) r.metadata[g.key] = value;
  }),
  listtext: collect((_r, g, parent) => {
    const text = collected(g, parent);
    if (text !== undefined) g.sink.para.listText = text;
  }),
  fldinst: collect((_r, g, parent) => {
    const text = collected(g, parent);
    if (text !== undefined && g.field !== undefined) g.field.inst += text;
  }),
  atnauthor: collect((r, g, parent) => {
    const text = collected(g, parent);
    if (text !== undefined) r.pendingAuthor = text.trim() || undefined;
  }),
  nextgraphic: {
    // The file name is the text before the first control word (`\width`, `\height`, …); the rest of the group is not text.
    word: (_r, g) => {
      g.key = 'named';
    },
    text: (_r, g, text) => {
      if (g.collect !== undefined && g.key !== 'named') g.collect.text += text;
    },
    close: (r, g, parent) => {
      const name = collected(g, parent);
      if (name !== undefined) r.attachmentPicture(name.trim(), parent);
    },
  },
};

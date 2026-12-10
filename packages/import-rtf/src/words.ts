/**
 * The RTF control words the reader knows, as tables (RTF 1.9.1): the destinations a group's first word opens, the character and
 * paragraph properties a word sets, and the characters a word stands for. `reader.ts` dispatches on them.
 *
 * Maps rather than object literals, so a control word named like an `Object.prototype` member (`\constructor`) is just unknown.
 */

import type { CharProps, Group, ParaProps } from './group.js';

/** What a group's text and control words are read as. */
export type Dest =
  | 'body'
  | 'skip'
  | 'fonttbl'
  | 'stylesheet'
  | 'style'
  | 'info'
  | 'infofield'
  | 'listtable'
  | 'listoverridetable'
  | 'listtext'
  | 'footnote'
  | 'annotation'
  | 'atnauthor'
  | 'fldinst'
  | 'pict'
  | 'nextgraphic'
  | 'object';

const wordSet = (words: string): ReadonlySet<string> => new Set(words.trim().split(/\s+/));

/** Destinations this reader skips whole, whether or not they are starred. */
export const SKIPPED = wordSet(`
  colortbl filetbl revtbl rsidtbl pgdsctbl xmlnstbl latentstyles themedata colorschememapping datastore generator mmathPr
  nonshppict objdata objclass objname fldtype ftnsep ftnsepc ftncn aftnsep aftnsepc aftncn atnid atndate atnref atnicn atrfstart
  atrfend bkmkstart bkmkend xe tc tcn pn pnseclvl listpicture protusertbl userprops docvar wgrffmtfilter pgptbl template fchars
  lchars background falt panose fname listname levelmarker expandedcolortbl
`);

/** Page headers and footers: skipped, and reported. */
export const HEADERS = wordSet('header headerl headerr headerf footer footerl footerr footerf');

/** Destinations whose group only changes what the group is read as. */
export const PLAIN_DESTS: ReadonlyMap<string, Dest> = new Map<string, Dest>([
  ['fonttbl', 'fonttbl'],
  ['stylesheet', 'stylesheet'],
  ['info', 'info'],
  ['listtable', 'listtable'],
  ['listoverridetable', 'listoverridetable'],
]);

/** Destinations whose text is collected whole and used when the group ends. */
export const COLLECT_DESTS: ReadonlyMap<string, Dest> = new Map<string, Dest>([
  ['listtext', 'listtext'],
  ['pntext', 'listtext'],
  ['atnauthor', 'atnauthor'],
  ['fldinst', 'fldinst'],
  ['NeXTGraphic', 'nextgraphic'],
]);

/** `\info` fields kept as metadata, by the key they are kept under. */
export const INFO_FIELDS: ReadonlyMap<string, string> = new Map([
  ['title', 'title'],
  ['author', 'author'],
  ['subject', 'subject'],
  ['keywords', 'keywords'],
  ['doccomm', 'comment'],
]);

const isOn = (param: number | undefined): boolean => param === undefined || param !== 0;

/** What a property word does to the group it stands in, given its parameter. */
export type PropertyWord = (g: Group, param: number | undefined) => void;

const chr =
  <K extends keyof CharProps>(key: K, value: (param: number | undefined) => CharProps[K]): PropertyWord =>
  (g, param) => {
    g.chr[key] = value(param);
  };

const par =
  <K extends keyof ParaProps>(key: K, value: (param: number | undefined) => ParaProps[K]): PropertyWord =>
  (g, param) => {
    g.par[key] = value(param);
  };

const UNDERLINES = wordSet('ul uld uldash uldashd uldashdd uldb ulhwave ulldash ulth ulthd ulthdash ulthdashd ulthdashdd ulthldash ululdbwave ulw ulwave');
/** `\\outlinelevelN` (0 = top) as a heading level (1 = top); out of range means none. */
export const outlineOf = (param: number | undefined): number | undefined => (param !== undefined && param >= 0 && param <= 8 ? param + 1 : undefined);

/** The words that set one character or paragraph property of their group, by name. */
export const PROPERTY_WORDS: ReadonlyMap<string, PropertyWord> = new Map<string, PropertyWord>([
  ['b', chr('b', isOn)],
  ['i', chr('i', isOn)],
  ...[...UNDERLINES].map((word): [string, PropertyWord] => [word, chr('ul', isOn)]),
  ['ulnone', chr('ul', () => false)],
  ['strike', chr('strike', isOn)],
  ['striked', chr('strike', isOn)],
  ['v', chr('hidden', isOn)],
  ['deleted', chr('deleted', isOn)],
  ['caps', chr('caps', isOn)],
  ['scaps', chr('caps', isOn)],
  ['super', chr('script', () => true)],
  ['sub', chr('script', () => true)],
  ['nosupersub', chr('script', () => false)],
  ['up', chr('script', (param) => (param ?? 6) !== 0)],
  ['dn', chr('script', (param) => (param ?? 6) !== 0)],
  ['f', chr('font', (param) => param ?? 0)],
  ['fs', chr('fs', (param) => param ?? 24)],
  ['cf', chr('cf', (param) => param ?? 0)],
  ['highlight', chr('highlight', (param) => param ?? 0)],
  ['cb', chr('highlight', (param) => param ?? 0)],
  ['chcbpat', chr('highlight', (param) => param ?? 0)],
  ['ql', par('align', () => 'left')],
  ['qc', par('align', () => 'center')],
  ['qr', par('align', () => 'right')],
  ['qj', par('align', () => 'justify')],
  ['qd', par('align', () => 'justify')],
  ['s', par('style', (param) => param ?? 0)],
  ['outlinelevel', par('outline', outlineOf)],
  ['ls', par('ls', (param) => param ?? 0)],
  ['ilvl', par('ilvl', (param) => Math.max(0, Math.min(8, param ?? 0)))],
  ['intbl', par('intbl', () => true)],
  ['itap', par('intbl', (param) => (param ?? 1) > 0)],
  ['pagebb', par('pagebb', isOn)],
  ['uc', (g, param) => {
    g.uc = Math.max(0, param ?? 1);
  }],
]);

/** Header words that name the document's code page outright. */
export const DOC_CODE_PAGES: ReadonlyMap<string, number> = new Map([
  ['mac', 10000],
  ['pc', 437],
  ['pca', 850],
]);

/** Words that stand for one character. */
export const SYMBOLS: ReadonlyMap<string, string> = new Map([
  ['emdash', '\u2014'],
  ['endash', '\u2013'],
  ['bullet', '\u2022'],
  ['lquote', '\u2018'],
  ['rquote', '\u2019'],
  ['ldblquote', '\u201C'],
  ['rdblquote', '\u201D'],
  ['emspace', '\u2003'],
  ['enspace', '\u2002'],
  ['qmspace', '\u2005'],
  ['zwj', '\u200D'],
  ['zwnj', '\u200C'],
  ['zwbo', '\u200B'],
  ['zwnbo', '\u2060'],
  ['ltrmark', '\u200E'],
  ['rtlmark', '\u200F'],
]);

/** The `\levelnfc` number formats that write an ordered list. */
export const ORDERED_NFC: ReadonlySet<number> = new Set([0, 1, 2, 3, 4, 5, 6, 22]);

/** Code pages whose characters can take two bytes, so a lead byte waits for its trail byte. */
export const DOUBLE_BYTE: ReadonlySet<number> = new Set([932, 936, 949, 950, 10001, 10002, 10003, 10008, 20936, 54936]);

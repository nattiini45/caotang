/**
 * The RTF reader's single pass (rtf.ts says what it keeps). `read` walks the bytes once: braces open and close groups, control
 * words go to the current group's destination (the `DESTINATIONS` table: how each destination takes words, text and its end),
 * text goes into runs, and paragraph ends turn the runs into blocks.
 */

import { isSafeLinkTarget } from '@caotang/import-core';

import { DEFAULT_CODE_PAGE, OEM_CHARSET, SYMBOL_CHARSET, codePageOfCharset, decodeCodePage } from './codepage.js';
import {
  childOf,
  defaultChar,
  defaultPara,
  joinCell,
  newPara,
  newSink,
  rootGroup,
  type CharProps,
  type Field,
  type Group,
  type Para,
  type ParaProps,
  type Sink,
} from './group.js';
import { DESTINATIONS, openDestination } from './destinations.js';
import { ListTable } from './lists.js';
import { NO_MARKS, escapeLineStarts, plainOf, renderRuns, type Marks, type Run } from './markdown.js';
import type { ImportBlock, ImportComment, ImportDocument, ImportFootnote, ImportMetadata, LossCode, LossWarning, Signals } from './model.js';
import { Pictures, hexValue, pictHex, pictPush, type PlacedImage, type Pict } from './pict.js';
import type { RtfErrorCode, RtfImport, RtfLimits, RtfLink, RtfReadOptions } from './rtf.js';
import { DOUBLE_BYTE } from './words.js';

export class RtfReadError extends Error {
  override readonly name = 'RtfReadError';
  constructor(
    readonly code: RtfErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** The longest control word and parameter read; anything longer is cut there (RTF's own limits are 32 letters and a 16-bit number). */
const MAX_WORD = 32;
const MAX_DIGITS = 10;

export const isSpace = (c: number): boolean => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d;
const isLetter = (c: number): boolean => (c >= 0x61 && c <= 0x7a) || (c >= 0x41 && c <= 0x5a);
const isDigit = (c: number): boolean => c >= 0x30 && c <= 0x39;

type ParagraphEnd = 'par' | 'cell' | 'cell-end' | 'break' | 'end';

/** One read of one file. The members without `private` are the ones the destination table (destinations.ts) reaches. */
export class Reader {
  private readonly stack: Group[] = [];
  private group: Group;
  private readonly body: Sink = newSink('body');
  readonly blocks: ImportBlock[] = [];
  /** Per block: its dominant font size, for `fontSizeRel`. */
  private readonly blockSizes: { index: number; size: number; chars: number }[] = [];
  private readonly footnotes: ImportFootnote[] = [];
  private readonly comments: ImportComment[] = [];
  readonly metadata: ImportMetadata = {};
  private readonly pictures: Pictures;
  private readonly scanExtra: { where: string; text: string }[] = [];
  private readonly links: RtfLink[] = [];
  private readonly losses = new Map<string, { code: LossCode; message: string; count: number }>();
  readonly fonts = new Map<number, { charset: number | undefined; cpg: number | undefined }>();
  readonly styles = new Map<number, NonNullable<Group['style']>>();
  readonly lists = new ListTable();
  curFont: number | undefined;
  docCodePage = DEFAULT_CODE_PAGE;
  defaultFont = 0;
  private ucSkip = 0;
  private highSurrogate: number | undefined;
  private pending: number[] = [];
  private pendingCp = DEFAULT_CODE_PAGE;
  private hidden = '';
  private deleted = '';
  private footnoteCount = 0;
  private tablesSeen = 0;
  private inTableRun = false;
  pendingAuthor: string | undefined;
  private readonly usedFonts = new Set<number>();
  private readonly usedColours = new Set<number>();
  private readonly usedHighlights = new Set<number>();
  private readonly deadline: number;
  private readonly now: () => number;
  private readonly unknownCodePages = new Set<number>();
  private ended = false;

  constructor(
    private readonly bytes: Uint8Array,
    private readonly start: number,
    private readonly limits: RtfLimits,
    private readonly options: RtfReadOptions,
  ) {
    this.now = options.now ?? (() => Date.now());
    this.deadline = this.now() + limits.timeoutMs;
    this.group = rootGroup(this.body);
    this.pictures = new Pictures(limits, options, (code, message) => this.loss(code, message));
  }

  read(): RtfImport {
    const { bytes } = this;
    const n = bytes.length;
    let k = this.start;
    let ticks = 0;
    let depth = 0;
    let trailing = false;
    this.checkTime();
    while (k < n) {
      ticks += 1;
      if ((ticks & 0xfff) === 0) this.checkTime();
      const c = bytes[k] as number;
      if (this.ended) {
        if (!isSpace(c) && c !== 0) trailing = true;
        k += 1;
        continue;
      }
      if (c === 0x7b) {
        // {
        this.flushBytes();
        this.ucSkip = 0;
        depth += 1;
        if (depth > this.limits.maxDepth) throw new RtfReadError('too-deep', `The file nests groups more than ${this.limits.maxDepth} deep.`);
        this.stack.push(this.group);
        this.group = childOf(this.group);
        k += 1;
      } else if (c === 0x7d) {
        // }
        this.flushBytes();
        this.ucSkip = 0;
        if (depth > 0) {
          // The document's own group keeps the last paragraph's formatting, so its paragraph ends before the group does.
          if (depth === 1) this.endParagraph('end');
          depth -= 1;
          this.pop();
        }
        if (depth === 0) this.ended = true;
        k += 1;
      } else if (c === 0x5c) {
        // backslash
        k = this.control(k);
      } else if (c === 0x0d || c === 0x0a) {
        k += 1;
      } else if (c >= 0x20 && c < 0x80 && this.ucSkip === 0 && this.group.dest !== 'pict' && (this.pending.length === 0 || !DOUBLE_BYTE.has(this.pendingCp))) {
        // A run of plain ASCII is text as it stands, in every code page this reader decodes; it is taken whole. (A pending
        // double-byte lead byte takes the slow path, since its trail byte can be ASCII.)
        let end = k + 1;
        while (end < n) {
          const d = bytes[end] as number;
          if (d < 0x20 || d >= 0x80 || d === 0x7b || d === 0x7d || d === 0x5c) break;
          end += 1;
        }
        this.flushBytes();
        this.text(asciiOf(bytes, k, end));
        k = end;
      } else {
        if (this.group.dest === 'pict') {
          if (this.group.pict !== undefined) pictHex(this.group.pict, c, this.limits.maxImageBytes);
        } else if (c === 0x09) {
          this.flushBytes();
          if (!this.consumeSkip()) this.text('\t');
        } else if (!this.consumeSkip()) {
          this.byte(c);
        }
        k += 1;
      }
    }
    this.flushBytes();
    if (!this.ended || depth > 0) {
      // A truncated file: close what is open, so a footnote or a picture in progress is kept.
      while (this.stack.length > 0) this.pop();
      this.loss('unsupported', 'The file ends before its last group is closed; everything up to the end is kept.');
    }
    if (trailing) this.loss('unsupported', 'The file has text after its end; that text is not read.');
    this.endParagraph('end');
    this.flushRow();
    return this.finish();
  }

  private checkTime(): void {
    if (this.options.signal?.aborted === true) throw new RtfReadError('cancelled', 'The import was cancelled.');
    if (this.now() > this.deadline) throw new RtfReadError('timeout', `Reading the file took longer than ${Math.round(this.limits.timeoutMs / 1000)} seconds.`);
  }

  // ---- groups and destinations ----

  private pop(): void {
    const closing = this.group;
    const parent = this.stack.pop();
    if (parent === undefined) return;
    this.group = parent;
    // A child that inherited its destination opened nothing, so its end does nothing.
    if (closing.dest === parent.dest && closing.sink === parent.sink && closing.field === parent.field && closing.pict === parent.pict) return;
    const close = DESTINATIONS[closing.dest].close;
    if (close !== undefined) close(this, closing, parent);
    else if (closing.field !== undefined && closing.field !== parent.field) this.finishField(closing.field, parent.sink);
  }

  // ---- control words ----

  private control(at: number): number {
    const { bytes } = this;
    const c = bytes[at + 1];
    if (c === undefined) return at + 1;
    if (isLetter(c)) {
      let k = at + 1;
      let word = '';
      while (k < bytes.length && isLetter(bytes[k] as number)) {
        if (word.length < MAX_WORD) word += String.fromCharCode(bytes[k] as number);
        k += 1;
      }
      let param: number | undefined;
      let negative = false;
      if (bytes[k] === 0x2d && isDigit(bytes[k + 1] ?? 0)) {
        negative = true;
        k += 1;
      }
      if (isDigit(bytes[k] ?? 0)) {
        let digits = 0;
        let value = 0;
        while (k < bytes.length && isDigit(bytes[k] as number)) {
          if (digits < MAX_DIGITS) value = value * 10 + ((bytes[k] as number) - 0x30);
          digits += 1;
          k += 1;
        }
        param = negative ? -value : value;
      }
      if (bytes[k] === 0x20) k += 1;
      if (word === 'bin' && param !== undefined && param > 0) {
        // Binary data: a picture's bytes, or skipped whole.
        const pict = this.group.dest === 'pict' ? this.group.pict : undefined;
        if (pict !== undefined) {
          const end = Math.min(bytes.length, k + param);
          for (let b = k; b < end && !pict.tooBig; b += 1) pictPush(pict, bytes[b] as number, this.limits.maxImageBytes);
        }
        return k + param;
      }
      this.word(word, param);
      return k;
    }
    if (c === 0x27) {
      // \'hh
      const hi = hexValue(bytes[at + 2] ?? 0);
      const lo = hexValue(bytes[at + 3] ?? 0);
      if (hi < 0 || lo < 0) return at + 2;
      if (!this.consumeSkip()) this.byte(hi * 16 + lo);
      return at + 4;
    }
    this.flushBytes();
    this.group.fresh = false;
    if (c === 0x2a) {
      // \*
      this.group.starred = true;
      this.group.fresh = true;
      return at + 2;
    }
    if (this.consumeSkip()) return at + 2;
    if (c === 0x0a || c === 0x0d) this.endParagraph('par');
    else {
      // \- (optional hyphen), \: (index subentry), \| (formula) and anything else: nothing to show.
      const shown = CONTROL_SYMBOLS.get(c);
      if (shown !== undefined) this.text(shown);
    }
    return at + 2;
  }

  private word(word: string, param: number | undefined): void {
    if (word === 'u') {
      // \u is text, so a pending run of bytes ends here; the skip count starts after it.
      this.flushBytes();
      this.group.fresh = false;
      if (this.consumeSkip()) return;
      this.unicode(param ?? 0);
      this.ucSkip = this.group.uc;
      return;
    }
    this.flushBytes();
    if (this.consumeSkip()) return;
    const g = this.group;
    const fresh = g.fresh;
    g.fresh = false;
    if (fresh && openDestination(this, g, word)) return;
    DESTINATIONS[g.dest].word(this, g, word, param);
  }

  pageBreak(g: Group): void {
    if (g.sink.kind !== 'body') return;
    this.endParagraph('break');
    this.flushRow();
    this.blocks.push({ kind: 'pagebreak' });
  }

  endRow(): void {
    this.endParagraph('cell-end');
    this.flushRow();
  }

  // ---- text ----

  /** Skips one character of a `\u`'s fallback when one is due. */
  private consumeSkip(): boolean {
    if (this.ucSkip > 0) {
      this.ucSkip -= 1;
      return true;
    }
    return false;
  }

  private codePageNow(): number {
    const font = this.fonts.get(this.group.chr.font);
    if (font === undefined) return this.docCodePage;
    if (font.cpg !== undefined && font.cpg > 0) return font.cpg;
    if (font.charset === undefined) return this.docCodePage;
    const cp = codePageOfCharset(font.charset);
    if (cp !== undefined) return cp;
    // Symbol and OEM fonts' bytes are not text in the document's code page: read them as windows-1252, as documented, and say so.
    const loss = FONT_CHARSET_LOSSES.get(font.charset);
    if (loss === undefined) return this.docCodePage;
    if (this.group.dest === 'body') this.loss('formatting', loss);
    return DEFAULT_CODE_PAGE;
  }

  private byte(b: number): void {
    const cp = this.codePageNow();
    if (this.pending.length > 0 && cp !== this.pendingCp) this.flushBytes();
    this.pendingCp = cp;
    this.pending.push(b);
  }

  private flushBytes(): void {
    if (this.pending.length === 0) return;
    const { text, known } = decodeCodePage(Uint8Array.from(this.pending), this.pendingCp);
    if (!known && !this.unknownCodePages.has(this.pendingCp)) {
      this.unknownCodePages.add(this.pendingCp);
      this.loss('formatting', `Text in code page ${this.pendingCp} was read as Windows Western (1252); check its accented letters.`);
    }
    this.pending = [];
    this.text(text);
  }

  private unicode(value: number): void {
    const code = value < 0 ? value + 65536 : value;
    if (code >= 0xd800 && code <= 0xdbff) {
      this.flushHighSurrogate();
      this.highSurrogate = code;
    } else if (code < 0xdc00 || code > 0xdfff) {
      this.text(String.fromCharCode(code));
    } else if (this.highSurrogate === undefined) {
      this.text('\uFFFD');
    } else {
      const high = this.highSurrogate;
      this.highSurrogate = undefined;
      this.text(String.fromCodePoint(0x10000 + ((high - 0xd800) << 10) + (code - 0xdc00)));
    }
  }

  text(text: string): void {
    if (text.length === 0) return;
    this.flushHighSurrogate();
    DESTINATIONS[this.group.dest].text(this, this.group, text);
  }

  /** A high surrogate no low one followed: one U+FFFD where it stood, written before the text, paragraph end or input end after it. */
  private flushHighSurrogate(): void {
    if (this.highSurrogate === undefined) return;
    this.highSurrogate = undefined;
    DESTINATIONS[this.group.dest].text(this, this.group, '\uFFFD');
  }

  /** Text in the body or a note: a run of the current marks, merged into the last run when the marks match. */
  bodyText(g: Group, text: string): void {
    const c = g.chr;
    if (c.hidden) {
      this.hidden += text;
      return;
    }
    if (c.deleted) {
      this.deleted += text;
      return;
    }
    const para = g.sink.para;
    if (para.swallow) {
      para.swallow = false;
      if (text[0] === '\u00AC' || text[0] === '\uFFFC') text = text.slice(1);
      if (text.length === 0) return;
    }
    const clean = text.replace(/\t/g, ' ');
    const italic = c.i || (c.ul && this.options.underlineAs !== 'none');
    const marks: Marks = c.b || italic || c.strike ? { b: c.b, i: italic, s: c.strike } : NO_MARKS;
    const last = para.runs[para.runs.length - 1];
    if (last !== undefined && last.kind === 'text' && para.runs.length > para.barrier && sameMarks(last.marks, marks)) para.runs[para.runs.length - 1] = { kind: 'text', text: last.text + clean, marks };
    else para.runs.push({ kind: 'text', text: clean, marks });
    if (g.sink.kind === 'body') this.countRun(clean, c);
  }

  private countRun(text: string, c: CharProps): void {
    const para = this.body.para;
    const visible = text.replace(/\s/g, '').length;
    if (visible === 0) return;
    para.chars += visible;
    para.sizes.set(c.fs, (para.sizes.get(c.fs) ?? 0) + visible);
    if (c.b) para.boldChars += visible;
    if (c.caps || (/\p{Lu}/u.test(text) && !/\p{Ll}/u.test(text))) para.capsChars += visible;
    if (c.ul) this.loss('formatting', this.options.underlineAs === 'none' ? 'Underlined text is kept without its underline.' : 'Underlined text is set in italics, since a scene has no underline.');
    if (c.caps) this.loss('formatting', 'Text set in capitals or small capitals by formatting is kept as typed.');
    if (c.script) this.loss('formatting', 'Superscript and subscript text is kept as ordinary text.');
    this.usedFonts.add(c.font);
    if (c.cf > 0) this.usedColours.add(c.cf);
    if (c.highlight > 0) this.usedHighlights.add(c.highlight);
  }

  /** Markdown written as is (a footnote reference, a hard break, an image) into the current paragraph. */
  raw(md: string, text: string, image?: { ref: string; alt: string }, g: Group = this.group): void {
    const c = g.chr;
    if (c.hidden || c.deleted) return;
    const marks: Marks = { b: c.b, i: c.i, s: c.strike };
    g.sink.para.runs.push(image === undefined ? { kind: 'raw', md, text, marks } : { kind: 'raw', md, text, marks, image });
  }

  // ---- paragraphs, rows and blocks ----

  endParagraph(how: ParagraphEnd): void {
    this.flushHighSurrogate();
    const g = this.group;
    const sink = how === 'end' ? this.body : g.sink;
    const para = sink.para;
    sink.para = newPara();
    const props = how === 'end' && g.sink !== this.body ? defaultPara() : g.par;
    const runs = trimRuns(para.runs);
    let md = escapeLineStarts(renderRuns(runs).trim());
    const text = plainOf(runs).trim();
    if (sink.kind === 'note') {
      if (md.length > 0) sink.paras.push(md);
      return;
    }
    const cellEnd = how === 'cell' || how === 'cell-end';
    if ((cellEnd || props.intbl) && how !== 'end') {
      if (md.length > 0) sink.cellParts.push({ md, text });
      if (cellEnd) {
        if (how === 'cell' || sink.cellParts.length > 0) sink.cells.push(joinCell(sink.cellParts));
        sink.cellParts = [];
      }
      return;
    }
    this.flushRow();
    if ((how === 'break' || how === 'end') && runs.length === 0 && para.listText === undefined) return;
    // Pictures alone on their line are image blocks.
    if (runs.length > 0 && runs.every((r) => r.kind === 'raw' && r.image !== undefined)) {
      for (const r of runs) if (r.kind === 'raw' && r.image !== undefined) this.blocks.push({ kind: 'image', assetRef: r.image.ref, alt: r.image.alt });
      return;
    }
    const listPrefix = this.lists.prefix(props, para.listText, () => this.loss('formatting', 'List items numbered with letters or Roman numerals are numbered with digits.'));
    if (listPrefix !== undefined && md.length > 0) md = listPrefix + md;
    const src = this.signals(props, para, text);
    const index = this.blocks.length;
    this.blocks.push(src === undefined ? { kind: 'para', md, text } : { kind: 'para', md, text, src });
    if (para.chars > 0) this.blockSizes.push({ index, size: mostUsed(para.sizes), chars: para.chars });
    if (props.align !== 'left' && props.align !== 'justify' && text.length > 0) this.loss('formatting', 'Centred and right-aligned paragraphs are kept as ordinary paragraphs.');
  }

  private flushRow(): void {
    const sink = this.body;
    if (sink.cellParts.length > 0) {
      sink.cells.push(joinCell(sink.cellParts));
      sink.cellParts = [];
    }
    if (sink.cells.length === 0) {
      this.inTableRun = false;
      return;
    }
    const cells = sink.cells;
    sink.cells = [];
    // A row of empty cells (Cocoa closes a table with one) adds nothing.
    if (cells.every((c) => c.md.length === 0)) return;
    if (!this.inTableRun) {
      this.inTableRun = true;
      this.tablesSeen += 1;
    }
    this.blocks.push({ kind: 'other', md: cells.map((c) => c.md).join(' | '), loss: 'table' });
  }

  private signals(props: ParaProps, para: Para, text: string): Signals | undefined {
    // An empty paragraph is itself the signal; only a page break before it adds to that.
    if (text.length === 0) return props.pagebb ? { pageBreakBefore: true } : undefined;
    const src: Signals = {};
    const style = this.styles.get(props.style);
    if (style !== undefined && style.name.length > 0 && !/^(normal|default|standard|body text)$/i.test(style.name)) src.styleName = style.name;
    const outline = props.outline ?? style?.outline;
    if (outline !== undefined) src.outlineLevel = outline;
    if (props.align !== 'left') src.align = props.align;
    if (para.chars > 0 && para.boldChars === para.chars) src.allBold = true;
    if (para.chars > 0 && para.capsChars === para.chars && /\p{L}/u.test(text)) src.allCaps = true;
    if (props.pagebb) src.pageBreakBefore = true;
    if (this.group.inToc) src.toc = true;
    return Object.keys(src).length === 0 ? undefined : src;
  }

  // ---- footnotes, comments, fields ----

  /** Makes the current group a note: its text goes to `sink`, with the default formatting. */
  openNote(dest: 'footnote' | 'annotation', sink: Sink): void {
    const g = this.group;
    g.dest = dest;
    g.sink = sink;
    g.chr = defaultChar(this.defaultFont);
    g.par = defaultPara();
  }

  openFootnote(): void {
    this.footnoteCount += 1;
    const label = String(this.footnoteCount);
    // The reference goes where the footnote stands in the text; `\chftn` (Word's automatic number) writes nothing.
    this.raw(`[^${label}]`, '');
    this.openNote('footnote', newSink('note', { label, blockIndex: this.blocks.length }));
  }

  finishNote(sink: Sink): void {
    // End the note's last paragraph inside the note.
    const md = escapeLineStarts(renderRuns(trimRuns(sink.para.runs)).trim());
    if (md.length > 0) sink.paras.push(md);
    sink.para = newPara();
    const body = sink.paras.join('\n\n');
    const blockIndex = sink.blockIndex ?? this.blocks.length;
    if (sink.label !== undefined) this.footnotes.push({ blockIndex, label: sink.label, md: body });
    else if (body.length > 0) this.comments.push(sink.author === undefined ? { blockIndex, md: body } : { blockIndex, md: body, author: sink.author });
  }

  private finishField(field: Field, sink: Sink): void {
    const inst = field.inst.trim();
    const name = /^([A-Za-z]+)/.exec(inst)?.[1]?.toUpperCase() ?? '';
    if (inst.length > 0) this.scanExtra.push({ where: `field ${name || 'instruction'}`, text: inst });
    if (name === 'TOC') this.loss('field', 'A table of contents field is kept as its text and marked as a table of contents.');
    else if (name.length > 0 && name !== 'HYPERLINK') this.loss('field', `${name} fields are kept as the text they showed.`);
    if (name !== 'HYPERLINK') return;
    const quoted = /HYPERLINK\s+(?:\\[a-z]\s+)*"([^"]*)"/i.exec(inst) ?? /HYPERLINK\s+(?:\\[a-z]\s+)*(\S+)/i.exec(inst);
    const internal = /\\l\b/.test(inst);
    const target = quoted?.[1] ?? '';
    const start = field.start;
    const para = sink.para;
    if (start === undefined || start.para !== para) {
      if (target.length > 0) this.links.push({ blockIndex: this.blocks.length, target, text: '', plainOffset: 0 });
      return;
    }
    const before = plainOf(para.runs.slice(0, start.run));
    const leading = (/^\s*/.exec(plainOf(para.runs))?.[0] ?? '').length;
    const plainOffset = Math.max(0, before.length - leading);
    const inner = para.runs.slice(start.run);
    const text = plainOf(inner);
    if (target.length > 0 && !internal && isSafeLinkTarget(target) && /^(https?:|mailto:)/i.test(target) && inner.length > 0) {
      para.runs.splice(start.run, inner.length, { kind: 'link', href: target, runs: inner });
      return;
    }
    if (target.length > 0) {
      this.links.push({ blockIndex: this.blocks.length, target: internal ? `#${target}` : target, text, plainOffset });
      if (!/^scrivcmt:/i.test(target)) this.loss('field', internal ? 'Links to a place inside the document are kept as their text.' : 'Links to targets other than web and mail addresses are kept as their text.');
    }
  }

  // ---- pictures ----

  finishPict(pict: Pict, parent: Group): void {
    if (!parent.chr.hidden && !parent.chr.deleted) this.placeImage(this.pictures.fromPict(pict), parent);
  }

  attachmentPicture(name: string, parent: Group): void {
    parent.sink.para.swallow = true;
    if (name.length > 0) this.placeImage(this.pictures.fromAttachment(name), parent);
  }

  private placeImage(image: PlacedImage | undefined, parent: Group): void {
    if (image !== undefined) this.raw(image.md, '', { ref: image.ref, alt: image.alt }, parent);
  }

  // ---- result ----

  loss(code: LossCode, message: string, count = 1): void {
    const key = `${code}\u0000${message}`;
    const entry = this.losses.get(key);
    if (entry === undefined) this.losses.set(key, { code, message, count });
    else entry.count += count;
  }

  private finish(): RtfImport {
    // Relative font sizes against the body text's size: the size most characters are set in.
    const totals = new Map<number, number>();
    for (const { size, chars } of this.blockSizes) totals.set(size, (totals.get(size) ?? 0) + chars);
    const bodySize = mostUsed(totals);
    for (const { index, size } of this.blockSizes) {
      const block = this.blocks[index];
      if (block === undefined || block.kind !== 'para' || size === bodySize || bodySize <= 0) continue;
      block.src = { ...block.src, fontSizeRel: Math.round((size / bodySize) * 100) / 100 };
    }
    if (this.hidden.trim().length > 0) {
      this.loss('formatting', 'Hidden text is not imported; it is listed for the scan.', countChars(this.hidden));
      this.scanExtra.push({ where: 'hidden text', text: this.hidden });
    }
    if (this.deleted.trim().length > 0) {
      this.loss('tracked-change', 'Text marked as deleted in tracked changes is not imported; inserted text is kept.', countChars(this.deleted));
      this.scanExtra.push({ where: 'deleted text', text: this.deleted });
    }
    if (this.tablesSeen > 0) this.loss('table', 'Tables are kept as one paragraph per row, with the cells separated by " | ".', this.tablesSeen);
    const fonts = this.usedFonts.size;
    if (fonts > 1) this.loss('formatting', 'Fonts are not kept; scenes use the project font.', fonts);
    if (this.usedColours.size > 0) this.loss('formatting', 'Text colours are not kept.', this.usedColours.size);
    if (this.usedHighlights.size > 0) this.loss('formatting', 'Highlights are not kept.', this.usedHighlights.size);
    const losses: LossWarning[] = [...this.losses.values()].map(({ code, message, count }) => ({ code, message, count }));
    const doc: ImportDocument = { blocks: this.blocks };
    if (this.footnotes.length > 0) doc.footnotes = this.footnotes;
    if (this.comments.length > 0) doc.comments = this.comments;
    if (Object.keys(this.metadata).length > 0) doc.metadata = this.metadata;
    if (this.pictures.assets.length > 0) doc.assets = this.pictures.assets;
    if (losses.length > 0) doc.losses = losses;
    return { document: doc, assetData: this.pictures.data, scanExtra: this.scanExtra, links: this.links, codePage: this.docCodePage };
  }
}

/** The characters a control symbol (`\` and one non-letter) stands for. */
const CONTROL_SYMBOLS: ReadonlyMap<number, string> = new Map([
  [0x5c, '\\'],
  [0x7b, '{'],
  [0x7d, '}'],
  [0x7e, '\u00A0'],
  [0x5f, '\u2011'],
  [0x09, '\t'],
]);

/** Symbol and OEM fonts: their bytes are read as windows-1252, and this says so. */
const FONT_CHARSET_LOSSES: ReadonlyMap<number, string> = new Map([
  [SYMBOL_CHARSET, 'Text set in a symbol font is kept as the letters its codes stand for, not as the symbols.'],
  [OEM_CHARSET, 'Text set in an OEM (DOS) font was read as Windows Western (1252); check its accented letters and line-drawing characters.'],
]);

/** The key with the largest count (the first such, in insertion order); 24, the default size, for an empty map. */
function mostUsed(counts: ReadonlyMap<number, number>): number {
  let key = 24;
  let best = -1;
  for (const [k, count] of counts) if (count > best) [key, best] = [k, count];
  return key;
}

function asciiOf(bytes: Uint8Array, from: number, to: number): string {
  let out = '';
  for (let k = from; k < to; k += 8192) out += String.fromCharCode(...bytes.subarray(k, Math.min(to, k + 8192)));
  return out;
}

function sameMarks(a: Marks, b: Marks): boolean {
  return a.b === b.b && a.i === b.i && a.s === b.s;
}

function countChars(text: string): number {
  return [...text.replace(/\s/g, '')].length;
}

const isBreakOrBlank = (run: Run): boolean => (run.kind === 'raw' && run.md === '\\\n') || (run.kind === 'text' && run.text.trim().length === 0);

/** Leading and trailing whitespace of a paragraph's runs, and a hard break at its end, are not part of it. */
function trimRuns(runs: readonly Run[]): Run[] {
  let end = runs.length;
  while (end > 0 && isBreakOrBlank(runs[end - 1] as Run)) end -= 1;
  let start = 0;
  while (start < end && isBreakOrBlank(runs[start] as Run)) start += 1;
  return runs.slice(start, end);
}

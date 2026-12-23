/**
 * The contact sheet's page plan — [storyboard.md](../../../docs/architecture/storyboard.md) §6.
 *
 * The plan is pure. Cards, geometry and text go in; the position of every card, picture, chip and line of text comes out, in
 * points with the origin at the top left. The plan has all the structure a contact sheet has (page count, capacity, reading
 * order, what sits inside the page), and the tests check it directly. This package names no PDF library: the exporter's
 * `contact-sheet-pdf` format calls {@link planContactSheet} and draws the plan itself (`drawContactSheet`, over `pdf-lib`, loaded
 * lazily). {@link planContactSheet} makes no reads: the caller says which pictures can be drawn, because a compile plans
 * synchronously and reads the image bytes later.
 *
 * Each page's header carries the title (from the header template), the page label, and a summary line:
 * the shot count, the animatic total and the shots left out of it for want of a duration (§2.2, the
 * board header's three numbers). Text is measured and wrapped by `./text-fit.ts`.
 */

import { nodeById, type ProjectState } from '@caotang/store';

import { animaticTotals } from './animatic.js';
import { cardSpecRowOf, durationText, isStoryboardFolder } from './model.js';
import { shotFieldOf } from './nodes.js';
import { exportNumbers, shotsInBinderOrder } from './ordering.js';
import { readShotMeta, storedOf } from './shot-meta.js';
import { PAGE_SIZES, SHEET_LAYOUT, type PageSize } from './sheet-layout.js';
import { firstWrappedLine, measureText, wrapText } from './text-fit.js';

/** One card's content, before it has a position. */
export interface SheetCard {
  readonly shotId: string;
  readonly shotNumber: number;
  readonly specRow: string;
  readonly action: string;
  /** Whether the image loaded. When false the card draws a placeholder with {@link placeholder}. */
  readonly image: boolean;
  readonly placeholder: string;
  /**
   * The line a paper-sheet card prints beside its number chip (`007 — The Ferry`, {@link paperCaptionOf}). Present marks the card as a
   * blank frame to draw on (storyboard.md §6): no picture, no placeholder, an empty ruled box.
   */
  readonly caption?: string;
}

export interface PlacedRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A run of text at a baseline. `y` is the baseline, measured down from the top of the page. */
export interface PlacedText {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly fontSize: number;
  /** Set when the run is drawn in bold: the header title, the page label and the number chip. The emitter reads this to
   * pick its base font, so the places it draws bold and the places it counts as bold can never drift apart. */
  readonly bold?: true;
}

export interface PlacedCard {
  readonly shotId: string;
  readonly shotNumber: number;
  /** The whole card: image, chip, spec row and action lines. */
  readonly frame: PlacedRect;
  /** The image box, or the placeholder box when there is no image. */
  readonly image: PlacedRect;
  readonly hasImage: boolean;
  readonly chip: PlacedRect;
  readonly chipText: PlacedText;
  /** The spec row's lines: none for an empty row, otherwise up to {@link SHEET_LAYOUT}`.specLines`, the last cut with an ellipsis. */
  readonly spec: readonly PlacedText[];
  readonly action: readonly PlacedText[];
  readonly placeholder?: PlacedText;
  /** Whether this card is a blank frame to draw on (storyboard.md §6, the paper sheet): the emitter draws an empty ruled box and no text in it. */
  readonly paper: boolean;
  /** A paper card's caption, on the chip's line to its right. */
  readonly caption?: PlacedText;
  /**
   * The placeholder's text and place, present on every card. An emitter that cannot draw a planned picture (its
   * bytes are gone, or the PDF engine cannot read them) draws this instead, so the card is never left blank.
   */
  readonly fallback: PlacedText;
}

export interface SheetPage {
  /** 0-based. */
  readonly index: number;
  readonly title: PlacedText;
  readonly pageLabel: PlacedText;
  /** The header's second line, when the plan was given one: the shot count and the animatic total. */
  readonly summary?: PlacedText;
  readonly cards: readonly PlacedCard[];
  /** Set on the single page of an empty sheet. */
  readonly emptyNote?: PlacedText;
}

export interface SheetGeometry {
  readonly width: number;
  readonly height: number;
  readonly margin: number;
  readonly headerHeight: number;
  readonly gutter: number;
  readonly columns: number;
}

export interface SheetPlan {
  readonly pageSize: PageSize;
  readonly geometry: SheetGeometry;
  readonly cardWidth: number;
  readonly cardHeight: number;
  readonly cardsPerPage: number;
  readonly pages: readonly SheetPage[];
}

export interface PaginateOptions {
  readonly pageSize?: PageSize;
  readonly columns?: number;
  /** The header text, already filled. Cut to one line, and to the room the page label leaves. */
  readonly headerText?: string;
  /** The header's second line, on every page. Cut to one line of the content width. */
  readonly summaryText?: string;
  readonly emptyText?: string;
}

/**
 * The page plan for a list of cards. Cards fill each page row by row, left to right then down, in the
 * order given, which is binder order. A sheet with no cards is one page with a note, not zero pages, so
 * a printed sheet always has something on it.
 */
export function paginate(cards: readonly SheetCard[], options: PaginateOptions = {}): SheetPlan {
  const pageSize = options.pageSize ?? 'A4';
  const size = PAGE_SIZES[pageSize];
  const columns = options.columns ?? SHEET_LAYOUT.columns;
  if (!Number.isInteger(columns) || columns < 1 || columns > 6) {
    throw new Error('contact-sheet columns must be a whole number from 1 to 6');
  }

  const { margin, headerHeight, gutter, textGap, lineHeight, specLineHeight, specLines, actionLines, imageAspect } = SHEET_LAYOUT;
  const geometry: SheetGeometry = { width: size.width, height: size.height, margin, headerHeight, gutter, columns };
  const contentWidth = size.width - 2 * margin;
  const cardWidth = (contentWidth - gutter * (columns - 1)) / columns;
  const imageHeight = cardWidth * imageAspect;
  const cardHeight = imageHeight + textGap + specLines * specLineHeight + actionLines * lineHeight + textGap;
  const contentHeight = size.height - 2 * margin - headerHeight;
  const rows = Math.floor((contentHeight + gutter) / (cardHeight + gutter));
  if (rows < 1) throw new Error('the page is too small for one contact-sheet card at this column count');
  const cardsPerPage = rows * columns;

  const pageCount = Math.max(1, Math.ceil(cards.length / cardsPerPage));
  const { headerFontSize, summaryFontSize } = SHEET_LAYOUT;
  const headerY = margin + headerFontSize;
  const summary: PlacedText | undefined = options.summaryText === undefined ? undefined : {
    text: firstWrappedLine(options.summaryText, contentWidth, summaryFontSize),
    x: margin,
    y: headerY + 4 + summaryFontSize,
    fontSize: summaryFontSize,
  };
  const emptyNote: PlacedText = { text: options.emptyText ?? 'No shots yet.', x: margin, y: margin + headerHeight + 24, fontSize: headerFontSize };
  const pages: SheetPage[] = [];
  for (let index = 0; index < pageCount; index += 1) {
    const label = `Page ${index + 1} of ${pageCount}`;
    const labelWidth = measureText(label, headerFontSize);
    const headerLine = firstWrappedLine(options.headerText ?? '', Math.max(0, contentWidth - 12 - labelWidth), headerFontSize);
    const page = cards.slice(index * cardsPerPage, (index + 1) * cardsPerPage);
    pages.push({
      index,
      title: { text: headerLine, x: margin, y: headerY, fontSize: headerFontSize, bold: true },
      pageLabel: { text: label, x: size.width - margin - labelWidth, y: headerY, fontSize: headerFontSize, bold: true },
      ...(summary !== undefined ? { summary } : {}),
      cards: page.map((card, slot) => placeCard(card, slot, columns, cardWidth, cardHeight, imageHeight)),
      ...(cards.length === 0 ? { emptyNote } : {}),
    });
  }
  return { pageSize, geometry, cardWidth, cardHeight, cardsPerPage, pages };
}

/** Places one card in its slot on a page, and everything inside it. */
function placeCard(
  card: SheetCard,
  slot: number,
  columns: number,
  cardWidth: number,
  cardHeight: number,
  imageHeight: number,
): PlacedCard {
  const { margin, headerHeight, gutter, gap, textGap, lineHeight, specLineHeight, specLines, actionLines, chipFontSize, chipHeight, specFontSize, actionFontSize } = SHEET_LAYOUT;
  const column = slot % columns;
  const row = Math.floor(slot / columns);
  const x = margin + column * (cardWidth + gutter);
  const y = margin + headerHeight + row * (cardHeight + gutter);

  const chipText = String(card.shotNumber);
  const chipWidth = Math.max(14, measureText(chipText, chipFontSize) + 6);
  const specY = y + imageHeight + textGap + specFontSize;
  const actionY = y + imageHeight + textGap + specLines * specLineHeight + actionFontSize;
  const specText = wrapText(card.specRow, cardWidth, specFontSize, specLines);
  const actionText = wrapText(card.action, cardWidth, actionFontSize, actionLines);
  const paper = card.caption !== undefined;
  const captionX = x + gap + chipWidth + 4;
  const chipY = y + gap + chipFontSize + 1;
  const caption: PlacedText | undefined =
    card.caption === undefined
      ? undefined
      : { text: firstWrappedLine(card.caption, x + cardWidth - gap - captionX, chipFontSize), x: captionX, y: chipY, fontSize: chipFontSize };
  const fallback: PlacedText = {
    text: paper ? '' : firstWrappedLine(card.placeholder, cardWidth - 2 * gap, actionFontSize),
    x: x + gap,
    y: y + imageHeight / 2 + actionFontSize / 2,
    fontSize: actionFontSize,
  };
  const placeholder = card.image || paper ? undefined : fallback;

  return {
    shotId: card.shotId,
    shotNumber: card.shotNumber,
    frame: { x, y, width: cardWidth, height: cardHeight },
    image: { x, y, width: cardWidth, height: imageHeight },
    hasImage: card.image,
    paper,
    chip: { x: x + gap, y: y + gap, width: chipWidth, height: chipHeight },
    chipText: { text: chipText, x: x + gap + 3, y: chipY, fontSize: chipFontSize, bold: true },
    spec: specText.map((text, index) => ({ text, x, y: specY + index * specLineHeight, fontSize: specFontSize })),
    action: actionText.map((text, index) => ({ text, x, y: actionY + index * lineHeight, fontSize: actionFontSize })),
    ...(placeholder !== undefined ? { placeholder } : {}),
    ...(caption !== undefined ? { caption } : {}),
    fallback,
  };
}

/** The filled template. `{name}` is replaced; a name with no value is left as written, so a typo shows (the exporter's rule). */
export function fillTemplate(pattern: string, values: Readonly<Record<string, string>>): string {
  return pattern.replace(/\{([A-Za-z]+)\}/g, (whole, name: string) =>
    Object.hasOwn(values, name) ? (values[name] ?? '') : whole,
  );
}

export interface ContactSheetOptions {
  readonly pageSize?: PageSize;
  readonly columns?: number;
  /** A header template. `{project}`, `{storyboard}` and `{date}` are filled. Defaults to `{storyboard}`. */
  readonly headerTemplate?: string;
  readonly project?: string;
  readonly storyboard?: string;
  /** The date `{date}` shows, as YYYY-MM-DD. Wins over {@link now}; the exporter passes the writer's local day. */
  readonly date?: string;
  /** The moment `{date}` is taken from when no {@link date} is given (its UTC day). Defaults to now. Pass it in tests. */
  readonly now?: Date;
  /**
   * Plan a sheet of blank frames to draw on (storyboard.md §6, the paper-photo round trip): no card draws a picture or the placeholder,
   * and each carries a caption of its zero-padded number and title. The geometry is the picture sheet's. Absent is off.
   */
  readonly paperFrames?: boolean;
}

/** Whether a planned picture can be drawn, and, when it cannot, the note that says why. */
export type SheetImageStatus = { readonly drawn: true } | { readonly drawn: false; readonly note: string };

/** The plan of a contact sheet, with what it was built from: the notes, and the picture each drawn card points at. */
export interface ContactSheetPlan {
  readonly plan: SheetPlan;
  readonly notes: readonly string[];
  /** Shot id to the asset id of the picture its card draws. Only the cards whose picture {@link SheetImageStatus} said can be drawn. */
  readonly pictures: ReadonlyMap<string, string>;
  /** How many shots the sheet holds. */
  readonly shotCount: number;
}

/**
 * A paper card's caption: the shot number zero-padded to three digits, the form a photograph's file name carries (`007.jpg`), and the
 * title after a dash. The shot's title may hold line breaks, which a caption does not.
 */
export function paperCaptionOf(shotNumber: number, title: string): string {
  const number = String(shotNumber).padStart(3, '0');
  const words = title.split(/\s+/).filter((part) => part !== '').join(' ');
  return words === '' ? number : `${number} — ${words}`;
}

/**
 * The spec row a contact-sheet card prints: the board's M-size row (§3.1), `shotSize · cameraAngle · cameraMovement ·
 * durationSec s`, with `lens · transition` after it when they are set, in the shot editor's words ({@link cardSpecRowOf}).
 */
export function sheetSpecRowOf(stored: Readonly<Record<string, unknown>>): string {
  return cardSpecRowOf(stored);
}

/**
 * The header's summary line: the shot count, the animatic total, and how many shots are left out of it because they
 * have no duration (§2.2). The board's header says the same three numbers. `selection` is read as a selection, as
 * {@link animaticTotals} reads it: a folder stands for the shots under it, each shot counts once, and an id that is no
 * shot counts for nothing, so the count and the total are always over the same shots.
 */
export function sheetSummaryOf(state: ProjectState, selection: readonly string[]): string {
  const totals = animaticTotals(state, selection);
  const count = totals.timedCount + totals.untimed.length;
  const shots = `${count} ${count === 1 ? 'shot' : 'shots'}`;
  const untimed = totals.untimed.length;
  const left = untimed === 0 ? '' : ` (${untimed} ${untimed === 1 ? 'shot' : 'shots'} without a duration left out)`;
  return `${shots} · ${durationText(totals.seconds)} s of animatic${left}`;
}

/**
 * The plan of a contact sheet from the project, with no reads. `imageStatus` says, for each asset id a shot names,
 * whether its picture can be drawn; a card whose picture cannot be drawn shows its caption (`imageAlt`), or "No image",
 * and the note is kept once per asset. Cards are the shots under the selection in binder order, numbered 1 to n as the
 * shot list numbers them.
 */
export function planContactSheet(
  state: ProjectState,
  selection: readonly string[] | undefined,
  imageStatus: (assetId: string) => SheetImageStatus,
  options: ContactSheetOptions = {},
): ContactSheetPlan {
  const notes: string[] = [];
  for (const id of selection ?? []) {
    if (nodeById(state, id) === undefined) notes.push(`no node "${id}" in the project, so nothing was drawn for it`);
  }

  const shots = shotsInBinderOrder(state, selection);
  const numbers = exportNumbers(shots);
  const pictures = new Map<string, string>();
  const statuses = new Map<string, SheetImageStatus>();
  const cards: SheetCard[] = [];
  const paper = options.paperFrames === true;

  for (const node of shots) {
    const shotNumber = numbers.get(node.id) ?? 0;
    const read = readShotMeta(shotFieldOf(node));
    const assetId = paper ? undefined : read.meta.image;
    let hasImage = false;
    if (assetId !== undefined) {
      let status = statuses.get(assetId);
      if (status === undefined) {
        status = imageStatus(assetId);
        statuses.set(assetId, status);
        if (!status.drawn) notes.push(status.note);
      }
      if (status.drawn) {
        hasImage = true;
        pictures.set(node.id, assetId);
      }
    }
    cards.push({
      shotId: node.id,
      shotNumber,
      specRow: sheetSpecRowOf(storedOf(shotFieldOf(node)) ?? {}),
      action: read.meta.action ?? '',
      image: hasImage,
      placeholder: read.meta.imageAlt ?? 'No image',
      ...(paper ? { caption: paperCaptionOf(shotNumber, node.title) } : {}),
    });
  }

  const storyboardName = options.storyboard ?? storyboardNameOf(state, selection, shots);
  const date = options.date ?? (options.now ?? new Date()).toISOString().slice(0, 10);
  const headerText = fillTemplate(options.headerTemplate ?? '{storyboard}', {
    project: options.project ?? '',
    storyboard: storyboardName,
    date,
  });

  const plan = paginate(cards, {
    ...(options.pageSize !== undefined ? { pageSize: options.pageSize } : {}),
    ...(options.columns !== undefined ? { columns: options.columns } : {}),
    headerText,
    summaryText: sheetSummaryOf(state, shots.map((node) => node.id)),
  });
  return { plan, notes, pictures, shotCount: shots.length };
}

/**
 * The name `{storyboard}` fills: the one storyboard folder the selection names, else the one storyboard every shot sits in,
 * else "All shots".
 */
function storyboardNameOf(state: ProjectState, selection: readonly string[] | undefined, shots: readonly { readonly parentId: string | null }[]): string {
  const single = selection?.length === 1 && selection[0] !== undefined ? nodeById(state, selection[0]) : undefined;
  if (single !== undefined && isStoryboardFolder(single)) return single.title;
  const parents = new Set(shots.map((node) => node.parentId));
  if (parents.size === 1) {
    const [parentId] = [...parents];
    const parent = parentId === null || parentId === undefined ? undefined : nodeById(state, parentId);
    if (parent !== undefined && isStoryboardFolder(parent)) return parent.title;
  }
  return 'All shots';
}

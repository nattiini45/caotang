/**
 * Row shapes, set constants and the wording rules of the timeline's proposal model
 * ([timeline.md §4.1 to §4.5](docs/architecture/timeline.md)): what a gesture, an Agenda cell or a finding's quick action
 * adds to the tray. Types and tables only, with no project reads: `reading.ts` reads the project, `propose.ts` changes
 * the set, `build.ts` turns rows into one batch and `suggestions.ts` derives the dependent rows. Re-exported by
 * timeline-proposals.ts.
 */
import { TIMELINE_OPS_MAX, isDayOffset, type DeclaredStoryPart, type TimelineProjection } from '@caotang/bus';

/**
 * The part a row proposes or reads: a declared part, or `main`, the main-story mark (`mainStory`, timeline.md §2.3) that overrides a
 * prologue or epilogue folder above. The bus keeps the two apart (`storyPart` and `mainStory`); the rows hold them as one choice.
 */
export type ProposalPart = DeclaredStoryPart | 'main';

/* ------------------------------------------------------------------ *
 * Rows
 * ------------------------------------------------------------------ */

/** Where a row came from. A suggestion is derived (timeline.md §4.5) and starts unchecked. */
export type RowOrigin = 'gesture' | 'agenda' | 'menu' | 'finding' | 'suggestion';

/** A scalar the row changes: the value it read, and the value it asks for. `null` is absent (or, for `to`, a clear). */
export interface Change<T> {
  readonly base: T | null;
  readonly to: T | null;
}

/** The `after` list of a scene as the row changes it: the whole list it read, and what it adds and removes. */
export interface AfterChange {
  readonly base: readonly string[] | null;
  readonly add: readonly string[];
  readonly remove: readonly string[];
}

export interface MetaRow {
  readonly kind: 'meta';
  readonly id: string;
  readonly nodeId: string;
  readonly origin: RowOrigin;
  readonly day?: Change<number>;
  readonly duration?: Change<number>;
  /** `base` and `to` are always modes; `linear` stands for no declaration. */
  readonly mode?: Change<string>;
  readonly pov?: Change<string>;
  readonly part?: Change<ProposalPart>;
  readonly after?: AfterChange;
  /** A suggestion: the scenes whose move it follows from. */
  readonly because?: readonly string[];
}

/** A scene's place among its parent's children: its parent and the sibling before it (`null` is first). */
export interface Place {
  readonly parentId: string;
  readonly predecessorId: string | null;
}

/** Where a move puts a scene: under `parentId`, right after `anchorId` (`null` is first). Resolved against the rows before it when applied. */
export interface MoveTarget {
  readonly parentId: string;
  readonly anchorId: string | null;
}

export interface MoveRow {
  readonly kind: 'move';
  readonly id: string;
  readonly nodeId: string;
  readonly origin: RowOrigin;
  readonly base: Place;
  readonly to: MoveTarget;
}

export interface ShiftRow {
  readonly kind: 'shift';
  readonly id: string;
  readonly origin: RowOrigin;
  readonly delta: number;
  readonly nodeIds: readonly string[];
  /** The days the set had when the shift was proposed. The fingerprint of these is the shift's `expect`. */
  readonly baseDays: Readonly<Record<string, number>>;
}

/** A picture's day pin: a day, a label, both, or none (`null`). The shape `picture-when` carries (timeline.md §9.1). */
export type PinWhen = { readonly dayOffset?: number; readonly label?: string } | null;

/**
 * A picture's day pin moved. It names the placement (`linkId`), not a scene, so it never touches a day on a scene; `base` is the pin
 * the row read and `to` the pin it asks for, and `base` is the apply's `expect.when`.
 */
export interface PinRow {
  readonly kind: 'pin';
  readonly id: string;
  readonly origin: RowOrigin;
  readonly linkId: string;
  readonly assetId: string;
  readonly base: PinWhen;
  readonly to: PinWhen;
}

export type Row = MetaRow | MoveRow | ShiftRow | PinRow;

export interface ProposalSet {
  readonly rows: readonly Row[];
  readonly nextId: number;
}

export const EMPTY_PROPOSALS: ProposalSet = { rows: [], nextId: 1 };

/** The most rows the tray holds: one row is at least one op, and a batch takes {@link TIMELINE_OPS_MAX}. */
export const ROWS_MAX = TIMELINE_OPS_MAX;

/** Above this many scenes a multi-select nudge is one shift (timeline.md §4.2). */
export const SHIFT_ABOVE = 20;

export const META_FIELDS = ['day', 'duration', 'mode', 'pov', 'part', 'after'] as const;
export type MetaField = (typeof META_FIELDS)[number];

/** The fields a meta row changes as one scalar each; `after` is a list and is handled on its own. */
export const SCALAR_FIELDS = ['day', 'duration', 'mode', 'pov', 'part'] as const;
export type ScalarField = (typeof SCALAR_FIELDS)[number];
export type MutableMetaRow = { -readonly [K in keyof MetaRow]: MetaRow[K] };
export type ScalarChanges = Partial<Record<ScalarField, Change<unknown>>>;

export interface MetaIntent {
  readonly day?: number | null;
  readonly duration?: number | null;
  readonly mode?: string;
  readonly pov?: string | null;
  readonly part?: ProposalPart | null;
  readonly afterAdd?: readonly string[];
  readonly afterRemove?: readonly string[];
}

/** A pin as the row keeps it: no empty object, and no key holding `undefined`, so two pins compare by their fields. */
export function normalPin(when: { readonly dayOffset?: number | undefined; readonly label?: string | undefined } | null | undefined): PinWhen {
  if (when === null || when === undefined) return null;
  const pin: { dayOffset?: number; label?: string } = {};
  if (when.dayOffset !== undefined) pin.dayOffset = when.dayOffset;
  if (when.label !== undefined) pin.label = when.label;
  return pin.dayOffset === undefined && pin.label === undefined ? null : pin;
}

export function samePin(a: PinWhen, b: PinWhen): boolean {
  if (a === null || b === null) return a === b;
  return a.dayOffset === b.dayOffset && a.label === b.label;
}

/** `pin` with its day changed to `day`; the label it had stays. */
export function pinWithDay(pin: PinWhen, day: number): PinWhen {
  return pin?.label === undefined ? { dayOffset: day } : { dayOffset: day, label: pin.label };
}

export interface Suggestion {
  readonly nodeId: string;
  /** The scenes whose move makes this one violate its `after` link. */
  readonly because: readonly string[];
  readonly day: number;
  readonly base: number;
}

/** The most suggestion rows kept. The tray shows ten of them and the count of the rest. */
export const SUGGESTIONS_KEPT = 100;

/** The suggested rows the tray shows before "Show N more". */
export const SUGGESTIONS_VISIBLE = 10;

/** Whether a scene's day sits on the wrong side of the main story for its part (timeline.md §3.4). */
export function datedInsideMain(part: ProposalPart, day: number | null, main: { readonly start?: number; readonly end?: number } | undefined): boolean {
  if (day === null || main === undefined) return false;
  if (part === 'prologue') return main.start !== undefined && day >= main.start;
  if (part === 'epilogue') return main.end !== undefined && day < main.end;
  return false;
}

/** The kinds of change the batch's Apply counts, in the order it says them. */
const BATCH_KINDS = ['days', 'durations', 'modes', 'povs', 'parts', 'orderings', 'moves', 'shifts', 'pins'] as const;

/** The counts the batch's Apply says: "3 days, 1 duration, 1 move". */
export interface BatchWords {
  readonly total: number;
  readonly parts: readonly { readonly kind: (typeof BATCH_KINDS)[number]; readonly count: number }[];
}

export function batchWords(projection: TimelineProjection | undefined): BatchWords {
  if (projection === undefined) return { total: 0, parts: [] };
  const { counts } = projection;
  return { total: counts.total, parts: BATCH_KINDS.map((kind) => ({ kind, count: counts[kind] })).filter((entry) => entry.count > 0) };
}

/** Whether a number is a day the patch accepts, for a cell or a field to check before it proposes. */
export const isProposableDay: (value: number) => boolean = isDayOffset;

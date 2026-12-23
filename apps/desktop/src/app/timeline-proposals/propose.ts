/**
 * Adding to the proposal set, coalescing against the original base, and keeping rows honest: a second change to the same
 * scene joins its row with the base kept and the latest target winning, stale rows are detected against the project, and a
 * row is re-based from what the project holds now ([timeline.md §4.2, §4.4](docs/architecture/timeline.md)). Pure
 * functions over `ProjectState`; the row shapes live in rows.ts and the project reads in reading.ts.
 */
import { TIMELINE_SHIFT_NODES_MAX, shiftFingerprint } from '@caotang/bus';
import type { ProjectState } from '@caotang/store';
import { declaredOf, datedAmong, daysOf, linkOf, metaOf, pinNow, placeOf, sameList } from './reading.js';

import {
  META_FIELDS,
  ROWS_MAX,
  SCALAR_FIELDS,
  normalPin,
  samePin,
  type AfterChange,
  type Change,
  type MetaField,
  type MetaIntent,
  type MetaRow,
  type MoveRow,
  type MoveTarget,
  type MutableMetaRow,
  type PinRow,
  type PinWhen,
  type ProposalSet,
  type Row,
  type RowOrigin,
  type ScalarChanges,
  type ScalarField,
  type ShiftRow,
} from './rows.js';

const setKey = (ids: readonly string[]): string => [...ids].sort().join('\u0000');

function scalar<T>(existing: Change<T> | undefined, base: T | null, to: T | null): Change<T> | undefined {
  const origin = existing === undefined ? base : existing.base;
  return origin === to ? undefined : { base: origin, to };
}

function listAfter(change: AfterChange | undefined, current: readonly string[] | null): readonly string[] {
  const base = change === undefined ? (current ?? []) : (change.base ?? []);
  const result = base.filter((id) => !(change?.remove ?? []).includes(id));
  for (const id of change?.add ?? []) if (!result.includes(id)) result.push(id);
  return result;
}

function afterChange(existing: AfterChange | undefined, current: readonly string[] | null, intent: MetaIntent): AfterChange | undefined {
  if (intent.afterAdd === undefined && intent.afterRemove === undefined) return existing;
  const base = existing === undefined ? current : existing.base;
  const target = [...listAfter(existing, current)];
  for (const id of intent.afterRemove ?? []) {
    const at = target.indexOf(id);
    if (at !== -1) target.splice(at, 1);
  }
  for (const id of intent.afterAdd ?? []) if (!target.includes(id)) target.push(id);
  const was = base ?? [];
  const add = target.filter((id) => !was.includes(id));
  const remove = was.filter((id) => !target.includes(id));
  return add.length === 0 && remove.length === 0 ? undefined : { base, add, remove };
}

const hasFields = (row: MetaRow): boolean => META_FIELDS.some((field) => row[field] !== undefined);

/** Sets each scalar field `change` answers for on `row`, leaving out the ones it answers `undefined` for. */
function withScalars(row: MutableMetaRow, change: (field: ScalarField) => Change<unknown> | undefined): MutableMetaRow {
  for (const field of SCALAR_FIELDS) {
    const value = change(field);
    if (value !== undefined) (row as ScalarChanges)[field] = value;
  }
  return row;
}

function replaceRow(set: ProposalSet, id: string, next: Row | undefined): ProposalSet {
  const rows = next === undefined ? set.rows.filter((row) => row.id !== id) : set.rows.map((row) => (row.id === id ? next : row));
  return { ...set, rows };
}

/** Whether the tray has no room for another row of the writer's own; suggestions do not count. */
const isFull = (set: ProposalSet): boolean => set.rows.filter((row) => row.origin !== 'suggestion').length >= ROWS_MAX;

const rowIdFor = (set: ProposalSet, existing: Row | undefined): string => existing?.id ?? `row-${set.nextId}`;

/** `row` added at the end of the set, or put in the place of the row it continues. */
function upsertRow(set: ProposalSet, existing: Row | undefined, row: Row): ProposalSet {
  return existing === undefined ? { rows: [...set.rows, row], nextId: set.nextId + 1 } : replaceRow(set, existing.id, row);
}

/** The row dropped from the set when it was there; otherwise the set as it was. */
const dropRow = (set: ProposalSet, existing: Row | undefined): ProposalSet => (existing === undefined ? set : replaceRow(set, existing.id, undefined));

/**
 * Adds a scene's change to the set. A second change to the same scene joins its row, the **base kept and the latest target winning**,
 * and a field that returns to its base value drops out, and a row left with no field drops out with it (timeline.md §4.2).
 */
export function proposeMeta(set: ProposalSet, state: ProjectState, nodeId: string, intent: MetaIntent, origin: RowOrigin = 'gesture'): ProposalSet {
  const existing = set.rows.find((row): row is MetaRow => row.kind === 'meta' && row.nodeId === nodeId);
  if (existing === undefined && isFull(set)) return set;
  const current = declaredOf(state, nodeId);
  const next: MutableMetaRow = {
    kind: 'meta',
    id: rowIdFor(set, existing),
    nodeId,
    // A suggestion the writer edits is theirs from then on.
    origin: existing === undefined || existing.origin === 'suggestion' ? origin : existing.origin,
  };
  if (existing?.because !== undefined && origin === 'suggestion') next.because = existing.because;
  withScalars(next, (field) => {
    const held: Change<unknown> | undefined = existing?.[field];
    return intent[field] === undefined ? held : scalar<unknown>(held, current[field], intent[field]);
  });
  const after = afterChange(existing?.after, current.after, intent);
  if (after !== undefined) next.after = after;
  if (!hasFields(next)) return dropRow(set, existing);
  return upsertRow(set, existing, next);
}

/** Puts a scene somewhere else in the binder. The base is where the scene is in the project now, kept across later moves of the same scene. */
export function proposeMove(set: ProposalSet, state: ProjectState, nodeId: string, to: MoveTarget, origin: RowOrigin = 'gesture'): ProposalSet {
  if (to.anchorId === nodeId) return set;
  const existing = set.rows.find((row): row is MoveRow => row.kind === 'move' && row.nodeId === nodeId);
  if (existing === undefined && isFull(set)) return set;
  const base = existing?.base ?? placeOf(state.manifest.tree, nodeId);
  if (base === undefined) return set;
  if (to.parentId === base.parentId && to.anchorId === base.predecessorId) return dropRow(set, existing);
  return upsertRow(set, existing, { kind: 'move', id: rowIdFor(set, existing), nodeId, origin: existing?.origin ?? origin, base, to });
}

/**
 * Shifts a set of dated scenes by `delta` days as one row. A repeat on the same set adds to its delta and a delta that comes back
 * to zero drops the row; the set is never cascaded into (timeline.md §4.5).
 */
export function proposeShift(set: ProposalSet, state: ProjectState, delta: number, nodeIds: readonly string[], origin: RowOrigin = 'menu'): ProposalSet {
  if (!Number.isInteger(delta) || delta === 0) return set;
  const { dated } = datedAmong(state, nodeIds);
  if (dated.length === 0 || dated.length > TIMELINE_SHIFT_NODES_MAX) return set;
  const key = setKey(dated);
  const existing = set.rows.find((row): row is ShiftRow => row.kind === 'shift' && setKey(row.nodeIds) === key);
  const total = (existing?.delta ?? 0) + delta;
  if (existing !== undefined && total === 0) return replaceRow(set, existing.id, undefined);
  if (existing === undefined && isFull(set)) return set;
  const baseDays = existing === undefined ? daysOf(state, dated) : { ...existing.baseDays };
  return upsertRow(set, existing, { kind: 'shift', id: rowIdFor(set, existing), origin: existing?.origin ?? origin, delta: total, nodeIds: dated, baseDays });
}

/**
 * Moves a picture's pin as one row. A second move of the same placement joins its row, **the base kept and the latest target winning**,
 * and a pin that comes back to what the project holds drops the row (timeline.md §4.2 applies to pins as it does to scenes). A
 * placement the project does not hold adds nothing.
 */
export function proposePin(set: ProposalSet, state: ProjectState, linkId: string, to: PinWhen, origin: RowOrigin = 'gesture'): ProposalSet {
  const link = linkOf(state, linkId);
  if (link === undefined) return set;
  const existing = set.rows.find((row): row is PinRow => row.kind === 'pin' && row.linkId === linkId);
  if (existing === undefined && isFull(set)) return set;
  const base = existing?.base ?? normalPin(link.when);
  const target = normalPin(to);
  if (samePin(base, target)) return dropRow(set, existing);
  return upsertRow(set, existing, { kind: 'pin', id: rowIdFor(set, existing), origin: existing?.origin ?? origin, linkId, assetId: link.assetId, base, to: target });
}

export function removeRow(set: ProposalSet, id: string): ProposalSet {
  return replaceRow(set, id, undefined);
}

/** The shift row's delta edited in the tray. Zero removes it. */
export function setShiftDelta(set: ProposalSet, id: string, delta: number): ProposalSet {
  const row = set.rows.find((candidate): candidate is ShiftRow => candidate.kind === 'shift' && candidate.id === id);
  if (row === undefined) return set;
  return !Number.isInteger(delta) || delta === 0 ? replaceRow(set, id, undefined) : replaceRow(set, id, { ...row, delta });
}

/* ------------------------------------------------------------------ *
 * Stale rows
 * ------------------------------------------------------------------ */

/**
 * The fields of a row whose base no longer matches the project: an Inspector edit, an agent turn, an undo or a binder move made after
 * the row was proposed. A row with any is stale and is not applied until it is re-based or removed (timeline.md §4.4).
 */
export function staleFields(state: ProjectState, row: Row): MetaField[] | 'gone' | 'place' | 'days' | 'pin' | readonly [] {
  const present = (id: string): boolean => state.manifest.tree.some((node) => node.id === id);
  if (row.kind === 'pin') {
    const now = pinNow(state, row.linkId);
    if (now === undefined) return 'gone';
    return samePin(now, row.base) ? [] : 'pin';
  }
  if (row.kind === 'shift') {
    const meta = metaOf(state);
    if (row.nodeIds.some((id) => !present(id) || meta[id]?.dayOffset === undefined)) return 'days';
    const now = shiftFingerprint(row.nodeIds.map((nodeId) => ({ nodeId, dayOffset: meta[nodeId]?.dayOffset as number })));
    const then = shiftFingerprint(row.nodeIds.map((nodeId) => ({ nodeId, dayOffset: row.baseDays[nodeId] as number })));
    return now === then ? [] : 'days';
  }
  if (!present(row.nodeId)) return 'gone';
  if (row.kind === 'move') {
    const place = placeOf(state.manifest.tree, row.nodeId);
    return place !== undefined && place.parentId === row.base.parentId && place.predecessorId === row.base.predecessorId ? [] : 'place';
  }
  const current = declaredOf(state, row.nodeId);
  const stale: MetaField[] = SCALAR_FIELDS.filter((field) => row[field] !== undefined && row[field].base !== current[field]);
  if (row.after !== undefined && !sameList(row.after.base, current.after)) stale.push('after');
  return stale;
}

/**
 * The row read again from the project: every base becomes what the project holds now, the target is kept, and a field whose target
 * is now what the project holds drops out. A row left empty is removed. The project is read, never written.
 */
export function rebaseRow(set: ProposalSet, state: ProjectState, id: string): ProposalSet {
  const row = set.rows.find((candidate) => candidate.id === id);
  if (row === undefined) return set;
  if (row.kind === 'pin') {
    const now = pinNow(state, row.linkId);
    if (now === undefined || samePin(row.to, now)) return replaceRow(set, id, undefined);
    return replaceRow(set, id, { ...row, base: now });
  }
  if (row.kind === 'move') {
    const place = placeOf(state.manifest.tree, row.nodeId);
    if (place === undefined) return replaceRow(set, id, undefined);
    if (row.to.parentId === place.parentId && row.to.anchorId === place.predecessorId) return replaceRow(set, id, undefined);
    return replaceRow(set, id, { ...row, base: place });
  }
  if (row.kind === 'shift') {
    const { dated } = datedAmong(state, row.nodeIds);
    if (dated.length === 0) return replaceRow(set, id, undefined);
    return replaceRow(set, id, { ...row, nodeIds: dated, baseDays: daysOf(state, dated) });
  }
  if (!state.manifest.tree.some((node) => node.id === row.nodeId)) return replaceRow(set, id, undefined);
  const current = declaredOf(state, row.nodeId);
  const next = withScalars({ kind: 'meta', id: row.id, nodeId: row.nodeId, origin: row.origin }, (field) => {
    const change: Change<unknown> | undefined = row[field];
    return change === undefined || change.to === current[field] ? undefined : { base: current[field], to: change.to };
  });
  if (row.after !== undefined) {
    const target = listAfter(row.after, null);
    const was = current.after ?? [];
    const add = target.filter((entry) => !was.includes(entry));
    const remove = was.filter((entry) => !target.includes(entry) && (row.after as AfterChange).remove.includes(entry));
    if (add.length > 0 || remove.length > 0) next.after = { base: current.after, add, remove };
  }
  return replaceRow(set, id, hasFields(next) ? next : undefined);
}

/**
 * Dependant suggestions (timeline.md §4.5): the scenes that would newly break an `after` link because a row moved another
 * scene, one hop from the writer's own rows and never a cascade, and the sync that keeps suggestion rows in line with what
 * the other rows imply. Pure over `ProjectState`; the row shapes live in rows.ts and the project reads in reading.ts.
 */
import { isDayOffset } from '@caotang/bus';
import type { ProjectState } from '@caotang/store';
import { declaredOf, metaOf } from './reading.js';
import { SUGGESTIONS_KEPT, type ProposalSet, type Row, type Suggestion } from './rows.js';

/**
 * The scenes that would newly break "A follows B" because a row moved B: each is proposed to go to the day B now ends, one hop from the
 * rows the writer made. A shift's own set is never suggested to (the set moves together), and rows that are themselves suggestions
 * start no further hop.
 */
export function deriveSuggestions(state: ProjectState, rows: readonly Row[]): Suggestion[] {
  const sources = rows.filter((row) => row.origin !== 'suggestion');
  if (sources.length === 0) return [];
  const meta = metaOf(state);
  const moved = new Map<string, { oldEnd: number; newEnd: number }>();
  const inShift = new Set<string>();
  for (const row of sources) {
    if (row.kind === 'shift') {
      for (const id of row.nodeIds) {
        inShift.add(id);
        const day = meta[id]?.dayOffset;
        if (day === undefined) continue;
        const dur = meta[id]?.durationDays ?? 0;
        moved.set(id, { oldEnd: day + dur, newEnd: day + row.delta + dur });
      }
    } else if (row.kind === 'meta' && (row.day !== undefined || row.duration !== undefined)) {
      const current = declaredOf(state, row.nodeId);
      const start = row.day === undefined ? current.day : row.day.to;
      if (start === null) continue;
      const dur = (row.duration === undefined ? current.duration : row.duration.to) ?? 0;
      // A scene that had no day was not compared, so nothing it breaks is a break it already had.
      const oldEnd = current.day === null ? Number.NEGATIVE_INFINITY : current.day + (current.duration ?? 0);
      moved.set(row.nodeId, { oldEnd, newEnd: start + dur });
    }
  }
  if (moved.size === 0) return [];
  const pendingDay = new Map<string, number | null>();
  for (const row of rows) if (row.kind === 'meta' && row.day !== undefined && row.origin !== 'suggestion') pendingDay.set(row.nodeId, row.day.to);
  const found = new Map<string, { because: string[]; day: number }>();
  for (const [aId, record] of Object.entries(meta)) {
    if (record === undefined || record.after === undefined || record.dayOffset === undefined) continue;
    if (inShift.has(aId)) continue;
    const aDay = pendingDay.has(aId) ? pendingDay.get(aId) : record.dayOffset;
    if (aDay === null || aDay === undefined) continue;
    for (const bId of record.after) {
      const change = moved.get(bId);
      if (change === undefined || bId === aId) continue;
      const wasBroken = aDay < change.oldEnd;
      if (wasBroken || aDay >= change.newEnd) continue;
      const entry = found.get(aId);
      if (entry === undefined) found.set(aId, { because: [bId], day: change.newEnd });
      else {
        entry.because.push(bId);
        entry.day = Math.max(entry.day, change.newEnd);
      }
    }
  }
  const out: Suggestion[] = [];
  for (const [nodeId, entry] of found) {
    if (!isDayOffset(entry.day)) continue;
    out.push({ nodeId, because: entry.because, day: entry.day, base: meta[nodeId]?.dayOffset as number });
    if (out.length >= SUGGESTIONS_KEPT) break;
  }
  return out;
}

/**
 * The set with its suggestion rows brought in line with what the other rows imply: a derived suggestion that has no row gets one, one
 * that still follows has its target updated, and one that no longer follows is dropped. A suggestion the writer has edited is
 * a row of its own origin by then and is left alone. Turned off, every suggestion row is removed.
 */
export function syncSuggestions(set: ProposalSet, state: ProjectState, enabled: boolean): ProposalSet {
  const derived = enabled ? deriveSuggestions(state, set.rows) : [];
  const wanted = new Map(derived.map((entry) => [entry.nodeId, entry]));
  let nextId = set.nextId;
  let changed = false;
  const kept: Row[] = [];
  for (const row of set.rows) {
    if (row.origin !== 'suggestion' || row.kind !== 'meta') {
      kept.push(row);
      continue;
    }
    const entry = wanted.get(row.nodeId);
    if (entry === undefined) {
      changed = true;
      continue;
    }
    wanted.delete(row.nodeId);
    if (row.day?.to === entry.day && row.day.base === entry.base) {
      kept.push(row);
      continue;
    }
    changed = true;
    kept.push({ ...row, day: { base: entry.base, to: entry.day }, because: entry.because });
  }
  for (const entry of wanted.values()) {
    if (kept.some((row) => row.kind === 'meta' && row.nodeId === entry.nodeId)) continue;
    changed = true;
    kept.push({ kind: 'meta', id: `row-${nextId}`, nodeId: entry.nodeId, origin: 'suggestion', day: { base: entry.base, to: entry.day }, because: entry.because });
    nextId += 1;
  }
  return changed ? { rows: kept, nextId } : set;
}

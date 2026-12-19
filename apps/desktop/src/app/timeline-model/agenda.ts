/**
 * The Agenda: the same timeline items as a table grouped by story part and sorted by one column (timeline.md §6), the manuscript
 * folder choices for scope, and the request the Findings tab sends to show a finding on the timeline. Part of the timeline model
 * (timeline-model.ts).
 */
import { PART_ORDER, type StoryPart, type TimelineItem, type TimelineModel } from '@caotang/timeline';
import { pushTo } from './maps.js';

/* ------------------------------------------------------------------ *
 * The Agenda: the same items as a table (timeline.md §6)
 * ------------------------------------------------------------------ */

export type AgendaColumn = 'title' | 'day' | 'end' | 'duration' | 'reading' | 'mode' | 'pov' | 'findings';

export interface AgendaSort {
  readonly column: AgendaColumn;
  readonly direction: 'ascending' | 'descending';
}

export interface AgendaRow {
  readonly item: TimelineItem;
  readonly day: number | undefined;
  readonly end: number | undefined;
}

export interface AgendaGroup {
  readonly part: StoryPart;
  readonly rows: readonly AgendaRow[];
}

/**
 * One row per scene, grouped under Prologue, Main story and Epilogue in that order whichever way the book is read: the data is
 * logical. Dated scenes come first in each part, undated ones after; a column sort reorders inside a part.
 */
export function agendaOf(model: TimelineModel, sort: AgendaSort | undefined, povName: (id: string) => string): AgendaGroup[] {
  const seen = new Set<string>();
  const groups = new Map<StoryPart, AgendaRow[]>();
  for (const item of model.items) {
    if (seen.has(item.nodeId)) continue;
    seen.add(item.nodeId);
    pushTo(groups, item.part, { item, day: item.start, end: item.durationDays !== undefined && item.start !== undefined ? item.start + item.durationDays : item.start });
  }
  const compare = (a: AgendaRow, b: AgendaRow): number => {
    if (sort === undefined) return 0;
    return AGENDA_COMPARE[sort.column](a, b, sort.direction === 'ascending' ? 1 : -1, povName);
  };
  return PART_ORDER.filter((part) => groups.has(part)).map((part) => {
    const rows = groups.get(part) as AgendaRow[];
    return { part, rows: sort === undefined ? rows : [...rows].sort((a, b) => compare(a, b) || a.item.readingIndex - b.item.readingIndex) };
  });
}

/** A number column's order: the sign applies to two values, and a missing value sorts last either way. */
const byNumber = (x: number | undefined, y: number | undefined, sign: number): number => (x === undefined ? 1 : y === undefined ? -1 : (x - y) * sign);

const AGENDA_COMPARE: Readonly<Record<AgendaColumn, (a: AgendaRow, b: AgendaRow, sign: number, povName: (id: string) => string) => number>> = {
  title: (a, b, sign) => a.item.title.localeCompare(b.item.title) * sign,
  day: (a, b, sign) => byNumber(a.day, b.day, sign),
  end: (a, b, sign) => byNumber(a.end, b.end, sign),
  duration: (a, b, sign) => byNumber(a.item.durationDays, b.item.durationDays, sign),
  reading: (a, b, sign) => (a.item.readingIndex - b.item.readingIndex) * sign,
  mode: (a, b, sign) => a.item.mode.localeCompare(b.item.mode) * sign,
  pov: (a, b, sign, povName) => povName(a.item.pov ?? '').localeCompare(povName(b.item.pov ?? '')) * sign,
  findings: (a, b, sign) => (a.item.findings.length - b.item.findings.length) * sign,
};


/* ------------------------------------------------------------------ *
 * Scope, the shelf and the request from the Findings tab
 * ------------------------------------------------------------------ */

export interface ScopeOption {
  readonly id: string;
  readonly title: string;
  readonly depth: number;
}

/** The folders of the manuscript, depth first in binder order, for the scope choice. Documents and the research tree are not scopes. */
export function scopeOptions(tree: readonly { readonly id: string; readonly parentId: string | null; readonly type: string; readonly title: string; readonly order: number }[]): ScopeOption[] {
  const children = new Map<string, typeof tree[number][]>();
  for (const node of tree) if (node.parentId !== null) pushTo(children, node.parentId, node);
  const out: ScopeOption[] = [];
  const walk = (parentId: string, depth: number): void => {
    const list = [...(children.get(parentId) ?? [])].sort((a, b) => a.order - b.order);
    for (const node of list) {
      if (node.type !== 'folder') continue;
      out.push({ id: node.id, title: node.title, depth });
      walk(node.id, depth + 1);
    }
  };
  walk('manuscript', 0);
  return out;
}

/** The documents a finding cites, as "Show on timeline" asks for them. `serial` makes a second request for the same finding a new one. */
export interface TimelineFocusRequest {
  readonly docIds: readonly string[];
  readonly findingId: string;
  readonly serial: number;
}

/** The shelf lists at most this many scenes before it offers the rest in the Agenda, to keep the page inside the DOM budget. */
export const SHELF_LIMIT = 60;

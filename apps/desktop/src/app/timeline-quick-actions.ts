/**
 * What a finding on the timeline offers as a quick action ([timeline.md §5.3](docs/architecture/timeline.md)). Each is a row for the
 * tray, never a write; the words are the component's, and this says which scene changes and how.
 */

import { isDayOffset } from '@caotang/bus';
import type { ProjectState } from '@caotang/store';
import type { TimelineItem, TimelineModel } from '@caotang/timeline';

import { declaredOf, placeOf, type MetaIntent, type MoveTarget } from './timeline-proposals.js';

export type QuickKind = 'time-skip' | 'epilogue' | 'prologue' | 'simultaneous' | 'flashback' | 'match-days' | 'relation-day';

export interface QuickAction {
  /** Stable for a finding and a kind, so a list keeps its keys. */
  readonly key: string;
  readonly kind: QuickKind;
  readonly findingId: string;
  /** The scene the action changes. */
  readonly nodeId: string;
  /** The scene the finding names beside it. */
  readonly otherId: string;
  /** A `meta` row's fields. */
  readonly intent?: MetaIntent;
  /** A `move` row's place. */
  readonly move?: MoveTarget;
}

const dayOf = (item: TimelineItem): number => item.dayOffset ?? item.start ?? 0;

/** What a finding's check offers, given its two scenes: `a` and `b` as the connector names them, `early` and `late` by day. */
interface QuickContext {
  readonly state: ProjectState;
  readonly a: TimelineItem;
  readonly b: TimelineItem;
  readonly early: TimelineItem;
  readonly late: TimelineItem;
  readonly lastReading: number;
  /** Offers to change `target`, beside `other`, with a meta row's fields or a move row's place. */
  readonly offer: (kind: QuickKind, target: TimelineItem, other: TimelineItem, change: Pick<QuickAction, 'intent' | 'move'>) => void;
}

/** What each check offers, by its id; a Map, so a check id read from a hand-edited coherence file never reaches a prototype key. */
const QUICK_BY_CHECK = new Map<string, (context: QuickContext) => void>([
  ['timeline.gap', ({ early, late, lastReading, offer }) => {
    offer('time-skip', late, early, { intent: { mode: 'time-skip' } });
    if (late.readingIndex === lastReading && late.part === 'main') offer('epilogue', late, early, { intent: { part: 'epilogue' } });
    else if (early.readingIndex === 0 && early.part === 'main') offer('prologue', early, late, { intent: { part: 'prologue' } });
  }],
  ['timeline.overlap', ({ early, late, offer }) => offer('simultaneous', late, early, { intent: { mode: 'simultaneous' } })],
  ['timeline.order-drift', ({ state, a, b, offer }) => {
    const [read, readLater] = a.readingIndex <= b.readingIndex ? [a, b] : [b, a];
    offer('flashback', readLater, read, { intent: { mode: 'flashback' } });
    const place = placeOf(state.manifest.tree, read.nodeId);
    if (place !== undefined && place.predecessorId !== readLater.nodeId) offer('match-days', readLater, read, { move: { parentId: place.parentId, anchorId: place.predecessorId } });
  }],
  ['timeline.relation', ({ state, a, b, offer }) => {
    const follows = declaredOf(state, a.nodeId).after?.includes(b.nodeId) === true;
    const follower = follows ? a : b;
    const followed = follows ? b : a;
    const day = dayOf(followed) + (followed.durationDays ?? 0);
    if (isDayOffset(day)) offer('relation-day', follower, followed, { intent: { day } });
  }],
]);

/** The quick actions of the open findings on one scene. */
export function quickActions(state: ProjectState, model: TimelineModel, item: TimelineItem): QuickAction[] {
  const byNode = new Map<string, TimelineItem>();
  for (const candidate of model.items) if (!byNode.has(candidate.nodeId)) byNode.set(candidate.nodeId, candidate);
  const lastReading = model.items.reduce((most, candidate) => Math.max(most, candidate.readingIndex), 0);
  const out: QuickAction[] = [];
  const seen = new Set<string>();
  const add = (action: QuickAction): void => {
    if (seen.has(action.key)) return;
    seen.add(action.key);
    out.push(action);
  };
  for (const finding of item.findings) {
    const connector = model.connectors.find((candidate) => candidate.kind === 'finding' && candidate.findingId === finding.id);
    if (connector === undefined) continue;
    const a = byNode.get(connector.fromNode);
    const b = byNode.get(connector.toNode);
    if (a === undefined || b === undefined || a.nodeId === b.nodeId) continue;
    const [early, late] = dayOf(a) < dayOf(b) || (dayOf(a) === dayOf(b) && a.readingIndex <= b.readingIndex) ? [a, b] : [b, a];
    QUICK_BY_CHECK.get(finding.checkId)?.({
      state,
      a,
      b,
      early,
      late,
      lastReading,
      offer: (kind, target, other, change) =>
        add({ key: `${finding.id}:${kind}:${target.nodeId}`, kind, findingId: finding.id, nodeId: target.nodeId, otherId: other.nodeId, ...change }),
    });
  }
  return out;
}

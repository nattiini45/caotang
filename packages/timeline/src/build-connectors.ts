/** Connectors and appearance spans (timeline.md §3.3, §3.9): `after` links, threads, braid slots, finding pairs and presence lines. */

import type { PairFinding } from './build-findings.js';
import type { Scene } from './build-scene.js';
import { MODE_RENDER } from './mode-render.js';
import { PART_RANK, type AppearanceSpan, type Connector, type Lane, type LaneKey, type TimelineAxis, type TimelineItem } from './model.js';
import { pushTo, uniq } from './util.js';

export interface ConnectorInput {
  axis: TimelineAxis;
  groupBy: LaneKey;
  scenes: readonly Scene[];
  byId: ReadonlyMap<string, Scene>;
  /** Items in canonical order. */
  items: readonly TimelineItem[];
  lanes: readonly Lane[];
  afterEdges: ReadonlyMap<string, readonly string[]>;
  cyclic: ReadonlyMap<string, number>;
  pairs: readonly PairFinding[];
}

export function connectorsOf(input: ConnectorInput): Connector[] {
  const { axis, scenes, byId, items, afterEdges, cyclic } = input;
  const keysOf = new Map<string, TimelineItem[]>();
  for (const item of items) pushTo(keysOf, item.nodeId, item);
  /** The node's item in the same lane as `near`, else its first. */
  const itemFor = (nodeId: string, near: TimelineItem): TimelineItem | undefined => {
    const list = keysOf.get(nodeId);
    return list?.find((item) => item.lane === near.lane) ?? list?.[0];
  };
  const primary = (nodeId: string): TimelineItem | undefined => keysOf.get(nodeId)?.[0];

  const connectors: Connector[] = [];
  for (const [laterId, targets] of afterEdges) {
    const later = byId.get(laterId) as Scene;
    for (const earlierId of targets) {
      const earlier = byId.get(earlierId) as Scene;
      const to = primary(laterId);
      const from = to === undefined ? undefined : itemFor(earlierId, to);
      if (to === undefined || from === undefined) continue;
      const violation = later.day !== undefined && earlier.day !== undefined && later.day < earlier.day + (earlier.duration ?? 0);
      const cycle = cyclic.has(laterId) && cyclic.get(laterId) === cyclic.get(earlierId);
      connectors.push({
        id: `after:${earlierId}>${laterId}`,
        kind: 'after',
        from: from.key,
        to: to.key,
        fromNode: earlierId,
        toNode: laterId,
        ...(violation ? { violation: true } : {}),
        ...(cycle ? { cycle: true } : {}),
      });
    }
  }
  for (const scene of scenes) {
    for (const thread of scene.meta.threads ?? []) {
      const payoff = byId.get(thread.payoff);
      const from = primary(scene.id);
      const to = payoff === undefined || from === undefined ? undefined : itemFor(payoff.id, from);
      if (from === undefined || to === undefined || payoff === undefined) continue;
      connectors.push({ id: `thread:${thread.id}:${scene.id}>${payoff.id}`, kind: 'thread', from: from.key, to: to.key, fromNode: scene.id, toNode: payoff.id, threadId: thread.id });
    }
  }
  if (axis === 'braid') {
    const first = scenes[0];
    for (const item of items) {
      if (item.start === undefined) continue;
      const render = MODE_RENDER[item.mode];
      connectors.push({
        id: `braid:${item.key}`,
        kind: 'braid',
        variant: 'slot',
        from: `slot:${item.nodeId}`,
        to: item.key,
        fromNode: item.nodeId,
        toNode: item.nodeId,
        ...(render.emphasiseConnector ? { emphasised: true } : {}),
      });
      if (render.linksToFirst && first !== undefined && first.id !== item.nodeId) {
        const target = itemFor(first.id, item);
        if (target !== undefined) {
          connectors.push({ id: `braid-return:${item.key}`, kind: 'braid', variant: 'return', from: item.key, to: target.key, fromNode: item.nodeId, toNode: first.id, emphasised: true });
        }
      }
    }
  }
  for (const pair of input.pairs) {
    const from = primary(pair.a);
    const to = from === undefined ? undefined : itemFor(pair.b, from);
    if (from === undefined || to === undefined) continue;
    connectors.push({ id: `finding:${pair.id}`, kind: 'finding', from: from.key, to: to.key, fromNode: pair.a, toNode: pair.b, checkId: pair.checkId, severity: pair.severity, findingId: pair.id });
  }
  if (input.groupBy === 'character') connectors.push(...presenceOf(axis, items, input.lanes));
  return connectors;
}

/** One polyline per character lane through its declared, dated items: story order, or reading order on the narrative axis. */
function presenceOf(axis: TimelineAxis, items: readonly TimelineItem[], lanes: readonly Lane[]): Connector[] {
  const byLane = new Map<string, TimelineItem[]>();
  for (const item of items) if (item.start !== undefined && item.inferred !== true) pushTo(byLane, item.lane, item);
  const connectors: Connector[] = [];
  for (const lane of lanes) {
    const list = byLane.get(lane.id);
    if (list === undefined || list.length < 2 || lane.value === undefined) continue;
    const path = axis === 'narrative' ? [...list].sort((a, b) => a.readingIndex - b.readingIndex) : list;
    const head = path[0] as TimelineItem;
    const tail = path[path.length - 1] as TimelineItem;
    connectors.push({
      id: `presence:${lane.id}`,
      kind: 'presence',
      from: head.key,
      to: tail.key,
      fromNode: head.nodeId,
      toNode: tail.nodeId,
      path: path.map((item) => item.key),
      characterId: lane.value,
    });
  }
  return connectors;
}

/** Derived appearance spans, from declared presence only, in story order. */
export function appearancesOf(scheduled: readonly Scene[], nameOf: (id: string) => string): AppearanceSpan[] {
  const storyOrder = [...scheduled].sort(
    (a, b) => PART_RANK[a.part] - PART_RANK[b.part] || (a.day as number) - (b.day as number) || a.readingIndex - b.readingIndex,
  );
  const spans = new Map<string, AppearanceSpan>();
  for (const scene of storyOrder) {
    for (const id of uniq(scene.meta.expectedPresent)) {
      const here = { part: scene.part, day: scene.day as number, nodeId: scene.id };
      const span = spans.get(id);
      if (span === undefined) spans.set(id, { characterId: id, name: nameOf(id), scenes: 1, first: here, last: here });
      else {
        span.scenes += 1;
        span.last = here;
      }
    }
  }
  return [...spans.values()];
}

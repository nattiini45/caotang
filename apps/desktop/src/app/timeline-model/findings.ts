/**
 * Findings drawn on the timeline (timeline.md §5.2): the severity glyphs, a scene's badge, the fact group a finding opens in the
 * Findings panel, and the connectors and gap bands of open pair findings. Part of the timeline model (timeline-model.ts).
 */
import type { FindingSeverity } from '@caotang/coherence';
import type { Box, FindingRef, TimelineItem, TimelineModel } from '@caotang/timeline';

/* ------------------------------------------------------------------ *
 * Findings on the timeline (timeline.md §5.2)
 * ------------------------------------------------------------------ */

const SEVERITY_RANK: Readonly<Record<FindingSeverity, number>> = { error: 0, warning: 1, info: 2 };

/** The glyph a severity wears beside its count, so no severity is told by colour alone. */
export const SEVERITY_GLYPH: Readonly<Record<FindingSeverity, string>> = { error: '\u2715', warning: '\u25b2', info: '\u25cf' };

export interface Badge {
  readonly count: number;
  readonly severity: FindingSeverity;
  readonly groups: readonly string[];
}

/** The count and the worst severity of the open findings on one scene, with the fact groups they belong to. */
export function badgeOf(findings: readonly FindingRef[]): Badge | undefined {
  if (findings.length === 0) return undefined;
  let severity: FindingSeverity = 'info';
  const groups: string[] = [];
  for (const finding of findings) {
    if (SEVERITY_RANK[finding.severity] < SEVERITY_RANK[severity]) severity = finding.severity;
    if (!groups.includes(finding.groupKey)) groups.push(finding.groupKey);
  }
  return { count: findings.length, severity, groups };
}

/** The fact group a pair finding opens in the Findings panel, found from the finding id. */
export function groupOfFinding(model: TimelineModel, findingId: string): string | undefined {
  for (const item of model.items) {
    for (const finding of item.findings) if (finding.id === findingId) return finding.groupKey;
  }
  return undefined;
}

export const PAIR_GLYPH: Readonly<Record<string, string>> = {
  'timeline.order-drift': '\u21c5',
  'timeline.overlap': '\u29c9',
  'timeline.relation': '\u21e5',
  'timeline.gap': '\u2194',
};

export interface PairOverlay {
  readonly id: string;
  readonly findingId: string;
  readonly checkId: string;
  readonly severity: FindingSeverity;
  readonly kind: 'connector' | 'gap-band';
  readonly fromKey: string;
  readonly toKey: string;
  readonly fromNode: string;
  readonly toNode: string;
  /** A connector's end points, or a gap band's rectangle. */
  readonly from: Box;
  readonly to: Box;
  readonly band?: Box;
}

/**
 * The open pair findings drawn on the timeline: a connector between the two scenes, and for a gap a band across the empty days
 * between them. A gap between scenes of different parts has no band and no connector: the check skips pairs across a fold, and a
 * stale one would otherwise draw a line over the fold (timeline.md §2.4, §5.2).
 */
export function pairOverlays(model: TimelineModel, boxes: ReadonlyMap<string, Box>): PairOverlay[] {
  const byKey = new Map<string, TimelineItem>();
  for (const item of model.items) byKey.set(item.key, item);
  const out: PairOverlay[] = [];
  for (const connector of model.connectors) {
    if (connector.kind !== 'finding' || connector.findingId === undefined || connector.checkId === undefined || connector.severity === undefined) continue;
    const a = byKey.get(connector.from);
    const b = byKey.get(connector.to);
    const from = boxes.get(connector.from);
    const to = boxes.get(connector.to);
    if (a === undefined || b === undefined || from === undefined || to === undefined) continue;
    const base = {
      id: connector.id,
      findingId: connector.findingId,
      checkId: connector.checkId,
      severity: connector.severity,
      fromKey: connector.from,
      toKey: connector.to,
      fromNode: connector.fromNode,
      toNode: connector.toNode,
      from,
      to,
    };
    if (connector.checkId === 'timeline.gap') {
      if (a.part !== b.part || model.axis.kind === 'narrative') continue;
      const left = from.x <= to.x ? from : to;
      const right = left === from ? to : from;
      const width = right.x - (left.x + left.w);
      if (width <= 0) continue;
      out.push({ ...base, kind: 'gap-band', band: { x: left.x + left.w, y: Math.min(from.y, to.y), w: width, h: Math.max(from.h, to.h) } });
    } else {
      out.push({ ...base, kind: 'connector' });
    }
  }
  return out;
}

/**
 * Where "Show on timeline" goes: the first of the finding's documents that the timeline holds, as an item key, with a placed
 * one before an undated one. `undefined` when none is on the timeline (an archived scene, a research note, a scope that
 * leaves it out), which the caller says in words and answers by widening the scope.
 */
export function targetForDocs(model: TimelineModel, docIds: readonly string[]): TimelineItem | undefined {
  for (const id of docIds) {
    const placed = model.items.find((item) => item.nodeId === id && (item.start !== undefined || model.axis.kind === 'narrative'));
    if (placed !== undefined) return placed;
  }
  for (const id of docIds) {
    const any = model.items.find((item) => item.nodeId === id);
    if (any !== undefined) return any;
  }
  return undefined;
}

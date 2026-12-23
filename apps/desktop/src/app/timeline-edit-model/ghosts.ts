/**
 * Where a proposal's ghost is drawn on the timeline (timeline.md §4.2): the bar position a scene change would take, the marker
 * of a narrative move and the bar a shift moves an item to, in canvas coordinates. Part of the timeline edit model
 * (timeline-edit-model.ts); the axis mapping is in axis.ts and the lane tables in drops.ts.
 */
import type { TimelineItem, TimelineModel } from '@caotang/timeline';
import type { Rect } from '../timeline-model.js';
import { mirroredX, xOfDay, type DayFrame } from './axis.js';
import { LANE_OF_MODE } from './drops.js';
import type { MetaRow, MoveRow, ProposalPart, ShiftRow } from '../timeline-proposals.js';

/* ------------------------------------------------------------------ *
 * Ghosts
 * ------------------------------------------------------------------ */

export interface GhostContext {
  readonly model: TimelineModel;
  readonly frames: readonly DayFrame[];
  readonly width: number;
  readonly direction: 'ltr' | 'rtl';
  readonly ox: number;
  /** The canvas box of each drawn item. */
  readonly boxOf: (key: string) => Rect | undefined;
  /** The canvas box of the lane's top, to place a ghost in a lane the row moved it to. */
  readonly laneTop: (laneId: string) => number | undefined;
  readonly rowPx: number;
}

/** The lane a scene's POV or mode change puts it in, under the grouping drawn. */
function targetLane(ctx: GhostContext, row: MetaRow): string | undefined {
  const key = ctx.model.options.groupBy;
  if (key === 'pov' && row.pov !== undefined) {
    const noneLane = ctx.model.lanes.find((lane) => lane.key === 'pov' && lane.value === undefined);
    return ctx.model.lanes.find((lane) => lane.key === 'pov' && (lane.value ?? null) === row.pov?.to)?.id ?? (row.pov.to === null ? noneLane?.id : undefined);
  }
  if (key === 'mode' && row.mode !== undefined) {
    const group = LANE_OF_MODE[row.mode.to ?? 'linear'];
    return ctx.model.lanes.find((lane) => lane.key === 'mode' && lane.value === group)?.id;
  }
  return undefined;
}

/** Where a row would put a scene's bar, in canvas coordinates; `undefined` when it has no place on the story axis (it goes to the shelf, or has no day). */
export function ghostOfScene(ctx: GhostContext, item: TimelineItem, change: { day?: number | null; duration?: number | null; part?: ProposalPart | null }, row?: MetaRow): Rect | undefined {
  const origin = ctx.boxOf(item.key);
  if (origin === undefined && item.start === undefined && change.day === undefined) return undefined;
  const day = change.day !== undefined ? change.day : (item.dayOffset ?? null);
  if (day === null) return undefined;
  const duration = change.duration !== undefined ? (change.duration ?? 0) : (item.durationDays ?? 0);
  const part = change.part !== undefined && change.part !== null ? change.part : item.part;
  const ppd = ctx.model.axis.pxPerDay;
  const left = xOfDay(ctx.frames, part, day, ppd);
  if (left === undefined) return undefined;
  const w = Math.max(duration, 1) * ppd;
  const laneId = row === undefined ? undefined : targetLane(ctx, row);
  const top = laneId === undefined ? undefined : ctx.laneTop(laneId);
  const y = top !== undefined ? top + item.row * ctx.rowPx : (origin?.y ?? 0);
  return { x: ctx.ox + mirroredX(left, w, ctx.width, ctx.direction), y, w, h: origin?.h ?? ctx.rowPx };
}

/** The marker of a narrative move: a thin box just after the scene the row places it behind. */
export function ghostOfMove(ctx: GhostContext, row: MoveRow, items: readonly TimelineItem[]): Rect | undefined {
  const anchor = row.to.anchorId === null ? undefined : items.find((item) => item.nodeId === row.to.anchorId);
  const first = items.find((item) => ctx.boxOf(item.key) !== undefined);
  const box = anchor === undefined ? undefined : ctx.boxOf(anchor.key);
  if (box !== undefined) return { x: ctx.direction === 'ltr' ? box.x + box.w - 2 : box.x - 2, y: box.y, w: 4, h: box.h };
  const start = first === undefined ? undefined : ctx.boxOf(first.key);
  if (start === undefined || row.to.anchorId !== null) return undefined;
  return { x: ctx.direction === 'ltr' ? start.x - 2 : start.x + start.w - 2, y: start.y, w: 4, h: start.h };
}

export function ghostOfShift(ctx: GhostContext, row: ShiftRow, item: TimelineItem): Rect | undefined {
  const base = row.baseDays[item.nodeId];
  if (base === undefined) return undefined;
  return ghostOfScene(ctx, item, { day: base + row.delta });
}

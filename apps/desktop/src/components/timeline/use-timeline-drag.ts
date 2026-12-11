/**
 * Pointer gestures on the timeline ([timeline.md §4.2, §7](docs/architecture/timeline.md)): a drag is a proposal, and its ghost is one
 * element moved once a frame. A press is `pressed` until it travels {@link DRAG_THRESHOLD_PX}, then `dragging`; the release drops it,
 * proposing what the drop resolves to, and the timeline is idle again. Escape and a cancelled pointer drop nothing.
 */
/* lingui-set comment="The story timeline view. Interpolated values: title, label, name, part, count, number, scheduled, total, shown are writer text, part words or counts." */

import { useEffect, useLayoutEffect, useMemo, useRef, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { t } from '@lingui/core/macro';
import type { TimelineGeometry, TimelineItem } from '@caotang/timeline';

import { ROW_PX, type Placed, type Rect } from '../../app/timeline-model.js';
import { DRAG_THRESHOLD_PX, ghostOfMove, ghostOfScene, laneIntent, narrativeDrop, planNarrativeMove, storyDrop, unmirroredLeft, type DropArea, type GhostContext } from '../../app/timeline-edit-model.js';
import { declaredOf, type MetaIntent, type MoveRow, type Row } from '../../app/timeline-proposals.js';
import { pinCenter, pinDragDay, pinRect, type PicturePin } from '../../app/timeline-pictures.js';
import type { ProjectSession } from '../../app/session.js';
import type { PinEntry } from './timeline-geometry.js';
import type { NarrativeTarget, TimelineEdits } from './timeline-edits.js';

type DragKind = 'chip' | 'edge' | 'shelf' | 'pan' | 'pin';

interface Point {
  readonly x: number;
  readonly y: number;
}

/** The press being held. With none, the timeline is idle. */
interface Drag {
  readonly kind: DragKind;
  readonly pointerId: number;
  readonly start: Point;
  readonly startScroll: Point;
  readonly item: TimelineItem | undefined;
  /** The picture pin a `pin` drag holds. */
  readonly pin: PicturePin | undefined;
  phase: 'pressed' | 'dragging';
  /** The animation frame that will draw the ghost or pan, once one is asked for. */
  frame: number | null;
  last: Point;
}

/** What a drop at a point would propose, and where its ghost stands. */
type Drop =
  | { readonly kind: 'pin'; readonly pin: PicturePin; readonly day: number; readonly rect: Rect }
  | { readonly kind: 'move'; readonly item: TimelineItem; readonly target: NarrativeTarget; readonly rect: Rect | undefined }
  | { readonly kind: 'meta'; readonly item: TimelineItem; readonly intent: MetaIntent; readonly rect: Rect | undefined };

export interface DragContext {
  readonly session: ProjectSession;
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  /** The one element that shows where a drag would drop. */
  readonly ghostRef: RefObject<HTMLDivElement | null>;
  /** The model and where its boxes stand: frames, width, direction and origin. */
  readonly ghost: GhostContext;
  readonly geometry: TimelineGeometry;
  readonly lanes: readonly { readonly id: string; readonly box: Rect }[];
  readonly rows: readonly Row[];
  readonly placed: readonly Placed[];
  readonly visible: ReadonlySet<string>;
  readonly itemByKey: ReadonlyMap<string, TimelineItem>;
  readonly selected: ReadonlySet<string>;
  readonly pinEntries: ReadonlyMap<string, PinEntry>;
  /** A press picks a scene up only on the canvas, at scene zoom. */
  readonly agenda: boolean;
  readonly sceneLevel: boolean;
  readonly edits: TimelineEdits;
  readonly announce: (text: string) => void;
}

export interface TimelineDrag {
  /** A bar is picked up by a primary press on it, or by its end edge for a length. */
  readonly onChipPointerDown: (event: ReactPointerEvent<HTMLElement>, item: TimelineItem) => void;
  readonly onPinPointerDown: (event: ReactPointerEvent<HTMLElement>, pin: PicturePin) => void;
  readonly onShelfPointerDown: (event: ReactPointerEvent<HTMLElement>, item: TimelineItem) => void;
  /** A press on the background, or with the middle button anywhere, pans. */
  readonly onScrollPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  /** A click that ends a drag is not a click. */
  readonly clickAllowed: () => boolean;
}

function canvasPoint(el: HTMLElement, client: Point): Point {
  const box = el.getBoundingClientRect();
  return { x: client.x - box.left + el.scrollLeft, y: client.y - box.top + el.scrollTop };
}

/** What a drag would propose at a client point, and where its ghost would stand. */
function resolveDrop(ctx: DragContext, el: HTMLElement, drag: Drag, client: Point): Drop | undefined {
  const { ghost, edits } = ctx;
  const { model, frames, width, direction, ox } = ghost;
  const narrative = model.axis.kind === 'narrative';
  const ppd = model.axis.pxPerDay;
  const point = canvasPoint(el, client);
  if (drag.kind === 'pin') {
    const held = drag.pin === undefined ? undefined : ctx.pinEntries.get(drag.pin.linkId);
    if (drag.pin === undefined || held === undefined || narrative) return undefined;
    const day = pinDragDay(frames, ppd, drag.pin, unmirroredLeft({ x: point.x - ox, w: 0 }, width, direction));
    const center = day === undefined ? undefined : pinCenter(frames, { day, part: drag.pin.part }, ppd);
    if (day === undefined || center === undefined) return undefined;
    return { kind: 'pin', pin: drag.pin, day, rect: pinRect(center, held.row, width, direction, ox) };
  }
  const item = drag.item;
  if (item === undefined) return undefined;
  if (narrative) {
    if (drag.kind === 'edge') return undefined;
    const chips = ctx.placed.flatMap((entry) => {
      const other = entry.key === item.key || !ctx.visible.has(entry.key) ? undefined : ctx.itemByKey.get(entry.key);
      return other === undefined ? [] : [{ nodeId: other.nodeId, box: entry.box }];
    });
    const near = narrativeDrop(chips, point, direction);
    if (near === undefined) return undefined;
    const target = planNarrativeMove(ctx.session.state, ctx.rows, item.nodeId, { drop: near });
    const row: MoveRow | undefined = typeof target === 'string' ? undefined : { kind: 'move', id: 'drag', nodeId: item.nodeId, origin: 'gesture', base: { parentId: '', predecessorId: null }, to: target };
    return { kind: 'move', item, target, rect: row === undefined ? undefined : ghostOfMove(ghost, row, model.items) };
  }
  const geoPoint = { x: point.x - ox, y: point.y };
  const origin = ghost.boxOf(item.key);
  if (drag.kind === 'edge') {
    if (origin === undefined) return undefined;
    const left = unmirroredLeft({ x: origin.x - ox, w: origin.w }, width, direction);
    const length = Math.max(0, Math.round((unmirroredLeft({ x: geoPoint.x, w: 0 }, width, direction) - left) / ppd));
    const same = length === (edits.durationNow(item.nodeId) ?? 0);
    const intent: MetaIntent = same ? {} : { duration: length === 0 && declaredOf(ctx.session.state, item.nodeId).duration === null ? null : length };
    return { kind: 'meta', item, intent, rect: ghostOfScene(ghost, item, { duration: length }) };
  }
  const zones: DropArea[] = ctx.geometry.zones.map((zone) => ({ part: zone.part, box: zone.box }));
  const folds: DropArea[] = ctx.geometry.folds.map((fold) => ({ part: model.axis.folds[fold.index]?.part ?? 'main', box: fold.box }));
  const dx = client.x - drag.start.x + (el.scrollLeft - drag.startScroll.x);
  const drop = storyDrop({ frames, ppd, width, direction, zones, folds, lanes: ctx.lanes, origin: origin === undefined ? undefined : { x: origin.x - ox, w: origin.w }, dx, pointer: geoPoint, part: item.part });
  const day = drop.day !== undefined && drop.region !== 'fold' ? drop.day : undefined;
  const intent: { -readonly [K in keyof MetaIntent]: MetaIntent[K] } = {};
  if (day !== undefined && day !== edits.dayNow(item.nodeId)) intent.day = day;
  if (drop.part !== item.part) intent.part = drop.part;
  let laneTopY: number | undefined;
  if (drop.laneId !== undefined && drop.laneId !== item.lane) {
    Object.assign(intent, laneIntent(model, drop.laneId, item));
    laneTopY = ghost.laneTop(drop.laneId);
  }
  const rect = ghostOfScene(ghost, item, { ...(day !== undefined ? { day } : {}), part: drop.part });
  return { kind: 'meta', item, intent, rect: rect === undefined || laneTopY === undefined ? rect : { ...rect, y: laneTopY + item.row * ROW_PX } };
}

type Commit = { readonly [K in Drop['kind']]: (drop: Extract<Drop, { kind: K }>, drag: Drag, ctx: DragContext) => void };

/** What each kind of drop proposes. */
const COMMIT: Commit = {
  pin: ({ pin, day }, _drag, { edits }) => {
    if (day !== edits.pinDayNow(pin)) edits.proposePinDay(pin, day);
  },
  move: ({ item, target }, _drag, { edits }) => edits.proposeMove(item, target),
  meta: ({ item, intent }, drag, { edits, selected }) => {
    if (Object.keys(intent).length === 0) return;
    if (drag.kind === 'chip' && selected.has(item.nodeId) && selected.size > 1 && intent.day !== undefined && intent.day !== null) {
      const base = edits.dayNow(item.nodeId);
      if (base !== null) edits.nudgeDays(item, intent.day - base);
      edits.said();
      return;
    }
    edits.proposeIntent(item.nodeId, intent);
  },
};

function panTo(el: HTMLElement, drag: Drag, to: Point): void {
  el.scrollLeft = drag.startScroll.x - (to.x - drag.start.x);
  el.scrollTop = drag.startScroll.y - (to.y - drag.start.y);
}

export function useTimelineDrag(context: DragContext): TimelineDrag {
  const ctx = useRef(context);
  useLayoutEffect(() => {
    ctx.current = context;
  });
  const dragRef = useRef<Drag | null>(null);
  const suppressClick = useRef(false);

  // Built once, so the listeners added to `window` are the ones removed; each reads the view as it last rendered.
  const gestures = useMemo(() => {
    const listen = (): void => {
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
      window.addEventListener('keydown', onKey, true);
    };
    const unlisten = (): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
    };
    const end = (apply: boolean, client?: Point): void => {
      const drag = dragRef.current;
      if (drag === null) return;
      dragRef.current = null;
      const el = ctx.current.scrollRef.current;
      if (drag.frame !== null) {
        window.cancelAnimationFrame(drag.frame);
        // A pan's last moves wait for that frame: the release lands them now, so a quick drag pans the whole way it was dragged.
        if (drag.kind === 'pan' && apply && el !== null) panTo(el, drag, client ?? drag.last);
      }
      unlisten();
      const ghost = ctx.current.ghostRef.current;
      if (ghost !== null) ghost.hidden = true;
      el?.classList.remove('is-panning');
      if (drag.phase === 'pressed') return;
      suppressClick.current = true;
      window.setTimeout(() => {
        suppressClick.current = false;
      }, 0);
      if (!apply || drag.kind === 'pan' || client === undefined || el === null) return;
      const drop = resolveDrop(ctx.current, el, drag, client);
      if (drop !== undefined) (COMMIT[drop.kind] as (drop: Drop, drag: Drag, ctx: DragContext) => void)(drop, drag, ctx.current);
    };
    const draw = (): void => {
      const drag = dragRef.current;
      const el = ctx.current.scrollRef.current;
      if (drag === null) return;
      drag.frame = null;
      if (drag.kind === 'pan') {
        if (el !== null) panTo(el, drag, drag.last);
        return;
      }
      const ghost = ctx.current.ghostRef.current;
      const rect = el === null ? undefined : resolveDrop(ctx.current, el, drag, drag.last)?.rect;
      if (ghost === null) return;
      ghost.hidden = rect === undefined;
      if (rect === undefined) return;
      ghost.style.width = `${rect.w}px`;
      ghost.style.height = `${rect.h}px`;
      ghost.style.transform = `translate(${rect.x}px,${rect.y}px)`;
    };
    function onMove(event: PointerEvent): void {
      const drag = dragRef.current;
      if (drag === null || event.pointerId !== drag.pointerId) return;
      drag.last = { x: event.clientX, y: event.clientY };
      if (drag.phase === 'pressed') {
        if (Math.hypot(event.clientX - drag.start.x, event.clientY - drag.start.y) < DRAG_THRESHOLD_PX) return;
        drag.phase = 'dragging';
        if (drag.kind === 'pan') ctx.current.scrollRef.current?.classList.add('is-panning');
      }
      if (drag.frame === null) drag.frame = window.requestAnimationFrame(draw);
    }
    function onUp(event: PointerEvent): void {
      const drag = dragRef.current;
      if (drag !== null && event.pointerId === drag.pointerId) end(true, { x: event.clientX, y: event.clientY });
    }
    function onCancel(): void {
      end(false);
    }
    function onKey(event: KeyboardEvent): void {
      const drag = dragRef.current;
      if (event.key !== 'Escape' || drag === null) return;
      event.preventDefault();
      event.stopPropagation();
      end(false);
      if (drag.phase === 'dragging') ctx.current.announce(t`Drag cancelled. Nothing was proposed.`);
    }
    const begin = (kind: DragKind, event: ReactPointerEvent<HTMLElement>, item: TimelineItem | undefined, pin?: PicturePin): void => {
      const el = ctx.current.scrollRef.current;
      if (dragRef.current !== null || el === null) return;
      const start = { x: event.clientX, y: event.clientY };
      dragRef.current = { kind, pointerId: event.pointerId, start, startScroll: { x: el.scrollLeft, y: el.scrollTop }, item, pin, phase: 'pressed', frame: null, last: start };
      listen();
    };
    const pressable = (event: ReactPointerEvent<HTMLElement>): boolean => event.button === 0 && event.isPrimary && !ctx.current.agenda;
    const narrative = (): boolean => ctx.current.ghost.model.axis.kind === 'narrative';
    return {
      end,
      onChipPointerDown: (event: ReactPointerEvent<HTMLElement>, item: TimelineItem): void => {
        const { sceneLevel, ghost, scrollRef } = ctx.current;
        if (!pressable(event) || !sceneLevel || (event.target as HTMLElement).closest('.tl-badge') !== null) return;
        const box = ghost.boxOf(item.key);
        const el = scrollRef.current;
        let kind: DragKind = 'chip';
        if (!narrative() && box !== undefined && item.dayOffset !== undefined && box.w > 14 && el !== null) {
          const pointer = unmirroredLeft({ x: canvasPoint(el, { x: event.clientX, y: event.clientY }).x - ghost.ox, w: 0 }, ghost.width, ghost.direction);
          const edge = unmirroredLeft({ x: box.x - ghost.ox, w: box.w }, ghost.width, ghost.direction) + box.w;
          if (Math.abs(pointer - edge) <= 6) kind = 'edge';
        }
        begin(kind, event, item);
      },
      onPinPointerDown: (event: ReactPointerEvent<HTMLElement>, pin: PicturePin): void => {
        if (pressable(event) && !narrative() && ctx.current.sceneLevel) begin('pin', event, undefined, pin);
      },
      onShelfPointerDown: (event: ReactPointerEvent<HTMLElement>, item: TimelineItem): void => {
        if (pressable(event) && !narrative()) begin('shelf', event, item);
      },
      onScrollPointerDown: (event: ReactPointerEvent<HTMLElement>): void => {
        if (dragRef.current !== null || !event.isPrimary) return;
        const middle = event.button === 1;
        if (!middle && (event.button !== 0 || (event.target as HTMLElement).closest('[role="gridcell"], button, .tl-fold, input, select') !== null)) return;
        if (middle) event.preventDefault();
        begin('pan', event, undefined);
      },
      clickAllowed: (): boolean => !suppressClick.current,
    };
  }, []);
  useEffect(() => () => gestures.end(false), [gestures]);

  return {
    onChipPointerDown: gestures.onChipPointerDown,
    onPinPointerDown: gestures.onPinPointerDown,
    onShelfPointerDown: gestures.onShelfPointerDown,
    onScrollPointerDown: gestures.onScrollPointerDown,
    clickAllowed: gestures.clickAllowed,
  };
}

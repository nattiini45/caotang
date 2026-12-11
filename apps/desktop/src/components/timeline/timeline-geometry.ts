/**
 * The pure parts of the timeline's drawing ([timeline.md §4.4, §7](docs/architecture/timeline.md)): the ticks, connectors, gap bands,
 * braid slots, folder bands, picture pins and proposal ghosts that fall inside the window the writer is looking at. Every box here is in
 * canvas coordinates: `ox` and `oy` are where the projected geometry starts on the canvas.
 */

import type { Box, Connector, ConnectorKind, TimelineGeometry, TimelineItem, TimelineModel } from '@caotang/timeline';

import {
  HEADER_PX,
  MAX_BANDS,
  MAX_CONNECTORS,
  MAX_TICKS,
  PAIR_GLYPH,
  SEVERITY_GLYPH,
  classes,
  curveBetween,
  intersects,
  pairOverlays,
  pathOf,
  visibleKeys,
  type Placed,
  type Rect,
  type TimelineOverlays,
} from '../../app/timeline-model.js';
import { ghostOfMove, ghostOfScene, ghostOfShift, type GhostContext } from '../../app/timeline-edit-model.js';
import { packPins, pinCenter, pinRect, type PicturePin } from '../../app/timeline-pictures.js';
import type { Row } from '../../app/timeline-proposals.js';

/** The height of one folder band above the narrative axis. */
export const BAND_PX = 18;

export function sameRect(a: Rect, b: Rect): boolean {
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}

export function shifted(box: Box, ox: number, oy: number): Rect {
  return { x: box.x + ox, y: box.y + oy, w: box.w, h: box.h };
}

/** What is drawn, where the projected geometry sits on the canvas, and the window of the canvas that is drawn. */
export interface DrawFrame {
  readonly model: TimelineModel;
  readonly geometry: TimelineGeometry;
  readonly boxByKey: ReadonlyMap<string, Rect>;
  readonly win: Rect;
  readonly ox: number;
  readonly oy: number;
  readonly overlays: TimelineOverlays;
}

export interface DrawnTick {
  readonly x: number;
  readonly level: number;
  readonly label: string;
}

/** The story axis's ticks in the window, the highest level first, so the budget keeps the ones that name months over days. */
export function ticksIn({ model, geometry, win, ox }: DrawFrame): DrawnTick[] {
  const out: DrawnTick[] = [];
  for (const tick of geometry.ticks) {
    const x = tick.x + ox;
    const source = model.axis.ticks[tick.index];
    if (x >= win.x && x <= win.x + win.w && source !== undefined) out.push({ x, level: source.level, label: source.label });
  }
  out.sort((a, b) => b.level - a.level || a.x - b.x);
  return out.slice(0, MAX_TICKS);
}

export interface DrawnConnector {
  readonly id: string;
  readonly d: string;
  readonly cls: string;
  readonly glyph?: { readonly x: number; readonly y: number; readonly text: string };
  readonly findingId?: string;
}

/** Whether the box that holds both ends meets the window. */
function spanOnScreen(a: Rect, b: Rect, win: Rect): boolean {
  return intersects({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x) + a.w + b.w, h: Math.abs(a.y - b.y) + a.h + b.h }, win);
}

/** Both ends of a connector between drawn scenes, when its overlay is on and the span is on screen. */
function endsOf(connector: Connector, frame: DrawFrame, on: boolean): { readonly from: Rect; readonly to: Rect } | null {
  const from = frame.boxByKey.get(connector.from);
  const to = frame.boxByKey.get(connector.to);
  return on && from !== undefined && to !== undefined && spanOnScreen(from, to, frame.win) ? { from, to } : null;
}

const centerOf = (box: Rect): { x: number; y: number } => ({ x: box.x + box.w / 2, y: box.y + box.h / 2 });

/** How each kind of connector is drawn, or `null` when it is not drawn now. */
const CONNECTOR_PATH: Readonly<Record<ConnectorKind, (connector: Connector, frame: DrawFrame) => DrawnConnector | null>> = {
  after: (connector, frame) => {
    const ends = endsOf(connector, frame, frame.overlays.after);
    if (ends === null) return null;
    const curve = curveBetween(ends.from, ends.to);
    const bad = connector.violation === true || connector.cycle === true;
    return { id: connector.id, d: curve.d, cls: classes('tl-conn', 'is-after', bad && 'is-error'), ...(bad ? { glyph: { ...curve.mid, text: SEVERITY_GLYPH.error } } : {}) };
  },
  thread: (connector, frame) => {
    const ends = endsOf(connector, frame, frame.overlays.thread);
    return ends === null ? null : { id: connector.id, d: curveBetween(ends.from, ends.to).d, cls: classes('tl-conn', 'is-thread') };
  },
  presence: (connector, { boxByKey, win, overlays }) => {
    if (!overlays.presence || connector.path === undefined) return null;
    const points = connector.path.map((key) => boxByKey.get(key)).filter((box): box is Rect => box !== undefined && intersects(box, win));
    const [head, ...rest] = points.map(centerOf);
    if (points.length < 2 || head === undefined) return null;
    return { id: connector.id, d: pathOf(['M', head.x, head.y], ...rest.map((point): readonly [string, number, number] => ['L', point.x, point.y])), cls: classes('tl-conn', 'is-presence') };
  },
  braid: (connector, { model, geometry, boxByKey, win, ox, oy }) => {
    const to = boxByKey.get(connector.to);
    if (model.axis.kind !== 'braid' || connector.variant !== 'slot' || to === undefined) return null;
    const slot = geometry.slots.find((entry) => entry.nodeId === connector.fromNode);
    if (slot === undefined) return null;
    const from = shifted(slot.box, ox, oy);
    if (!spanOnScreen(from, to, win)) return null;
    return {
      id: connector.id,
      d: pathOf(['M', from.x + from.w / 2, from.y + from.h], ['L', to.x + Math.min(to.w / 2, 10), to.y]),
      cls: classes('tl-conn', 'is-braid', connector.emphasised === true && 'is-emphasised'),
    };
  },
  // A finding's connector is drawn from its pair overlay, which knows the check and the severity.
  finding: () => null,
};

/** The open findings between two scenes first, then the order, thread, presence and braid links, inside the budget. */
export function connectorsIn(frame: DrawFrame): DrawnConnector[] {
  const findings = frame.overlays.findings
    ? pairOverlays(frame.model, frame.boxByKey).flatMap((pair): DrawnConnector[] => {
        if (pair.kind === 'gap-band' || !spanOnScreen(pair.from, pair.to, frame.win)) return [];
        const curve = curveBetween(pair.from, pair.to);
        const text = PAIR_GLYPH[pair.checkId] ?? SEVERITY_GLYPH[pair.severity];
        return [{ id: pair.id, d: curve.d, cls: classes('tl-conn', 'is-finding', 'is-'.concat(pair.severity)), glyph: { ...curve.mid, text }, findingId: pair.findingId }];
      })
    : [];
  const links = frame.model.connectors.flatMap((connector) => CONNECTOR_PATH[connector.kind](connector, frame) ?? []);
  return [...findings, ...links].slice(0, MAX_CONNECTORS);
}

export function gapBandsIn({ model, boxByKey, win, overlays }: DrawFrame): ReturnType<typeof pairOverlays> {
  if (!overlays.findings) return [];
  return pairOverlays(model, boxByKey)
    .filter((pair) => pair.kind === 'gap-band' && pair.band !== undefined && intersects(pair.band, win))
    .slice(0, MAX_CONNECTORS);
}

/** The braid axis's reading slots in the window. */
export function slotBoxesIn({ model, geometry, win, ox, oy }: DrawFrame): Placed[] {
  if (model.axis.kind !== 'braid') return [];
  const list = geometry.slots.map((slot) => ({ key: slot.nodeId, box: shifted(slot.box, ox, oy) }));
  return visibleKeys(list, win, 120).map((key) => list.find((entry) => entry.key === key) as Placed);
}

export interface DrawnBand extends Placed {
  readonly title: string;
  readonly depth: number;
}

/** The folder bands: two rows of them above the narrative axis, the outermost folders over the braid. */
export function bandBoxesIn({ model, geometry, win, ox, oy }: DrawFrame): DrawnBand[] {
  if (model.axis.kind === 'story') return [];
  const narrative = model.axis.kind === 'narrative';
  const list = geometry.bands.map((band) => {
    const source = model.bands.find((candidate) => candidate.nodeId === band.nodeId);
    const depth = source?.depth ?? 0;
    const box = shifted(band.box, ox, narrative ? HEADER_PX + depth * BAND_PX - band.box.y : oy);
    return { key: band.nodeId, box: { ...box, h: narrative ? BAND_PX - 2 : box.h }, title: source?.title ?? '', depth };
  });
  return list.filter((entry) => (narrative || entry.depth === 0) && intersects(entry.box, win)).slice(0, MAX_BANDS);
}

export interface PinEntry {
  readonly pin: PicturePin;
  readonly center: number;
  /** The row of the pin band the marker stands in, so close days do not cover each other. */
  readonly row: number;
  readonly rect: Rect;
}

/** Where each day pin stands above the story axis, and how many rows of the pin band they take (timeline.md §9.1). */
export function placePins(pins: readonly PicturePin[], ghost: Pick<GhostContext, 'frames' | 'width' | 'direction' | 'ox'>, pxPerDay: number): { readonly entries: ReadonlyMap<string, PinEntry>; readonly rows: number } {
  const centered = pins.flatMap((pin) => {
    const center = pinCenter(ghost.frames, pin, pxPerDay);
    return center === undefined ? [] : [{ pin, center }];
  });
  const slots = packPins(centered.map((entry) => ({ key: entry.pin.linkId, center: entry.center })));
  const entries = new Map(
    centered.map((entry) => {
      const row = slots.rowOf.get(entry.pin.linkId) ?? 0;
      return [entry.pin.linkId, { ...entry, row, rect: pinRect(entry.center, row, ghost.width, ghost.direction, ghost.ox) }];
    }),
  );
  return { entries, rows: centered.length === 0 ? 0 : slots.rows };
}

/** The faded copy of a scene or a pin where a tray row would put it, with its number in the tray and where it stands now. */
export interface Ghost {
  readonly id: string;
  readonly rowId: string;
  readonly number: number;
  readonly box: Rect;
  readonly from: Rect | undefined;
  readonly suggestion: boolean;
}

export interface GhostInput {
  readonly ghost: GhostContext;
  readonly narrative: boolean;
  readonly itemsByNode: ReadonlyMap<string, TimelineItem>;
  readonly pinEntries: ReadonlyMap<string, PinEntry>;
}

type Placement = Pick<Ghost, 'id' | 'box' | 'from'>;
type PlacementsOf = { readonly [K in Row['kind']]: (row: Extract<Row, { kind: K }>, input: GhostInput) => readonly Placement[] };

/** Where each kind of row puts its ghosts: days, lengths, parts, lanes and pins on the story axis, moves in reading order. */
const PLACEMENTS: PlacementsOf = {
  meta: (row, { ghost, narrative, itemsByNode }) => {
    const item = narrative ? undefined : itemsByNode.get(row.nodeId);
    if (item === undefined) return [];
    const change = { ...(row.day !== undefined ? { day: row.day.to } : {}), ...(row.duration !== undefined ? { duration: row.duration.to } : {}), ...(row.part !== undefined ? { part: row.part.to } : {}) };
    const groupBy = ghost.model.options.groupBy;
    const laneMoves = (row.pov !== undefined && groupBy === 'pov') || (row.mode !== undefined && groupBy === 'mode');
    if (Object.keys(change).length === 0 && !laneMoves) return [];
    const box = ghostOfScene(ghost, item, change, row);
    return box === undefined ? [] : [{ id: `${row.id}:${item.key}`, box, from: ghost.boxOf(item.key) }];
  },
  shift: (row, { ghost, narrative, itemsByNode }) =>
    narrative
      ? []
      : row.nodeIds.slice(0, 60).flatMap((nodeId) => {
          const item = itemsByNode.get(nodeId);
          const box = item === undefined ? undefined : ghostOfShift(ghost, row, item);
          return item === undefined || box === undefined ? [] : [{ id: `${row.id}:${item.key}`, box, from: ghost.boxOf(item.key) }];
        }),
  move: (row, { ghost, narrative, itemsByNode }) => {
    const box = narrative ? ghostOfMove(ghost, row, ghost.model.items) : undefined;
    return box === undefined ? [] : [{ id: row.id, box, from: ghost.boxOf(itemsByNode.get(row.nodeId)?.key ?? '') }];
  },
  pin: (row, { ghost, narrative, pinEntries }) => {
    const entry = narrative ? undefined : pinEntries.get(row.linkId);
    const day = row.to?.dayOffset;
    const center = entry === undefined || day === undefined ? undefined : pinCenter(ghost.frames, { day, part: entry.pin.part }, ghost.model.axis.pxPerDay);
    return entry === undefined || center === undefined ? [] : [{ id: row.id, box: pinRect(center, entry.row, ghost.width, ghost.direction, ghost.ox), from: entry.rect }];
  },
};

export function ghostsOf(rows: readonly Row[], input: GhostInput): Ghost[] {
  return rows.flatMap((row, at) => {
    const place = PLACEMENTS[row.kind] as (row: Row, input: GhostInput) => readonly Placement[];
    return place(row, input).map((placed) => ({ ...placed, rowId: row.id, number: at + 1, suggestion: row.origin === 'suggestion' }));
  });
}

/** The tray numbers of the rows that name each scene, for the faded original and its number. */
export function proposedBy(rows: readonly Row[]): ReadonlyMap<string, readonly number[]> {
  const map = new Map<string, number[]>();
  rows.forEach((row, at) => {
    if (row.kind === 'pin') return;
    for (const id of row.kind === 'shift' ? row.nodeIds : [row.nodeId]) map.set(id, [...(map.get(id) ?? []), at + 1]);
  });
  return map;
}

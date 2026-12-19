import { canMove } from '@caotang/machine';

import { clampRect, scaleRect, zoneRect } from './geometry.js';
import { windowLifecycle, type WindowLifecycleEvent } from './lifecycle.js';
import {
  EDITOR_CAP,
  THREE_COLUMN_MIN,
  minSize,
  windowId,
  type DocTabs,
  type Layout,
  type NodeId,
  type PresetId,
  type Rect,
  type Size,
  type SnapZone,
  type SurfaceKind,
  type WindowId,
  type WindowRecord,
  type WindowState,
} from './model.js';

export type WindowAction =
  | { type: 'open'; kind: Exclude<SurfaceKind, 'document'>; key: string; rect?: Rect }
  | { type: 'openDocument'; node: NodeId; newWindow?: boolean; rect?: Rect }
  | { type: 'activateTab'; node: NodeId }
  | { type: 'closeTab'; node: NodeId }
  | { type: 'moveTab'; node: NodeId; index: number }
  | { type: 'detachTab'; node: NodeId; rect?: Rect }
  | { type: 'attachTab'; node: NodeId; target: WindowId; index?: number }
  | { type: 'removeNodes'; nodes: readonly NodeId[] }
  | { type: 'focus'; id: WindowId }
  | { type: 'cycle'; direction: 1 | -1 }
  | { type: 'close'; id: WindowId }
  | { type: 'minimise'; id: WindowId }
  | { type: 'restore'; id: WindowId }
  | { type: 'maximise'; id: WindowId }
  | { type: 'toggleMaximise'; id: WindowId }
  | { type: 'snap'; id: WindowId; zone: SnapZone }
  | { type: 'move'; id: WindowId; x: number; y: number }
  | { type: 'resize'; id: WindowId; rect: Rect }
  | { type: 'alwaysOnTop'; id: WindowId; on: boolean }
  | { type: 'preset'; preset: PresetId }
  | { type: 'viewport'; from: Size };

/** What the reducer needs to know about the screen: the desktop's size (the stage minus the taskbar). */
export interface DesktopEnv {
  desktop: Size;
}

const CASCADE = 32;

type Handler<A extends WindowAction> = (layout: Layout, action: A, env: DesktopEnv) => Layout;
type ActionOn<K extends string> = Extract<WindowAction, Record<K, string>>;

/**
 * A handler for an action on one window. An unknown id changes nothing, and so does an action the window's display state
 * does not take in the `windows.window` table (`accepts`): a minimised window cannot be moved, resized, snapped or minimised.
 */
function onWindow<A extends ActionOn<'id'>>(
  fn: (layout: Layout, w: WindowRecord, action: A, desktop: Size) => Layout,
  accepts?: WindowLifecycleEvent['type'],
): Handler<A> {
  return (layout, action, { desktop }) => {
    const w = layout.windows.find((x) => x.id === action.id);
    if (!w || (accepts !== undefined && !canMove(windowLifecycle.table, w.state, accepts))) return layout;
    return fn(layout, w, action, desktop);
  };
}

/** A handler for an action on an open tab: a node no window holds changes nothing. */
function onTab<A extends ActionOn<'node'>>(fn: (layout: Layout, holder: WindowRecord & { doc: DocTabs }, action: A, env: DesktopEnv) => Layout): Handler<A> {
  return (layout, action, env) => {
    const holder = holderOf(layout, action.node);
    return holder ? fn(layout, holder, action, env) : layout;
  };
}

/** Leaves the window free: normal state, no zone, nothing to restore to, at `rect` clamped to the desktop. */
function freeAt(layout: Layout, w: WindowRecord, rect: Rect, desktop: Size): Layout {
  const patch = { state: 'normal', snap: undefined, restoreRect: undefined, minimisedFrom: undefined, rect: clampRect(rect, w.kind, desktop) } as const;
  return raise(leavePreset(update(layout, w.id, patch)), w.id);
}

const HANDLERS: { readonly [T in WindowAction['type']]: Handler<Extract<WindowAction, { type: T }>> } = {
  open: (layout, action, { desktop }) => {
    const id = windowId(action.kind, action.key);
    if (layout.windows.some((w) => w.id === id)) return bringUp(layout, id, desktop);
    const record: WindowRecord = {
      id,
      kind: action.kind,
      key: action.key,
      rect: clampRect(action.rect ?? defaultRect(layout, action.kind, desktop), action.kind, desktop),
      state: 'normal',
      z: 0,
    };
    return raise({ ...layout, windows: [...layout.windows, record] }, id);
  },
  openDocument: (layout, action, { desktop }) => {
    const holder = holderOf(layout, action.node);
    if (holder) return showTabs(layout, holder.id, { ...holder.doc, active: action.node }, desktop);
    const target = action.newWindow ? undefined : documentTarget(layout);
    if (target?.doc) {
      const tabs = [...target.doc.tabs];
      tabs.splice(tabs.indexOf(target.doc.active) + 1, 0, action.node);
      return showTabs(layout, target.id, { tabs, active: action.node }, desktop);
    }
    return addDocumentWindow(layout, [action.node], action.rect ?? defaultRect(layout, 'document', desktop), desktop);
  },
  activateTab: onTab((layout, holder, action, { desktop }) => showTabs(layout, holder.id, { ...holder.doc, active: action.node }, desktop)),
  closeTab: onTab((layout, holder, action) => dropTab(layout, holder, action.node)),
  moveTab: onTab((layout, holder, action) => {
    const tabs = holder.doc.tabs.filter((n) => n !== action.node);
    tabs.splice(Math.max(0, Math.min(action.index, tabs.length)), 0, action.node);
    if (tabs.every((n, i) => n === holder.doc.tabs[i])) return layout;
    return withTabs(layout, holder.id, { ...holder.doc, tabs });
  }),
  detachTab: onTab((layout, holder, action, env) => {
    const rect = action.rect ?? { ...holder.rect, x: holder.rect.x + CASCADE, y: holder.rect.y + CASCADE };
    if (holder.doc.tabs.length === 1) return reduceLayout(layout, { type: 'move', id: holder.id, x: rect.x, y: rect.y }, env);
    return addDocumentWindow(dropTab(layout, holder, action.node), [action.node], rect, env.desktop);
  }),
  attachTab: onTab((layout, holder, action, { desktop }) => {
    if (!layout.windows.find((w) => w.id === action.target)?.doc || holder.id === action.target) return layout;
    const without = dropTab(layout, holder, action.node);
    const tabs = [...without.windows.find((w) => w.id === action.target)!.doc!.tabs];
    tabs.splice(Math.max(0, Math.min(action.index ?? tabs.length, tabs.length)), 0, action.node);
    return showTabs(without, action.target, { tabs, active: action.node }, desktop);
  }),
  removeNodes: (layout, action) => {
    const gone = new Set(action.nodes);
    let next = layout;
    for (const w of layout.windows) {
      for (const node of w.doc?.tabs ?? []) {
        if (gone.has(node)) next = dropTab(next, next.windows.find((x) => x.id === w.id)!, node);
      }
    }
    return next;
  },
  focus: onWindow((layout, w, _action, desktop) => bringUp(layout, w.id, desktop)),
  cycle: (layout, action) => {
    const order = byZ(layout.windows.filter((w) => w.state !== 'minimised'));
    if (order.length < 2) return layout;
    const at = Math.max(0, order.findIndex((w) => w.id === layout.focused));
    const next = order[(at + action.direction + order.length) % order.length]!;
    const current = order[at]!;
    const lowered = action.direction === 1 && current.id === layout.focused ? renormalise(update(layout, current.id, { z: 0 })) : layout;
    return raise(lowered, next.id);
  },
  close: onWindow((layout, w) => refocus({ ...layout, windows: layout.windows.filter((x) => x.id !== w.id), preset: undefined })),
  minimise: onWindow((layout, w) => refocus(update(layout, w.id, { state: 'minimised', minimisedFrom: w.state as Exclude<WindowState, 'minimised'> })), 'minimise'),
  restore: onWindow((layout, w, _action, desktop) => {
    if (w.state === 'minimised') return bringUp(layout, w.id, desktop);
    if (w.state === 'normal') return raise(layout, w.id);
    if (w.state === 'maximised' && w.snap) return raise(update(layout, w.id, { state: 'snapped', rect: zoneRect(w.snap, desktop) }), w.id);
    return raise(
      update(layout, w.id, { state: 'normal', snap: undefined, rect: clampRect(w.restoreRect ?? w.rect, w.kind, desktop), restoreRect: undefined }),
      w.id,
    );
  }),
  maximise: onWindow((layout, w, _action, desktop) =>
    raise(
      update(layout, w.id, {
        state: 'maximised',
        snap: w.state === 'snapped' || w.state === 'maximised' ? w.snap : undefined,
        minimisedFrom: undefined,
        rect: fullRect(desktop),
        restoreRect: w.state === 'normal' ? w.rect : w.restoreRect,
      }),
      w.id,
    ),
  ),
  toggleMaximise: onWindow((layout, w, _action, desktop) => reduceLayout(layout, { type: w.state === 'maximised' ? 'restore' : 'maximise', id: w.id }, { desktop })),
  snap: onWindow((layout, w, action, desktop) => raise(leavePreset(snapWindow(layout, w, action.zone, desktop)), w.id), 'snap'),
  move: onWindow((layout, w, action, desktop) => freeAt(layout, w, { ...(w.state === 'normal' ? w.rect : (w.restoreRect ?? w.rect)), x: action.x, y: action.y }, desktop), 'move'),
  resize: onWindow((layout, w, action, desktop) => freeAt(layout, w, action.rect, desktop), 'move'),
  alwaysOnTop: onWindow((layout, w, action) => {
    if (w.kind !== 'agent' || Boolean(w.alwaysOnTop) === action.on) return layout;
    return renormalise(update(layout, w.id, { alwaysOnTop: action.on || undefined }));
  }),
  preset: (layout, action, { desktop }) => applyPreset(layout, action.preset, desktop),
  viewport: (layout, action, { desktop }) => fitToDesktop(layout, action.from, desktop),
};

/**
 * Applies one action. Pure: returns a new layout, or the identical input when the action changes nothing (an unknown id, a tab
 * that is not open), so callers can skip a save on `next === prev`.
 */
export function reduceLayout(layout: Layout, action: WindowAction, env: DesktopEnv): Layout {
  return (HANDLERS[action.type] as Handler<WindowAction>)(layout, action, env);
}

function update(layout: Layout, id: WindowId, patch: Partial<WindowRecord>): Layout {
  const current = layout.windows.find((w) => w.id === id);
  if (current && (Object.keys(patch) as (keyof WindowRecord)[]).every((key) => same(current[key], patch[key]))) return layout;
  return {
    ...layout,
    windows: layout.windows.map((w) => {
      if (w.id !== id) return w;
      const next: WindowRecord = { ...w, ...patch };
      for (const key of Object.keys(next) as (keyof WindowRecord)[]) if (next[key] === undefined) delete next[key];
      return next;
    }),
  };
}

function same(a: unknown, b: unknown): boolean {
  return a === b || (typeof a === 'object' && typeof b === 'object' && JSON.stringify(a) === JSON.stringify(b));
}

/** Clears the preset a manual change leaves, keeping the identical layout when there was none and nothing else changed. */
function leavePreset(layout: Layout): Layout {
  if (layout.preset === undefined) return layout;
  const { preset: _drop, ...rest } = layout;
  return rest;
}

function byZ(windows: readonly WindowRecord[]): WindowRecord[] {
  return [...windows].sort((a, b) => b.z - a.z);
}

/** Renumbers z to 1..n by current order, always-on-top windows above the rest; DOM order (`windows`) never changes. */
function renormalise(layout: Layout): Layout {
  const order = [...layout.windows].sort((a, b) => Number(Boolean(a.alwaysOnTop)) - Number(Boolean(b.alwaysOnTop)) || a.z - b.z);
  const z = new Map(order.map((w, i) => [w.id, i + 1]));
  const changed = layout.windows.some((w) => w.z !== z.get(w.id));
  return changed ? { ...layout, windows: layout.windows.map((w) => (w.z === z.get(w.id) ? w : { ...w, z: z.get(w.id)! })) } : layout;
}

function raise(layout: Layout, id: WindowId): Layout {
  const top = Math.max(0, ...layout.windows.map((w) => w.z));
  const target = layout.windows.find((w) => w.id === id)!;
  const raised = target.z === top && layout.windows.filter((w) => w.z === top).length === 1 ? layout : update(layout, id, { z: top + 1 });
  const next = renormalise(raised);
  return next.focused === id ? next : { ...next, focused: id };
}

/** Focus moves to the topmost window that is not minimised, or to nothing (the taskbar) when every window is minimised. */
function refocus(layout: Layout): Layout {
  const top = byZ(layout.windows.filter((w) => w.state !== 'minimised'))[0];
  const next = renormalise(layout);
  const { focused: _drop, ...rest } = next;
  return top ? { ...rest, focused: top.id } : rest;
}

function fullRect(desktop: Size): Rect {
  return { x: 0, y: 0, w: desktop.w, h: desktop.h };
}

/** Where a window in `state` sits whatever its own rect: maximised fills the desktop, snapped fills its zone. */
function placedRect(state: WindowState, w: WindowRecord, desktop: Size): Rect | undefined {
  if (state === 'maximised') return fullRect(desktop);
  if (state === 'snapped' && w.snap) return zoneRect(w.snap, desktop);
  return undefined;
}

/** A minimised window returns to the state it was minimised from; a snapped one that lost its zone comes back free. */
function reviveIfMinimised(layout: Layout, id: WindowId, desktop: Size): Layout {
  const w = layout.windows.find((x) => x.id === id)!;
  if (w.state !== 'minimised') return layout;
  const state = w.minimisedFrom ?? 'normal';
  const placed = placedRect(state, w, desktop);
  if (placed) return update(layout, id, { state, minimisedFrom: undefined, rect: placed });
  return update(layout, id, { state: 'normal', minimisedFrom: undefined, rect: clampRect(w.rect, w.kind, desktop) });
}

/** Restores the window if it is minimised and puts it on top, focused. */
function bringUp(layout: Layout, id: WindowId, desktop: Size): Layout {
  return raise(reviveIfMinimised(layout, id, desktop), id);
}

function showTabs(layout: Layout, id: WindowId, doc: DocTabs, desktop: Size): Layout {
  return bringUp(withTabs(layout, id, doc), id, desktop);
}

function defaultRect(layout: Layout, kind: SurfaceKind, desktop: Size): Rect {
  const min = minSize(kind);
  const step = (layout.windows.filter((w) => w.state !== 'minimised').length % 8) * CASCADE;
  return {
    x: CASCADE + step,
    y: CASCADE + step,
    w: Math.max(min.w, Math.round(desktop.w * 0.6)),
    h: Math.max(min.h, Math.round(desktop.h * 0.7)),
  };
}

function holderOf(layout: Layout, node: NodeId): (WindowRecord & { doc: DocTabs }) | undefined {
  return layout.windows.find((w): w is WindowRecord & { doc: DocTabs } => w.doc?.tabs.includes(node) === true);
}

/** Where a binder open lands (W3): the focused document window, else the most recently raised one. */
function documentTarget(layout: Layout): WindowRecord | undefined {
  const focused = layout.windows.find((w) => w.id === layout.focused);
  if (focused?.doc) return focused;
  return byZ(layout.windows.filter((w) => w.doc))[0];
}

function withTabs(layout: Layout, id: WindowId, doc: DocTabs): Layout {
  const w = layout.windows.find((x) => x.id === id)!;
  if (w.doc && w.doc.active === doc.active && w.doc.tabs.length === doc.tabs.length && w.doc.tabs.every((n, i) => n === doc.tabs[i])) return layout;
  return update(layout, id, { doc });
}

function nextDocumentId(layout: Layout): WindowId {
  let n = layout.documentSeq ?? 0;
  for (const w of layout.windows) {
    if (w.kind !== 'document') continue;
    const k = Number(w.key);
    if (Number.isInteger(k) && k > n) n = k;
  }
  return windowId('document', String(n + 1));
}

function addDocumentWindow(layout: Layout, tabs: NodeId[], rect: Rect, desktop: Size): Layout {
  const id = nextDocumentId(layout);
  const record: WindowRecord = {
    id,
    kind: 'document',
    key: id.slice('document:'.length),
    rect: clampRect(rect, 'document', desktop),
    state: 'normal',
    z: 0,
    doc: { tabs, active: tabs[tabs.length - 1]! },
  };
  return raise({ ...layout, documentSeq: Number(record.key), windows: [...layout.windows, record] }, id);
}

/** Removes a tab; the neighbour after it (else before it) becomes active, and the last tab closing closes its window. */
function dropTab(layout: Layout, holder: WindowRecord, node: NodeId): Layout {
  const tabs = holder.doc!.tabs.filter((n) => n !== node);
  if (tabs.length === 0) {
    return refocus({ ...layout, windows: layout.windows.filter((w) => w.id !== holder.id), preset: undefined });
  }
  const index = holder.doc!.tabs.indexOf(node);
  const active = holder.doc!.active === node ? tabs[Math.min(index, tabs.length - 1)]! : holder.doc!.active;
  return withTabs(layout, holder.id, { tabs, active });
}

function snapWindow(layout: Layout, w: WindowRecord, zone: SnapZone, desktop: Size): Layout {
  return update(layout, w.id, {
    state: 'snapped',
    snap: zone,
    minimisedFrom: undefined,
    rect: zoneRect(zone, desktop),
    restoreRect: w.state === 'normal' ? w.rect : w.restoreRect,
  });
}

/**
 * The windows a preset arranges (§5.5): documents first, most recently raised first, topped up with other windows when there are
 * not enough documents. Minimised windows count, and the preset restores them.
 */
function pick(layout: Layout, count: number): WindowRecord[] {
  const all = byZ(layout.windows);
  return [...all.filter((w) => w.kind === 'document'), ...all.filter((w) => w.kind !== 'document')].slice(0, count);
}

const HALVES: readonly SnapZone[] = ['start-half', 'end-half'];
const THIRDS: readonly SnapZone[] = ['start-third', 'middle-third', 'end-third'];
const QUARTERS: readonly SnapZone[] = ['top-start', 'top-end', 'bottom-start', 'bottom-end'];

/** Snaps each window into its zone and raises them so the first ends on top. */
function arrange(layout: Layout, pairs: [WindowRecord, SnapZone][], desktop: Size): Layout {
  let next = layout;
  for (const [w, zone] of pairs) next = snapWindow(next, next.windows.find((x) => x.id === w.id)!, zone, desktop);
  for (const [w] of [...pairs].reverse()) next = raise(next, w.id);
  return raise(next, pairs[0]![0].id);
}

/** The most recent windows into `zones`; undefined with fewer than `min` of them. */
function tile(layout: Layout, zones: readonly SnapZone[], min: number, desktop: Size): Layout | undefined {
  const ws = pick(layout, zones.length);
  return ws.length < min ? undefined : arrange(layout, ws.map((w, i) => [w, zones[i]!]), desktop);
}

/** The document a binder open would land in, beside the most recent window `side` takes, when both exist. */
function mainAndSide(layout: Layout, desktop: Size, side: (w: WindowRecord, doc: WindowRecord) => boolean): Layout | undefined {
  const doc = documentTarget(layout);
  const other = doc && byZ(layout.windows.filter((w) => side(w, doc)))[0];
  return doc && other ? arrange(layout, [[doc, 'start-main'], [other, 'end-side']], desktop) : undefined;
}

/** How each preset arranges the desktop; undefined leaves the layout as it was. */
const PRESET_LAYOUTS: { readonly [P in PresetId]: (layout: Layout, desktop: Size) => Layout | undefined } = {
  'side-by-side': (layout, desktop) => tile(layout, HALVES, 2, desktop),
  'three-columns': (layout, desktop) => (desktop.w >= THREE_COLUMN_MIN ? tile(layout, THIRDS, 3, desktop) : undefined),
  grid: (layout, desktop) => tile(layout, QUARTERS, 2, desktop),
  'write-agent': (layout, desktop) => mainAndSide(layout, desktop, (w) => w.kind === 'agent'),
  'write-reference': (layout, desktop) => mainAndSide(layout, desktop, (w, doc) => w.id !== doc.id && (w.kind === 'codex' || w.kind === 'document')),
  cascade: (layout, desktop) => {
    const ws = [...layout.windows].sort((a, b) => a.z - b.z).filter((w) => w.state !== 'minimised');
    if (ws.length === 0) return undefined;
    let next = layout;
    ws.forEach((w, i) => {
      const rect = clampRect(
        { x: CASCADE * (i + 1), y: CASCADE * (i + 1), w: Math.round(desktop.w * 0.6), h: Math.round(desktop.h * 0.7) },
        w.kind,
        desktop,
      );
      next = update(next, w.id, { state: 'normal', snap: undefined, restoreRect: undefined, rect });
    });
    return raise(next, ws[ws.length - 1]!.id);
  },
  single: (layout, desktop) => {
    const focused = layout.windows.find((w) => w.id === layout.focused) ?? byZ(layout.windows)[0];
    if (!focused) return undefined;
    let next = layout;
    for (const w of layout.windows) {
      if (w.id !== focused.id && w.state !== 'minimised') next = update(next, w.id, { state: 'minimised', minimisedFrom: w.state });
    }
    return reduceLayout(next, { type: 'maximise', id: focused.id }, { desktop });
  },
};

/** Three columns on a desktop too narrow for them, or with too few windows, falls back to side by side. */
function applyPreset(layout: Layout, preset: PresetId, desktop: Size): Layout {
  const next = PRESET_LAYOUTS[preset](layout, desktop);
  if (next !== undefined) return { ...next, preset };
  return preset === 'three-columns' ? applyPreset(layout, 'side-by-side', desktop) : layout;
}

/** Refits every window after the desktop changed size (§8): zones and maximised windows recompute, free windows scale and clamp. */
function fitToDesktop(layout: Layout, from: Size, desktop: Size): Layout {
  if (from.w === desktop.w && from.h === desktop.h) return layout;
  return {
    ...layout,
    windows: layout.windows.map((w) => {
      const restoreRect = w.restoreRect ? scaleRect(w.restoreRect, w.kind, from, desktop) : undefined;
      const live = w.state === 'minimised' ? (w.minimisedFrom ?? 'normal') : w.state;
      const next: WindowRecord = { ...w, rect: placedRect(live, w, desktop) ?? scaleRect(w.rect, w.kind, from, desktop) };
      if (restoreRect) next.restoreRect = restoreRect;
      return next;
    }),
  };
}

/**
 * The document windows whose editor stays mounted (W9): every visible one, then minimised ones from the most recently raised,
 * up to `cap` in all. A minimised window past the cap unloads its editor and reopens it from disk on restore.
 */
export function mountedDocuments(layout: Layout, cap: number = EDITOR_CAP): Set<WindowId> {
  const docs = byZ(layout.windows.filter((w) => w.kind === 'document'));
  const visible = docs.filter((w) => w.state !== 'minimised');
  const minimised = docs.filter((w) => w.state === 'minimised');
  return new Set([...visible, ...minimised.slice(0, Math.max(0, cap - visible.length))].map((w) => w.id));
}

/**
 * Drops what a restored layout can no longer show (§8): windows whose surface `keepWindow` refuses, and document tabs whose node
 * `keepNode` refuses (a scene deleted since). Returns how many windows and tabs went, for the one notice the desktop shows.
 */
export function pruneLayout(
  layout: Layout,
  keepWindow: (w: WindowRecord) => boolean,
  keepNode: (node: NodeId) => boolean,
): { layout: Layout; dropped: number } {
  let dropped = 0;
  let next: Layout = layout;
  for (const w of layout.windows) {
    if (keepWindow(w)) continue;
    next = refocus({ ...next, windows: next.windows.filter((x) => x.id !== w.id) });
    dropped += 1;
  }
  const gone = next.windows.flatMap((w) => (w.doc?.tabs ?? []).filter((n) => !keepNode(n)));
  if (gone.length > 0) {
    next = reduceLayout(next, { type: 'removeNodes', nodes: gone }, { desktop: { w: 1, h: 1 } });
    dropped += gone.length;
  }
  return { layout: next, dropped };
}

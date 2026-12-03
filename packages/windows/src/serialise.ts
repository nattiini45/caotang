import { LAYOUT_VERSION, PRESETS, SNAP_ZONES, SURFACE_KINDS, type Layout, type Rect, type WindowRecord } from './model.js';

/** The saved form (§8): the layout itself, z renumbered 1..n. A view preference, so it never carries project content. */
export function serialiseLayout(layout: Layout): string {
  const order = [...layout.windows].sort((a, b) => a.z - b.z).map((w) => w.id);
  const windows = layout.windows.map((w) => ({ ...w, z: order.indexOf(w.id) + 1 }));
  return JSON.stringify({ ...layout, windows });
}

const STATES = new Set(['normal', 'minimised', 'maximised', 'snapped']);

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function rect(value: unknown): Rect | null {
  if (!isObject(value)) return null;
  const { x, y, w, h } = value;
  if (![x, y, w, h].every((n) => typeof n === 'number' && Number.isFinite(n)) || (w as number) <= 0 || (h as number) <= 0) return null;
  return { x: x as number, y: y as number, w: w as number, h: h as number };
}

function windowRecord(value: unknown): WindowRecord | null {
  if (!isObject(value)) return null;
  const { id, kind, key, state, z, snap, minimisedFrom, alwaysOnTop, doc } = value;
  const r = rect(value['rect']);
  if (typeof id !== 'string' || typeof key !== 'string' || typeof z !== 'number' || !Number.isFinite(z) || z < 0 || !r) return null;
  if (!SURFACE_KINDS.includes(kind as never) || !STATES.has(state as string)) return null;
  const record: WindowRecord = { id, kind: kind as WindowRecord['kind'], key, rect: r, state: state as WindowRecord['state'], z };
  if (value['restoreRect'] !== undefined) {
    const rr = rect(value['restoreRect']);
    if (!rr) return null;
    record.restoreRect = rr;
  }
  if (snap !== undefined) {
    if (!SNAP_ZONES.includes(snap as never)) return null;
    record.snap = snap as WindowRecord['snap'];
  }
  if (state === 'snapped' && record.snap === undefined) return null;
  if (minimisedFrom !== undefined) {
    if (!STATES.has(minimisedFrom as string) || minimisedFrom === 'minimised') return null;
    record.minimisedFrom = minimisedFrom as WindowRecord['minimisedFrom'];
  }
  if (alwaysOnTop === true) record.alwaysOnTop = true;
  if (kind === 'document') {
    if (!isObject(doc) || !Array.isArray(doc['tabs']) || doc['tabs'].length === 0) return null;
    const tabs = doc['tabs'];
    if (!tabs.every((t) => typeof t === 'string') || new Set(tabs).size !== tabs.length) return null;
    if (typeof doc['active'] !== 'string' || !tabs.includes(doc['active'])) return null;
    record.doc = { tabs: [...(tabs as string[])], active: doc['active'] };
  }
  return record;
}

/**
 * Reads a saved layout, migrating older versions (§8). Returns `null` for anything it cannot trust: bad JSON, an unknown or
 * newer version, a malformed window, a repeated window id or a document open in two tabs. The caller falls back to the default.
 */
export function parseLayout(input: string | unknown): Layout | null {
  let value: unknown = input;
  if (typeof input === 'string') {
    try {
      value = JSON.parse(input);
    } catch {
      return null;
    }
  }
  return migrateLayout(value);
}

/** One migration per version step, each with a test. Version 1 is the first, so it only validates. */
export function migrateLayout(value: unknown): Layout | null {
  if (!isObject(value) || value['version'] !== LAYOUT_VERSION || !Array.isArray(value['windows'])) return null;
  const windows: WindowRecord[] = [];
  const ids = new Set<string>();
  const nodes = new Set<string>();
  for (const raw of value['windows']) {
    const w = windowRecord(raw);
    if (!w || ids.has(w.id)) return null;
    ids.add(w.id);
    for (const n of w.doc?.tabs ?? []) {
      if (nodes.has(n)) return null;
      nodes.add(n);
    }
    windows.push(w);
  }
  const layout: Layout = { version: 1, windows, taskbar: { pinned: [] } };
  const taskbar = value['taskbar'];
  if (isObject(taskbar) && Array.isArray(taskbar['pinned'])) {
    layout.taskbar.pinned = taskbar['pinned'].filter((k): k is WindowRecord['kind'] => SURFACE_KINDS.includes(k as never));
  }
  if (typeof value['focused'] === 'string' && ids.has(value['focused'])) layout.focused = value['focused'];
  const seq = value['documentSeq'];
  if (typeof seq === 'number' && Number.isInteger(seq) && seq > 0) layout.documentSeq = seq;
  if (PRESETS.includes(value['preset'] as never)) layout.preset = value['preset'] as Layout['preset'];
  return layout;
}

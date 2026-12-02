export * from './model.js';
export { CORNER, EDGE, SNAP_DISTANCE, clampRect, scaleRect, snapToEdges, toLogical, toPhysical, zoneAt, zoneRect, type Direction } from './geometry.js';
export { mountedDocuments, pruneLayout, reduceLayout, type DesktopEnv, type WindowAction } from './reducer.js';
export { openInto, tabDropIndex } from './tabs.js';
export { migrateLayout, parseLayout, serialiseLayout } from './serialise.js';
export { windowLifecycle, type WindowLifecycle, type WindowLifecycleEvent } from './lifecycle.js';

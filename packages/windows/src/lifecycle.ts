import { defineMachine, type Machine, type MachineTable } from '@caotang/machine';
import type { WindowState } from './model.js';

/**
 * One window's lifecycle (window-manager.md §9), registered as `windows.window`. `opening` covers the body's lazy chunk; a close
 * while opening wins, and the late `loaded` is ignored because `closed` is final.
 */
export type WindowLifecycle =
  | { kind: 'opening'; target: Exclude<WindowState, 'minimised'> }
  | { kind: Exclude<WindowState, 'snapped'> }
  | { kind: 'snapped' }
  | { kind: 'closed' };

export type WindowLifecycleEvent =
  | { type: 'loaded' }
  | { type: 'minimise' }
  | { type: 'restore'; to: Exclude<WindowState, 'minimised'> }
  | { type: 'maximise' }
  | { type: 'snap' }
  | { type: 'move' }
  | { type: 'close' };

const table: MachineTable<WindowLifecycle, WindowLifecycleEvent> = {
  id: 'windows.window',
  initial: 'opening',
  final: ['closed'],
  on: {
    opening: { loaded: ['normal', 'maximised', 'snapped'], close: ['closed'] },
    normal: { minimise: ['minimised'], maximise: ['maximised'], snap: ['snapped'], move: ['normal'], close: ['closed'] },
    maximised: { minimise: ['minimised'], restore: ['normal'], snap: ['snapped'], move: ['normal'], close: ['closed'] },
    snapped: { minimise: ['minimised'], restore: ['normal'], maximise: ['maximised'], snap: ['snapped'], move: ['normal'], close: ['closed'] },
    minimised: { restore: ['normal', 'maximised', 'snapped'], close: ['closed'] },
    closed: {},
  },
};

/** Every listed move has one target, except the two that carry their choice: `loaded` and a restore from minimised. */
export const windowLifecycle: Machine<WindowLifecycle, WindowLifecycleEvent> = defineMachine(table, (state, event) => {
  const targets = table.on[state.kind][event.type];
  if (targets === undefined) return state;
  if (state.kind === 'opening' && event.type === 'loaded') return { kind: state.target };
  if (state.kind === 'minimised' && event.type === 'restore') return { kind: event.to };
  return { kind: targets[0] as Exclude<WindowLifecycle['kind'], 'opening'> };
});

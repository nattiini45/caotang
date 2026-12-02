import { defineMachine, type Machine } from '@caotang/machine';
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

export const windowLifecycle: Machine<WindowLifecycle, WindowLifecycleEvent> = defineMachine<WindowLifecycle, WindowLifecycleEvent>(
  {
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
  },
  (state, event) => {
    switch (state.kind) {
      case 'opening':
        if (event.type === 'loaded') return { kind: state.target };
        if (event.type === 'close') return { kind: 'closed' };
        return state;
      case 'normal':
        if (event.type === 'minimise') return { kind: 'minimised' };
        if (event.type === 'maximise') return { kind: 'maximised' };
        if (event.type === 'snap') return { kind: 'snapped' };
        if (event.type === 'move') return { kind: 'normal' };
        if (event.type === 'close') return { kind: 'closed' };
        return state;
      case 'maximised':
        if (event.type === 'minimise') return { kind: 'minimised' };
        if (event.type === 'restore') return { kind: 'normal' };
        if (event.type === 'snap') return { kind: 'snapped' };
        if (event.type === 'move') return { kind: 'normal' };
        if (event.type === 'close') return { kind: 'closed' };
        return state;
      case 'snapped':
        if (event.type === 'minimise') return { kind: 'minimised' };
        if (event.type === 'restore') return { kind: 'normal' };
        if (event.type === 'maximise') return { kind: 'maximised' };
        if (event.type === 'snap') return { kind: 'snapped' };
        if (event.type === 'move') return { kind: 'normal' };
        if (event.type === 'close') return { kind: 'closed' };
        return state;
      case 'minimised':
        if (event.type === 'restore') return { kind: event.to };
        if (event.type === 'close') return { kind: 'closed' };
        return state;
      case 'closed':
        return state;
    }
  },
);

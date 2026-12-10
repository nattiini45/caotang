import { useCallback, useReducer, type KeyboardEvent as ReactKeyboardEvent } from 'react';

import { menuStep, type MenuState } from './menu-model.js';

export function useMenuPhase(): {
  readonly phase: MenuState['kind'];
  readonly opening: number;
  readonly open: () => void;
  readonly close: () => void;
  readonly toggle: () => void;
  readonly onClosed: () => void;
} {
  const [state, send] = useReducer(menuStep, { kind: 'closed', opening: 0 });
  const open = useCallback(() => send({ type: 'open' }), []);
  return {
    phase: state.kind,
    opening: state.opening,
    open,
    close: () => send({ type: 'close' }),
    toggle: () => send({ type: 'toggle' }),
    onClosed: () => send({ type: 'closed', opening: state.opening }),
  };
}

/**
 * A menu button's and its glass menu's state and props (APG menu button), `menuId` when the button names its menu: the button
 * toggles the menu and ArrowDown opens it; the popover is dismissed by a click outside or Escape. `buttonProps` go on the button and
 * `popoverProps` on the `GlassPopover`, keyed by `opening` so each opening is a fresh one; the caller's ref names the button to both.
 */
export function useGlassMenu(menuId?: string) {
  const { phase, opening, open, close, toggle, onClosed } = useMenuPhase();
  return {
    phase,
    opening,
    open,
    close,
    toggle,
    buttonProps: {
      'aria-haspopup': 'menu' as const,
      'aria-expanded': phase === 'open',
      'aria-controls': phase === 'closed' ? undefined : menuId,
      onClick: toggle,
      onKeyDown: (event: ReactKeyboardEvent) => {
        if (event.key !== 'ArrowDown' || phase === 'open') return;
        event.preventDefault();
        event.stopPropagation();
        open();
      },
    },
    popoverProps: { className: 'modern-menu-popover', closing: phase === 'closing', onDismiss: close, onClosed },
  };
}

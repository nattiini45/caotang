import { useLayoutEffect } from 'react';

/**
 * What the hook watches: Modern's narrow stage by default, or the selector or element a caller passes — Classic watches its narrow
 * frame, `.workspace` (ClassicShell.tsx), the element that holds the editor and the narrow sheet.
 *
 * This file sits beside the two shells, not in `modern/`: Classic imports it, and a module under `shell/modern` would make
 * Classic fetch Modern's chunk (e2e/modern-stage.spec.ts).
 */
export type VisualKeyboardTarget = string | HTMLElement | null;

export function useVisualKeyboard(target: VisualKeyboardTarget = '.modern-stage'): void {
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const stage = typeof target === 'string' ? document.querySelector<HTMLElement>(target) : target;
    if (viewport === null || stage === null) return;
    const touch = window.matchMedia('(pointer: coarse)');
    const update = (): void => {
      const active = document.activeElement;
      const editing = active instanceof HTMLElement && stage.contains(active) &&
        (active.isContentEditable || active.matches('textarea, input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"], [type="range"], [type="color"], [type="file"])'));
      stage.toggleAttribute('data-visual-keyboard', touch.matches && editing && viewport.scale === 1 && window.innerHeight - viewport.height > 150);
    };
    viewport.addEventListener('resize', update);
    window.addEventListener('resize', update);
    document.addEventListener('focusin', update);
    document.addEventListener('focusout', update);
    update();
    return () => {
      viewport.removeEventListener('resize', update);
      window.removeEventListener('resize', update);
      document.removeEventListener('focusin', update);
      document.removeEventListener('focusout', update);
      stage.removeAttribute('data-visual-keyboard');
    };
  }, [target]);
}

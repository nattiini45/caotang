/**
 * Hooks every panel builds on: the session version that re-renders a panel when the project commits, saves
 * or undoes anything, the Modern disclosure dismissal (outside click and Escape close an open `<details>`),
 * and the serial request that makes asking for the same thing twice two requests. Exported through
 * `shared.tsx`, which is the surface panels import these from.
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { currentInterface } from '../../app/interface.js';
import type { ProjectSession } from '../../app/session.js';

/** Re-renders the caller whenever the session commits, saves or undoes anything. */
export function useSession(session: ProjectSession): number {
  return useSyncExternalStore(session.subscribe, session.getVersion);
}

/** The Modern disclosures Escape dismisses: **More** (the binder's, the editor's, the review bar's) and the Codex filter, while open. */
export const DISMISSIBLE_DISCLOSURES = 'details.k-more[open], details.codex-filter[open]';

export function useDisclosureDismissal(): void {
  useEffect(() => {
    const opened = (): HTMLDetailsElement[] => currentInterface() === 'modern'
      ? Array.from(document.querySelectorAll<HTMLDetailsElement>(DISMISSIBLE_DISCLOSURES))
        .filter((details) => details.closest('[inert]') === null && details.getClientRects().length > 0)
      : [];
    const onPointer = (event: PointerEvent): void => {
      for (const details of opened()) {
        if (!(event.target instanceof Node) || details.contains(event.target)) continue;
        details.open = false;
        if (details.contains(document.activeElement)) details.querySelector('summary')?.focus();
      }
    };
    const onKey = (event: KeyboardEvent): void => {
      // A key another surface has already answered (Scene info's popover, §8.2) stays with that surface: one Escape closes one thing.
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
      if (event.target instanceof HTMLSelectElement && CSS.supports('selector(:open)') && event.target.matches(':open')) return;
      const surface = event.target instanceof Element ? event.target.closest('dialog[open], [role="dialog"], [role="menu"]') : null;
      const disclosures = opened().filter((details) => surface === null || surface.contains(details));
      const details = disclosures.findLast((item) => item.contains(event.target as Node)) ?? disclosures.at(-1);
      if (details === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      details.open = false;
      details.querySelector('summary')?.focus();
    };
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, []);
}

/**
 * A request a view answers once per press: each request carries a serial one higher than the one before, so asking for the same
 * thing twice is two requests. `null` withdraws it.
 */
export function useSerialRequest<T extends object>(): [(T & { readonly serial: number }) | null, (value: T | null) => void] {
  const [request, setRequest] = useState<(T & { readonly serial: number }) | null>(null);
  const serial = useRef(0);
  const ask = useCallback((value: T | null): void => {
    if (value === null) {
      setRequest(null);
      return;
    }
    serial.current += 1;
    setRequest({ ...value, serial: serial.current });
  }, []);
  return [request, ask];
}

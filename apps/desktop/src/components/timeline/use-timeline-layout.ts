/**
 * The timeline's viewport window and its narrow-screen preference ([timeline.md §4.6, §7](docs/architecture/timeline.md)).
 *
 * `usePrefersAgenda` opens the Agenda below 960 px in the Modern interface, where the canvas has no room. `useTimelineWindow`
 * keeps the drawn window in step with the scroller: only the cells, pins and ghosts inside it are mounted, so a 2,000-scene book
 * stays inside the DOM budget.
 */

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

import { isModern } from '../../app/interface.js';
import { drawWindow, mediaQuery, type Rect, type Viewport } from '../../app/timeline-model.js';
import { sameRect } from './timeline-geometry.js';

/** The step a scroll moves the drawn window by. */
export const SCROLL_STEP = 320;
/** What is drawn before the scroller has been measured. */
export const FIRST_VIEWPORT: Viewport = { x: 0, y: 0, w: 1200, h: 600 };

/** Modern opens on the Agenda below 960 px too (the narrow layout, #361): a phone's width has no room for the canvas. */
export function usePrefersAgenda(): boolean {
  // NARROW_QUERY (app/narrow-model.ts), written out so this chunk does not pull that module in.
  const query = mediaQuery(['forced-colors', 'active'], ['prefers-reduced-motion', 'reduce'], ...(isModern() ? [['max-width', '959px'] as const] : []));
  const [prefers, setPrefers] = useState(() => typeof window.matchMedia === 'function' && window.matchMedia(query).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const list = window.matchMedia(query);
    const onChange = (): void => setPrefers(list.matches);
    list.addEventListener('change', onChange);
    return () => list.removeEventListener('change', onChange);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return prefers;
}

/** The scroller's last measured viewport, the drawn window and the handler that re-measures both. */
export interface TimelineWindow {
  readonly viewportRef: RefObject<Viewport>;
  readonly win: Rect;
  readonly syncViewport: () => void;
}

/**
 * Tracks the scroller's position and size. The observer re-attaches when the Agenda closes (or the scroller changes), because the
 * element is unmounted while the Agenda shows.
 */
export function useTimelineWindow(scrollRef: RefObject<HTMLDivElement | null>, agenda: boolean): TimelineWindow {
  const viewportRef = useRef<Viewport>(FIRST_VIEWPORT);
  const [win, setWin] = useState<Rect>(() => drawWindow(FIRST_VIEWPORT, SCROLL_STEP));

  const syncViewport = useCallback((): void => {
    const el = scrollRef.current;
    if (el === null) return;
    const next: Viewport = { x: el.scrollLeft, y: el.scrollTop, w: el.clientWidth, h: el.clientHeight };
    viewportRef.current = next;
    const wanted = drawWindow(next, SCROLL_STEP);
    setWin((previous) => (sameRect(previous, wanted) ? previous : wanted));
  }, [scrollRef]);
  useEffect(() => {
    const el = scrollRef.current;
    if (el === null || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(syncViewport);
    observer.observe(el);
    syncViewport();
    return () => observer.disconnect();
  }, [syncViewport, agenda, scrollRef]);

  return { viewportRef, win, syncViewport };
}

/**
 * The narrow layout's view state (ui-modules §1): which panel is open over the centre, and the toolbar's overflow menu. A wide window
 * never reads it, and widening the window closes both.
 */

import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';

import { NARROW_QUERY, type NarrowPanel } from '../app/narrow-model.js';
import { railTabId } from './shell/ClassicShell.js';
import type { RailTab } from './shell/regions.js';
import { useNarrow } from './narrow.js';
import type { MenuAnchor } from './shared.js';

export interface NarrowPanels {
  readonly narrow: boolean;
  /** The panel shown over the centre: none on a wide window, or while focus mode hides the rails. */
  readonly openPanel: NarrowPanel | null;
  readonly setPanel: (panel: NarrowPanel | null) => void;
  readonly overflow: MenuAnchor | null;
  readonly openOverflow: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  readonly closeOverflow: () => void;
}

export function useNarrowPanels(railsHidden: boolean, rail: RailTab): NarrowPanels {
  const narrow = useNarrow();
  const [panel, setPanel] = useState<NarrowPanel | null>(null);
  const [overflow, setOverflow] = useState<MenuAnchor | null>(null);
  useEffect(() => {
    const query = window.matchMedia(NARROW_QUERY);
    const reset = (): void => {
      if (query.matches) return;
      setPanel(null);
      setOverflow(null);
    };
    query.addEventListener('change', reset);
    return () => query.removeEventListener('change', reset);
  }, []);
  const openPanel = narrow && !railsHidden ? panel : null;

  // Focus goes into a panel as it opens and back to its button as it closes, unless the writer's focus has already gone somewhere else
  // (the editor, after a document was chosen). The toolbar and the centre are inert while a panel is open, so focus cannot wander behind it.
  const shownPanel = useRef<NarrowPanel | null>(null);
  useEffect(() => {
    const before = shownPanel.current;
    shownPanel.current = openPanel;
    if (openPanel === 'rail') document.getElementById(railTabId(rail))?.focus();
    else if (openPanel === 'inspector') document.getElementById('narrow-close-inspector')?.focus();
    // Modern's agent sheet moves focus in and back itself (the companion window, to and from Ask).
    else if (openPanel === 'agent') return;
    else if (before !== null && before !== 'agent') {
      const active = document.activeElement;
      const left = document.getElementById(before === 'rail' ? 'narrow-rail' : 'narrow-sheet');
      if (active === null || active === document.body || left?.contains(active)) document.getElementById(`narrow-toggle-${before}`)?.focus();
    }
  }, [openPanel, rail]);

  const openOverflow = (event: ReactMouseEvent<HTMLButtonElement>): void => {
    const box = event.currentTarget.getBoundingClientRect();
    setOverflow({ x: Math.max(8, box.right - 240), y: box.bottom + 4 });
  };
  return { narrow, openPanel, setPanel, overflow, openOverflow, closeOverflow: () => setOverflow(null) };
}

/**
 * Menus — the context menu and the status/label pickers: `MenuItem` describes an entry, `placeMenu`
 * puts an open menu at its anchor inside the overlay band, and `Menu` is the positioned list whose
 * arrow keys move, Enter or Space chooses, Escape or a click outside closes, and a mnemonic key picks
 * an entry (ui-modules §2.5). Exported through `shared.tsx`.
 */

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';

import { Trans } from '@lingui/react/macro';

import { isImeEnter, layoutLetter } from '../../app/keymap.js';
import { accessibleText } from '../../i18n/accessible-text.js';

/* ------------------------------------------------------------------ *
 * Menus — the context menu and the status/label pickers.
 * ------------------------------------------------------------------ */

export interface MenuItem {
  readonly key: string;
  readonly label: string;
  readonly onSelect: () => void;
  readonly disabled?: boolean;
  /** Set for a radio-style choice (a picker): the item that is currently chosen. */
  readonly checked?: boolean;
  readonly danger?: boolean;
  /** A rule above this item, for grouping. */
  readonly separatorBefore?: boolean;
  /** One character that chooses this item while the menu is open, shown at its end. */
  readonly shortcut?: string;
  /** A key chord that does the same outside the menu, shown beside the item. Display only: the menu does not act on it. */
  readonly chord?: string;
}

export interface MenuAnchor {
  readonly x: number;
  readonly y: number;
}

/**
 * The band an overlay stays in, in viewport px: in Modern, below the top ornament and above the bottom one (`--overlay-top` and
 * `--overlay-bottom`, registered lengths in tokens/modern.css); in Classic, which has neither, the window less a 4 px margin at the top.
 */
export function overlayBand(element: Element): { top: number; bottom: number } {
  const style = getComputedStyle(element);
  const edge = (name: string): number => Number.parseFloat(style.getPropertyValue(name)) || 0;
  return { top: Math.max(4, edge('--overlay-top')), bottom: window.innerHeight - edge('--overlay-bottom') };
}

/**
 * Puts an open menu at its anchor, kept on screen inside the overlay band. Exported so a test can call it twice and see the same place.
 */
export function placeMenu(menu: HTMLElement, anchor: MenuAnchor): void {
  // Keep the menu on screen, inside the overlay band: open upward when it would run past its foot, and shift it in from the
  // right edge. A fixed menu is not scrolled into view by anything else. It is placed by the viewport: a filtered ancestor (Modern's
  // glass sidebar) is the containing block of a fixed box, so its offset is taken back. The menu goes back to its anchor before it
  // is measured, so an effect that runs again (React's strict mode, a re-placed anchor) reads that offset, not its own last move.
  menu.style.top = `${anchor.y}px`;
  menu.style.left = `${anchor.x}px`;
  const rect = menu.getBoundingClientRect();
  const band = overlayBand(menu);
  const top = anchor.y + rect.height > band.bottom ? anchor.y - rect.height - 36 : anchor.y;
  const left = anchor.x + rect.width > window.innerWidth ? Math.max(4, window.innerWidth - rect.width - 8) : anchor.x;
  menu.style.top = `${Math.max(band.top, top) - rect.top + anchor.y}px`;
  menu.style.left = `${left - rect.left + anchor.x}px`;
}

/**
 * A positioned list of actions. Arrow keys move, Enter or Space chooses, Escape or a
 * click outside closes. It takes focus on open, so the keyboard works without a click.
 */
export function Menu({
  label,
  anchor,
  items,
  onClose,
}: {
  label: string;
  anchor: MenuAnchor;
  items: readonly MenuItem[];
  onClose: () => void;
}): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  const enabled = items.filter((item) => !item.disabled);
  // The close callback is read through a ref so a parent that re-renders does not
  // re-run the focus-on-open effect and pull focus back to the first item.
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });
  // The control that opened the menu takes focus back when the menu closes, so the keyboard is where it was (ExportDialog
  // does the same). It is read on the first render, before the focus-on-open effect moves focus into the menu.
  const [opener] = useState<Element | null>(() => document.activeElement);
  useEffect(
    () => () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    },
    [opener],
  );

  useEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    placeMenu(menu, { x: anchor.x, y: anchor.y });
    // Focus the first item that can be chosen. A menu whose only entry is disabled takes
    // focus itself, so Escape still reaches it.
    const first = menu.querySelector<HTMLElement>('[role="menuitem"]:not([disabled]),[role="menuitemradio"]:not([disabled])');
    if (first) first.focus();
    else menu.focus();
    // Escape closes the menu wherever focus is, including on the control that opened it.
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof Element && event.target.closest('dialog[open]') !== menu.closest('dialog[open]')) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        closeRef.current();
      }
    };
    const onPointer = (event: PointerEvent) => {
      if (!menu.contains(event.target as Node)) closeRef.current();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer, true);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer, true);
    };
  }, [anchor.x, anchor.y]);

  const move = (current: HTMLElement, step: number) => {
    const nodes = Array.from(
      ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"],[role="menuitemradio"]') ?? [],
    ).filter((node) => !node.hasAttribute('disabled'));
    if (nodes.length === 0) return;
    const at = nodes.indexOf(current);
    const next = nodes[(at + step + nodes.length) % nodes.length];
    next?.focus();
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    // An item's own key chooses it, as a click does, read through the app's one layout rule so a layout that prints
    // another script's letter or digit still reaches the item's (ui-modules §2.5): Arabic-Indic ٣ is the physical
    // Digit3, and chooses the third entry as `3` does. A key with a modifier, and a key an input method is composing,
    // is not a mnemonic.
    const mnemonic =
      event.ctrlKey || event.metaKey || event.altKey || isImeEnter(event.nativeEvent)
        ? undefined
        : layoutLetter(event.key, event.code);
    const keyed =
      mnemonic === undefined
        ? undefined
        : enabled.find((item) => item.shortcut !== undefined && item.shortcut.toLowerCase() === mnemonic);
    if (keyed !== undefined) {
      event.preventDefault();
      onClose();
      keyed.onSelect();
      return;
    }
    const keys: Partial<Record<string, () => void>> = {
      Escape: onClose,
      ArrowDown: () => move(target, 1),
      ArrowUp: () => move(target, -1),
      Tab: onClose,
    };
    const handler = keys[event.key];
    if (handler === undefined) return;
    event.preventDefault();
    handler();
  };

  return (
    <div
      ref={ref}
      role="menu"
      tabIndex={-1}
      aria-label={accessibleText(label)}
      className="menu"
      style={{ left: anchor.x, top: anchor.y }}
      onKeyDown={onKeyDown}
    >
      {items.map((item) => (
        <div key={item.key} className="menu-entry">
          {item.separatorBefore ? <div role="separator" className="menu-rule" /> : null}
          <button
            type="button"
            role={item.checked === undefined ? 'menuitem' : 'menuitemradio'}
            aria-checked={item.checked}
            disabled={item.disabled}
            aria-keyshortcuts={item.shortcut}
            className={`menu-item${item.danger ? ' is-danger' : ''}${item.checked ? ' is-checked' : ''}`}
            onClick={() => {
              onClose();
              item.onSelect();
            }}
          >
            {item.label}
            {item.shortcut === undefined ? null : (
              <span className="menu-key" aria-hidden="true">
                {item.shortcut}
              </span>
            )}
            {item.chord === undefined ? null : (
              <span className="menu-key menu-chord" aria-hidden="true">
                {item.chord}
              </span>
            )}
          </button>
        </div>
      ))}
      {enabled.length === 0 ? (
        <p className="menu-empty">
          <Trans>Nothing to choose.</Trans>
        </p>
      ) : null}
    </div>
  );
}

/**
 * Modern's **+ New** (modern-interface.md §7.8, #477): the one primary capsule of the top ornament and its glass menu. The menu lists
 * app/new-menu.ts's kinds under **Write** and **Script and story**, each with one short line, and says in its last line where they go
 * (`Goes into Chapter 3`, or that a chapter is made first). Choosing one makes it there and opens it.
 *
 * Keys: as **⋯** (APG menu button): ArrowDown on the button opens it, the arrow keys, Home and End move, Enter or Space chooses,
 * Escape or Tab closes and focus returns to **+ New**. Ctrl+Shift+N (Cmd+Shift+N) opens it too; the palette creates each kind directly.
 */
/* lingui-set comment="Modern interface, the + New menu in the top ornament." */

import { t } from '@lingui/core/macro';
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';

import { DESKTOP_VIEW_KINDS, newGroups, type NewKind } from '../../../app/new-menu.js';
import { isImeEnter, keyFacts, resolveKey, shortcutLabel } from '../../../app/keymap.js';
import type { ShellCreate } from '../regions.js';
import { GlassPopover, menuItems, onMenuKey } from './glass-popover.js';
import { Icon } from './icons.js';
import type { MenuState } from './menu-model.js';
import { useGlassMenu } from './use-menu-phase.js';

/**
 * **+ New** and its popover, returned apart: the button goes in the top ornament's toolbar, the popover beside the toolbar as **⋯**'s
 * does. Inside the toolbar the glass's backdrop filter would be the popover's containing block (it was placed from the ornament's
 * edge, not the window's, and ran off the right side) and its menu items would join the toolbar's roving tab stops.
 */
export function useNewMenu({ create, narrow }: { create: ShellCreate; narrow: boolean }): { button: ReactNode; popover: ReactNode } {
  const button = useRef<HTMLButtonElement>(null);
  const menu = useGlassMenu('modern-new-menu');
  const { open, close } = menu;
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const inTextField = event.target instanceof HTMLElement && (event.target.isContentEditable || /^(INPUT|TEXTAREA)$/.test(event.target.tagName));
      if (resolveKey({ ...keyFacts(event), composing: isImeEnter(event) }, { inTextField, inBinder: false, shell: 'modern' }) !== 'new-menu') return;
      // Every dialog is opened with showModal(), so an open one is modal: leave its focus and its view alone (as the palette does).
      if (Array.from(document.getElementsByTagName('dialog')).some((dialog) => dialog.open)) return;
      event.preventDefault();
      open();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  const chord = shortcutLabel('new-menu');
  return {
    button: (
      <button ref={button} {...menu.buttonProps} type="button" className="modern-capsule modern-new" title={t`New (${{ shortcut: chord }})`} data-testid="new-menu">
        <Icon name="plus" />
        <span className="modern-label">{t`New`}</span>
      </button>
    ),
    popover:
      menu.phase === 'closed' ? null : (
        <GlassPopover key={menu.opening} opener={button} {...menu.popoverProps} prefer="below" align="end" testId="modern-new-popover">
          <NewMenu
            create={create}
            narrow={narrow}
            phase={menu.phase}
            onChoose={(kind) => {
              close();
              create.make(kind);
            }}
            onClose={close}
          />
        </GlassPopover>
      ),
  };
}

function NewMenu({
  create,
  narrow,
  phase,
  onChoose,
  onClose,
}: {
  create: ShellCreate;
  narrow: boolean;
  phase: MenuState['kind'];
  onChoose: (kind: NewKind) => void;
  onClose: () => void;
}): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  const groups = newGroups(create.order);
  useLayoutEffect(() => {
    menuItems(ref.current)[0]?.focus();
  }, []);
  const first = groups[0]?.entries[0]?.kind;
  return (
    <div ref={ref} id="modern-new-menu" role="menu" aria-label={t`New`} className="modern-menu modern-new-menu" data-state={phase} onKeyDown={(event) => onMenuKey(event, onClose)}>
      {groups.map((group, index) => (
        <div key={group.id} role="group" aria-labelledby={`modern-new-head-${group.id}`} className="modern-menu-section">
          {index === 0 ? null : <div role="separator" className="modern-menu-rule" />}
          <div id={`modern-new-head-${group.id}`} className="modern-menu-heading" role="presentation">
            {group.head}
          </div>
          {group.entries.map((entry) => (
            <button
              key={entry.kind}
              type="button"
              role="menuitem"
              className="modern-menu-item modern-new-item"
              tabIndex={entry.kind === first ? 0 : -1}
              data-testid={entry.testId}
              onClick={() => onChoose(entry.kind)}
            >
              <span className="modern-new-text">
                <span className="modern-menu-label">{entry.label}</span>
                <span className="modern-new-detail">
                  {narrow && DESKTOP_VIEW_KINDS.includes(entry.kind) ? t`${{ detail: entry.detail }} · opens on desktop` : entry.detail}
                </span>
              </span>
            </button>
          ))}
        </div>
      ))}
      <p className="modern-new-target" data-testid="new-target">
        {create.target === null ? t`Goes into a new chapter` : t`Goes into ${{ chapter: create.target }}`}
      </p>
    </div>
  );
}

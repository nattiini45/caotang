/**
 * A document window's tab strip (window-manager.md §3.3 rule 1a, W-3): UI SDK `tabs` for the tablist, its keys and its panels, with the
 * window's own pointer drag on top. A tab dragged within its strip reorders; dropped on another window's strip it joins that window at
 * the drop index; dropped anywhere else it opens a document window of its own at the drop point. Middle-click or Delete closes a tab,
 * and the strip's context menu moves the tab to a new window by keyboard as well as by pointer.
 */
/* lingui-set comment="Windowed desktop: a document window's tabs. title is a scene's title." */

import { t } from '@lingui/core/macro';
import { Menu, MenuContent, MenuContextTrigger, MenuItem } from '@ui-sdk/react/menu';
import { Tabs, TabsList, TabsPanel, TabsTab } from '@ui-sdk/react/tabs';
import { tabDropIndex, type Direction, type NodeId } from '@caotang/windows';
import { useRef, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';

/** How far a pointer travels before a press on a tab becomes a drag. */
const DRAG_START = 6;

/** Where a dragged tab was let go: on a strip (its window and the index it lands at) or on the open desktop (the pointer, client px). */
export type TabDrop = { node: NodeId; target: string; index: number } | { node: NodeId; at: { x: number; y: number } };

export interface TabInfo {
  readonly node: NodeId;
  readonly title: string;
}

interface Drag {
  node: NodeId;
  startX: number;
  startY: number;
  moved: boolean;
  tab: HTMLElement;
}

export function TabStrip({
  windowId,
  tabs,
  active,
  dir,
  onActivate,
  onClose,
  onDetach,
  onDrop,
  children,
}: {
  windowId: string;
  tabs: readonly TabInfo[];
  active: NodeId;
  dir: () => Direction;
  onActivate: (node: NodeId) => void;
  onClose: (node: NodeId) => void;
  onDetach: (node: NodeId) => void;
  onDrop: (drop: TabDrop) => void;
  /** The active tab's body; the other tabs mount nothing (rule 1a). */
  children: ReactNode;
}): ReactNode {
  const drag = useRef<Drag | null>(null);
  const justDragged = useRef(false);
  const menuFor = useRef<NodeId>(active);

  const begin = (event: ReactPointerEvent<HTMLElement>, node: NodeId): void => {
    if (event.button === 1) {
      event.preventDefault();
      return;
    }
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { node, startX: event.clientX, startY: event.clientY, moved: false, tab: event.currentTarget };
  };
  const move = (event: ReactPointerEvent<HTMLElement>): void => {
    const d = drag.current;
    if (d === null) return;
    if (!d.moved && Math.hypot(event.clientX - d.startX, event.clientY - d.startY) < DRAG_START) return;
    d.moved = true;
    d.tab.dataset['dragging'] = '';
    d.tab.style.setProperty('--wm-tab-dx', `${event.clientX - d.startX}px`);
    d.tab.style.setProperty('--wm-tab-dy', `${event.clientY - d.startY}px`);
  };
  const end = (event: ReactPointerEvent<HTMLElement>, cancelled: boolean): void => {
    const d = drag.current;
    drag.current = null;
    if (d === null || !d.moved) return;
    delete d.tab.dataset['dragging'];
    d.tab.style.removeProperty('--wm-tab-dx');
    d.tab.style.removeProperty('--wm-tab-dy');
    justDragged.current = true;
    if (cancelled) return;
    const strip = document
      .elementsFromPoint(event.clientX, event.clientY)
      .map((el) => el.closest<HTMLElement>('[data-wm-tabstrip]'))
      .find((el) => el !== null);
    if (strip === undefined || strip === null) {
      onDrop({ node: d.node, at: { x: event.clientX, y: event.clientY } });
      return;
    }
    const middles = [...strip.querySelectorAll<HTMLElement>('[data-wm-tab]')]
      .filter((el) => el.dataset['wmTab'] !== d.node)
      .map((el) => {
        const box = el.getBoundingClientRect();
        return box.left + box.width / 2;
      });
    onDrop({ node: d.node, target: strip.dataset['wmTabstrip'] ?? '', index: tabDropIndex(middles, event.clientX, dir()) });
  };

  return (
    <Tabs
      className="wm-tabs"
      value={active}
      onValueChange={(value) => {
        if (value !== null && value !== active) onActivate(value);
      }}
    >
      <Menu
        onAction={(value) => {
          const node = menuFor.current;
          if (value === 'detach') onDetach(node);
          else if (value === 'close') onClose(node);
        }}
      >
        <MenuContextTrigger
          className="wm-tabstrip"
          data-wm-tabstrip={windowId}
          onContextMenuCapture={(event) => {
            const tab = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-wm-tab]') : null;
            menuFor.current = tab?.dataset['wmTab'] ?? active;
          }}
          onKeyDownCapture={(event) => {
            if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
              const tab = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-wm-tab]') : null;
              menuFor.current = tab?.dataset['wmTab'] ?? active;
            }
          }}
        >
          <TabsList className="wm-tablist" aria-label={t`Open documents`}>
            {tabs.map(({ node, title }) => (
              <TabsTab
                key={node}
                value={node}
                className="wm-tab"
                data-wm-tab={node}
                aria-keyshortcuts="Delete"
                title={title}
                onPointerDown={(event: ReactPointerEvent<HTMLElement>) => begin(event, node)}
                onPointerMove={move}
                onPointerUp={(event: ReactPointerEvent<HTMLElement>) => end(event, false)}
                onPointerCancel={(event: ReactPointerEvent<HTMLElement>) => end(event, true)}
                onClickCapture={(event: ReactMouseEvent) => {
                  if (!justDragged.current) return;
                  justDragged.current = false;
                  event.preventDefault();
                  event.stopPropagation();
                }}
                onAuxClick={(event: ReactMouseEvent) => {
                  if (event.button === 1) onClose(node);
                }}
                onKeyDown={(event: ReactKeyboardEvent) => {
                  if (event.key === 'Delete') {
                    event.preventDefault();
                    onClose(node);
                  }
                }}
              >
                <span className="wm-tab-title">{title}</span>
                <span
                  className="wm-tab-close"
                  aria-hidden="true"
                  data-testid="wm-tab-close"
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    onClose(node);
                  }}
                />
              </TabsTab>
            ))}
          </TabsList>
        </MenuContextTrigger>
        <MenuContent className="modern-popover mat-thick wm-menu">
          <MenuItem value="detach">{t`Move to new window`}</MenuItem>
          <MenuItem value="close">{t`Close tab`}</MenuItem>
        </MenuContent>
      </Menu>
      {tabs.map(({ node }) =>
        node === active ? (
          <TabsPanel key={node} value={node} className="wm-tabpanel">
            {children}
          </TabsPanel>
        ) : null,
      )}
    </Tabs>
  );
}

/**
 * Where requests from outside the workspace's own controls land: the window's key chords, the native menu's commands, and the
 * screenplay Source tab's routes (screenplay.md §3).
 */
/* lingui-set comment="Interpolated values: backup, badge, count, descendants, documents, error, file, folder, folderName, kind, label, position, shortcut, title, words" */

import { useEffect, useLayoutEffect, useRef } from 'react';
import { t } from '@lingui/core/macro';

import { enclosingFolders, nodeById } from '../app/binder-model.js';
import { requestInspector } from '../app/inspector-request.js';
import type { NarrowPanel } from '../app/narrow-model.js';
import { onNativeCommand, takeNativeCommands } from '../app/native-os.js';
import type { ProjectSession } from '../app/session.js';
import type { SourceRoute } from '../media/element-menu.js';
import type { NativeCommand } from '../../../desktop-shell/src/os-contract.cjs';
import type { CenterMode } from './Binder.js';
import { liveSelection, selectNode, setExpanded } from './actions.js';
import type { Report } from './shared.js';
import type { RailTab } from './shell/regions.js';

/** One window keydown listener for the caller's life: it always calls the current handler, so it never re-subscribes. */
export function useWindowKeydown(handler: (event: KeyboardEvent) => void): void {
  const latest = useRef(handler);
  useEffect(() => {
    latest.current = handler;
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent): void => latest.current(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);
}

/**
 * One subscription to the native menu's commands for the caller's life, and the commands that arrived before it: opening a project
 * closes the screen that would have answered them, so the queue is read again here. The handler is read through a ref, updated in the
 * same commit as the DOM: a command that arrives once the writer can see a view must act on that view's state, not the render before it
 * (a passive effect runs after paint, so a menu chord in between read the previous rail, #492).
 */
export function useNativeCommands(handler: (command: NativeCommand) => void): void {
  const latest = useRef(handler);
  useLayoutEffect(() => {
    latest.current = handler;
  });
  useEffect(() => {
    void takeNativeCommands().then((commands) => {
      for (const command of commands) latest.current(command);
    });
    return onNativeCommand((command) => latest.current(command));
  }, []);
}

export interface SceneRouteContext {
  readonly session: ProjectSession;
  readonly report: Report;
  readonly narrow: boolean;
  /** Brings the rails back if focus mode hid them. */
  readonly showRails: () => void;
  /** Shows a rail tab and gives it the rail's request, with the rails back if focus mode hid them. */
  readonly revealRail: (tab: RailTab) => void;
  readonly setCenter: (mode: CenterMode) => void;
  readonly setPanel: (panel: NarrowPanel | null) => void;
}

/**
 * The Source tab's routes, one handler each, so a route added to `SourceRoute` without a handler does not compile. A hook, though it holds
 * no state, so that the workspace's handlers it is given are read as its arguments, not as values a call could change.
 */
export function useSceneRoutes(context: SceneRouteContext): Readonly<Record<SourceRoute, (sceneId: string) => void>> {
  const { session, report, narrow } = context;
  return {
    /**
     * The section route: the binder selects the folder the scene is in, its Fountain section, and focuses its row, as Left does in the
     * tree. The folders above it are opened so the row is on screen. A scene directly under the manuscript has no section, and the
     * status line says so.
     */
    section: (sceneId) => {
      const [section, ...above] = enclosingFolders(session.state, sceneId);
      if (section === undefined) {
        report({ text: t`This scene is in no folder, so it has no section. Make a folder in the binder and move the scene into it.`, tone: 'info' });
        return;
      }
      context.revealRail('binder');
      for (const folder of above) setExpanded(session, folder.id, true);
      selectNode(session, section.id);
      if (!narrow) context.setCenter('corkboard');
      requestAnimationFrame(() => {
        const row = document.querySelector<HTMLElement>(`.binder-tree [data-node-id="${CSS.escape(section.id)}"]`);
        if (row !== null) row.focus();
        // A missing row is a filter that hides it, unless the folder went in the frame since the key (an agent's delete).
        else {
          const title = section.title;
          if (nodeById(session.state, section.id) === undefined) report({ text: t`"${title}" is no longer in the binder.`, tone: 'info' });
          else report({ text: t`The binder filter hides "${title}". Clear the filter to see it.`, tone: 'info' });
        }
      });
    },
    /**
     * The synopsis route: the scene's synopsis field in the inspector takes the focus, as the binder's Edit synopsis does. The field
     * edits the manifest's synopsis, which is the one truth (§2.2), never a `=` line in the text.
     */
    synopsis: (sceneId) => {
      context.showRails();
      if (liveSelection(session.state, session.view.selection) !== sceneId) selectNode(session, sceneId);
      if (narrow) context.setPanel('inspector');
      requestInspector('synopsis');
      // Unlike the binder's Edit synopsis, a miss is said: the chord was pressed in the text, and nothing else would show it failed.
      requestAnimationFrame(() => {
        const field = document.querySelector<HTMLElement>('#inspector-synopsis');
        if (field !== null) field.focus();
        else report({ text: t`The scene’s synopsis is not showing, so the chord could not open it.`, tone: 'info' });
      });
    },
  };
}

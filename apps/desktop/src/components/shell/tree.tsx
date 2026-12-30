/**
 * The one workspace tree (modern-interface.md §4.1, #698): the frame, the stage, the rail's `nav` and the centre's `main`, drawn once
 * for both shells from the arrangement the chosen shell hands in.
 *
 * Every host is at a fixed, keyed place, so a live switch (Settings › Appearance › Interface) re-renders the tree and never remounts
 * the regions inside it: the binder and its footer, the rail's panels, the editor and the centre views keep their state, their undo
 * history and their scroll. What a switch changes is each host's classes, ids and handlers — the arrangement's — and the shell's own
 * chrome around them. Classic's hosts gain transparent wrappers (`display: contents`, styles/shell.css), which take no box of their
 * own, so its grid and flex layout is the one it had.
 *
 * A shell's chrome is keyed too, so the hosts keep their place in the child list whatever a shell puts before, between and after
 * them. The dialogs `Workspace` renders come after the stage, as they always did, so they stay mounted across a switch as well.
 */

import { Fragment, useSyncExternalStore, type ReactNode } from 'react';

import { DocumentModeScope } from '../DocumentModes.js';
import { shellArrangementVersion, subscribeShellArrangement, type CentreArrangement, type RailArrangement, type ShellArrangementProvider } from './arrangement.js';
import { railTabId } from './ClassicShell.js';
import { CenterViews, LazyRegion } from './center-views.js';
import type { ShellRegions } from './regions.js';

export function ShellTree({
  regions,
  shell,
  arrangement,
  children,
}: {
  regions: ShellRegions;
  /** The interface the workspace lays out now (app/interface.ts), which the frame publishes as `data-state`. */
  shell: 'classic' | 'modern';
  arrangement: ShellArrangementProvider;
  children?: ReactNode;
}): ReactNode {
  // A shell's own state (the sidebar, the window's size, Scene info, the pin) changes outside the regions' props.
  useSyncExternalStore(subscribeShellArrangement, shellArrangementVersion);
  const drawn = arrangement(regions);
  return (
    <div className={drawn.frameClassName} data-testid="shell" data-state={shell}>
      <DocumentModeScope separate={shell === 'modern'}>
        <div key="stage" {...drawn.stage}>
          <Fragment key="wallpaper">{drawn.wallpaper}</Fragment>
          <Fragment key="before">{drawn.before}</Fragment>
          {drawn.windowed === null ? (
            <>
              <RailHost key="rail" regions={regions} rail={drawn.rail} />
              <Fragment key="after-rail">{drawn.afterRail}</Fragment>
              <CentreHost key="centre" regions={regions} centre={drawn.centre} />
              <Fragment key="after">{drawn.after}</Fragment>
            </>
          ) : (
            <Fragment key="windowed">{drawn.windowed}</Fragment>
          )}
        </div>
      </DocumentModeScope>
      {children}
    </div>
  );
}

/**
 * The rail, as one `nav`: the shell's chrome, the box the tabs and the panel sit in, and the tabpanel itself, whose children are the
 * regions `Workspace` built. Modern's sidebar (`#modern-sidebar`) and Classic's rail are the same `nav` and the same panel.
 */
function RailHost({ regions, rail }: { regions: ShellRegions; rail: RailArrangement }): ReactNode {
  const { panel, footer } = rail;
  return (
    <nav {...rail.nav}>
      <Fragment key="chrome">{rail.chrome}</Fragment>
      <div key="body" {...rail.body}>
        <Fragment key="tabs">{rail.tabs}</Fragment>
        <div key="panel" role="tabpanel" id="rail-panel" aria-labelledby={railTabId(panel.tab)} className={panel.className === '' ? 'rail-panel' : `rail-panel ${panel.className}`}>
          {panel.tab === 'binder' ? (
            <>
              <Fragment key="binder">{regions.binder}</Fragment>
              <div key="footer" {...footer.host}>
                <Fragment key="footer-chrome">{footer.chrome}</Fragment>
                <div key="footer-body" {...footer.body}>
                  {regions.binderFooter}
                </div>
              </div>
            </>
          ) : (
            <LazyRegion name={panel.tab} regions={regions} />
          )}
        </div>
      </div>
    </nav>
  );
}

/**
 * The centre, as one `main` inside the shell's page area: the shell's chrome, the banners, a media node's view, the editor (kept
 * mounted, as it always was), the centre view beside it and the agent drawer. Modern's page (`#modern-page`) and Classic's centre are
 * the same `main`.
 */
function CentreHost({ regions, centre }: { regions: ShellRegions; centre: CentreArrangement }): ReactNode {
  return (
    <div key="area" {...centre.area}>
      <main key="main" {...centre.main}>
        <Fragment key="chrome">{centre.chrome}</Fragment>
        <Fragment key="carried">{regions.carriedBanner}</Fragment>
        <Fragment key="storage">{centre.storageBanner ? regions.storageBanner : null}</Fragment>
        <Fragment key="media">{centre.media ? regions.media : null}</Fragment>
        <div key="editor" {...centre.editorHost}>
          {regions.editor}
        </div>
        <Fragment key="codex">{centre.codex}</Fragment>
        <Fragment key="views">
          <CenterViews regions={regions} center={centre.center} />
        </Fragment>
        <Fragment key="agent">{centre.agent}</Fragment>
      </main>
    </div>
  );
}

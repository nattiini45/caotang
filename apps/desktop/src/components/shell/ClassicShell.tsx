/**
 * The Classic shell — ui-modules §1, modern-interface.md §4.1 and §14. A toolbar on top; a left rail with the binder, codex,
 * activity, trace and findings tabs; the centre (the Editor / Corkboard switch, the storage banner, the editor or a media view, the
 * agent drawer); the inspector on the right; the status line. In the narrow layout the rail is a drawer, the inspector a bottom
 * sheet, and the toolbar's actions are in the More menu.
 *
 * It arranges the regions `Workspace` built and renders the toolbar and the More menu from the shell actions; the state, the
 * handlers and the dialogs stay in `Workspace`. Since #698 it is an **arrangement** of the one workspace tree (shell/tree.tsx):
 * the toolbar, the tab list, the view switch, the narrow panel heads, the inspector and the status line are its chrome, drawn
 * around the rail and the centre every shell shares, so switching to Modern never remounts the regions inside them. Its hosts wear
 * transparent wrappers (`display: contents`, styles/shell.css) that take no box, so the layout is the one it always had.
 */
/* lingui-set comment="The workspace shell: its toolbar, panels and centre views. count is a number of open findings." */

import { plural, t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';

import { togglePanel } from '../../app/narrow-model.js';
import { classicMenu, classicToolbarSlot, type ShellAction } from '../../app/shell-actions.js';
import { inlineKey } from '../../i18n/direction.js';
import type { CenterMode } from '../Binder.js';
import { Menu } from '../shared.js';
import { noteArrangement, type ShellArrangement } from './arrangement.js';
import { LazyRegion } from './center-views.js';
import './classic-keyboard.css';
import { useVisualKeyboard } from './modern/use-visual-keyboard.js';
import type { RailTab, ShellRegions } from './regions.js';

/** The rail's tabs in the order the arrow keys walk them (WAI-ARIA tabs), with their names. */
const RAIL_TABS: readonly RailTab[] = ['binder', 'codex', 'activity', 'trace', 'findings'];
const RAIL_LABELS: Readonly<Record<RailTab, () => string>> = {
  binder: () => t`Binder`,
  codex: () => t`Codex`,
  activity: () => t`Activity`,
  trace: () => t`Trace`,
  findings: () => t`Findings`,
};
/** The centre views, in the order the arrow keys walk the radio group, with their names. */
const CENTER_VIEWS: readonly CenterMode[] = ['editor', 'corkboard', 'timeline', 'pictures', 'sources'];
const CENTER_LABELS: Readonly<Record<CenterMode, () => string>> = {
  editor: () => t`Editor`,
  corkboard: () => t`Corkboard`,
  timeline: () => t`Timeline`,
  pictures: () => t`Pictures`,
  sources: () => t`Sources`,
};

/** The id of a rail tab, which its tabpanel names itself by (`aria-labelledby`). */
export function railTabId(tab: RailTab): string {
  return `rail-tab-${tab}`;
}

/**
 * The item an arrow, Home or End key moves to from `current`, or `null` for any other key. Arrows wrap at both ends, as the
 * WAI-ARIA tab and radio patterns have them, and Home and End go to the first and last item. Left and right follow the reading
 * direction (`inlineKey`), so in a right-to-left interface the right arrow walks back.
 */
export function keyStep<T>(items: readonly T[], current: T, pressed: string): T | null {
  const at = items.indexOf(current);
  if (at === -1) return null;
  const next = at + 1;
  const previous = at - 1 + items.length;
  const steps: Readonly<Record<string, number>> = { ArrowRight: next, ArrowDown: next, ArrowLeft: previous, ArrowUp: previous, Home: 0, End: items.length - 1 };
  const step = steps[inlineKey(pressed)];
  return step === undefined ? null : (items[step % items.length] ?? null);
}

/** A tab list's or radio group's keys: the item {@link keyStep} reaches is chosen and takes focus, found by its element id. */
export function onStepKey<T>(event: ReactKeyboardEvent, items: readonly T[], current: T, choose: (next: T) => void, idOf: (item: T) => string): void {
  const next = keyStep(items, current, event.key);
  if (next === null) return;
  event.preventDefault();
  choose(next);
  document.getElementById(idOf(next))?.focus();
}

/** The class of Classic's workspace element (the frame the tree draws): the grid, and focus mode's single column. */
export function classicFrameClass(hideRails: boolean): string {
  return `workspace${hideRails ? ' is-focus' : ''}`;
}

/**
 * Classic's visual-keyboard watcher (mobile.md §6.5): the narrow layout's frame, `.workspace`, carries `data-visual-keyboard`
 * while a touch screen shows an on-screen keyboard and a field inside it has the focus, and classic-keyboard.css steps the toolbar
 * and the status line away. Mounted only in the narrow layout, as Modern's watcher is.
 */
function ClassicKeyboard(): null {
  useVisualKeyboard('.workspace');
  return null;
}

/**
 * Classic's arrangement of the shared tree: its toolbar before the rail, its tab list and view switch on the shared hosts, and its
 * inspector, scrim, More menu and status line after the centre. A plain function of the regions, so the tree calls it as it renders.
 */
export function classicArrangement(regions: ShellRegions): ShellArrangement {
  noteArrangement('classic');
  const { view, actions } = regions;
  const { rail, setRail, center, setCenter, hideRails, narrow, openPanel, setPanel, overflow } = view;

  const onPanelKey = (event: ReactKeyboardEvent<HTMLElement>): void => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    setPanel(null);
  };

  return {
    frameClassName: classicFrameClass(hideRails),
    stage: { className: 'shell-stage' },
    wallpaper: null,
    before: <ClassicToolbar regions={regions} />,
    afterRail: null,
    rail: {
      // Focus mode takes the rail away (ui-modules §5.2): the host stays in the tree, out of the box model, so its panels keep their
      // state. `hidden` says why; the style is what hides it, since `.rail` sets a display of its own that would beat the attribute.
      nav: {
        id: 'narrow-rail',
        className: `rail${narrow ? ' is-drawer' : ''}${openPanel === 'rail' ? ' is-open' : ''}`,
        'aria-label': t`Project panels`,
        onKeyDown: narrow ? onPanelKey : undefined,
        hidden: hideRails || undefined,
        style: hideRails ? { display: 'none' } : undefined,
      },
      body: { className: 'shell-rail-body' },
      chrome: narrow ? (
        <div className="panel-head">
          <span className="panel-title">
            <Trans>Project panels</Trans>
          </span>
          <button type="button" className="button" aria-label={t`Close panels`} onClick={() => setPanel(null)}>
            <Trans>Close</Trans>
          </button>
        </div>
      ) : null,
      tabs: <RailTabList tabs={RAIL_TABS} current={rail} findingsBadge={regions.findingsBadge} onSelect={setRail} />,
      panel: { className: '', tab: rail },
      footer: { host: { className: 'shell-binder-footer' }, chrome: null, body: { className: 'shell-binder-footer-body' } },
    },
    centre: {
      area: { className: 'shell-page-area' },
      main: { className: 'center', inert: openPanel !== null },
      chrome: (
        <div
          role="radiogroup"
          aria-label={t`Centre view`}
          className="center-switch"
          onKeyDown={(event) => onStepKey(event, CENTER_VIEWS, center, setCenter, (mode) => `center-${mode}`)}
        >
          {CENTER_VIEWS.map((mode) => (
            <button
              key={mode}
              type="button"
              id={`center-${mode}`}
              role="radio"
              aria-checked={center === mode}
              tabIndex={center === mode ? 0 : -1}
              className="segmented-item"
              onClick={() => setCenter(mode)}
            >
              {CENTER_LABELS[mode]()}
            </button>
          ))}
        </div>
      ),
      storageBanner: true,
      media: true,
      editorHost: { className: 'shell-editor-host' },
      codex: null,
      center,
      agent: hideRails ? null : <LazyRegion name="agent" regions={regions} />,
    },
    after: (
      <>
        {narrow ? <ClassicKeyboard /> : null}
        {hideRails ? null : narrow ? (
          <div id="narrow-sheet" className={`sheet${openPanel === 'inspector' ? ' is-open' : ''}`} onKeyDown={onPanelKey}>
            <div className="panel-head">
              <span className="panel-title">
                <Trans>Inspector</Trans>
              </span>
              <button type="button" id="narrow-close-inspector" className="button" aria-label={t`Close inspector`} onClick={() => setPanel(null)}>
                <Trans>Close</Trans>
              </button>
            </div>
            {regions.inspector}
          </div>
        ) : (
          regions.inspector
        )}
        {openPanel === null ? null : <div className="scrim" data-testid="panel-scrim" aria-hidden="true" onClick={() => setPanel(null)} />}
        {overflow === null ? null : <Menu label={t`More`} anchor={overflow} items={classicMenu(actions)} onClose={view.closeOverflow} />}

        {regions.status === null ? null : <div className="workspace-status">{regions.status}</div>}
      </>
    ),
    windowed: null,
  };
}

/** Classic's toolbar: the project at the start, the actions at the end, and in the narrow layout the two panel buttons and **More**. */
function ClassicToolbar({ regions }: { regions: ShellRegions }): ReactNode {
  const { view, actions } = regions;
  const { hideRails, narrow, openPanel, setPanel, overflow } = view;
  const [details] = classicToolbarSlot(actions, 'title');

  return (
    <header className="toolbar" inert={openPanel !== null}>
      <div className="toolbar-start">
        {narrow ? (
          hideRails ? null : (
            <button
              type="button"
              id="narrow-toggle-rail"
              className="button"
              aria-expanded={openPanel === 'rail'}
              aria-controls="narrow-rail"
              onClick={() => setPanel(togglePanel(openPanel, 'rail'))}
            >
              <Trans>Binder</Trans>
            </button>
          )
        ) : (
          classicToolbarSlot(actions, 'start').map((action) => <ToolbarButton key={action.id} action={action} quiet />)
        )}
        {narrow ? (
          // The save state sits under the name: a toolbar of three buttons has no room for a sentence beside them.
          <div className="toolbar-title">
            <h1 className="project-name">{regions.projectName}</h1>
            {regions.saveState}
          </div>
        ) : details === undefined ? (
          <h1 className="project-name">{regions.projectName}</h1>
        ) : (
          <h1 className="project-name">
            {/* The name opens the project panel, where the title, author, language, ISBN and cover are set. */}
            <button type="button" className="project-name-button" title={details.hint} onClick={details.run}>
              {regions.projectName}
            </button>
          </h1>
        )}
      </div>
      {narrow ? (
        // Narrow: the rail and the inspector open from here, and every other control is in the overflow menu (ui-modules §1).
        <div className="toolbar-end">
          {hideRails ? null : (
            <button
              type="button"
              id="narrow-toggle-inspector"
              className="button"
              aria-expanded={openPanel === 'inspector'}
              aria-controls="narrow-sheet"
              onClick={() => setPanel(togglePanel(openPanel, 'inspector'))}
            >
              <Trans>Inspector</Trans>
            </button>
          )}
          <button type="button" className="button" aria-haspopup="menu" aria-expanded={overflow !== null} onClick={view.openOverflow}>
            <Trans>More</Trans>
          </button>
        </div>
      ) : (
        <div className="toolbar-end">
          {classicToolbarSlot(actions, 'end').map((action) => (
            <ToolbarButton key={action.id} action={action} />
          ))}
          {regions.saveState}
        </div>
      )}
    </header>
  );
}

/**
 * One shell action as a Classic toolbar button: its toolbar words, its hint as the title, and its pressed state when it is a toggle.
 * Projects is the quiet button at the start; the rest sit at the end.
 */
function ToolbarButton({ action, quiet = false }: { action: ShellAction; quiet?: boolean }): ReactNode {
  return (
    <button
      type="button"
      className={quiet ? 'button is-quiet' : 'button'}
      disabled={action.disabled}
      aria-pressed={action.pressed}
      aria-label={action.ariaLabel}
      title={action.hint}
      data-testid={action.testId}
      onClick={action.run}
    >
      {action.toolbarLabel ?? action.label}
    </button>
  );
}

/**
 * The rail's tab list, which Modern's sidebar and its narrow drawer show over the same panels. Roving tabindex: the selected tab is
 * the one Tab reaches, and the arrow keys move between the rest. The tabpanel names itself by the current tab's id; Findings shows
 * the open count beside its name.
 */
export function RailTabList<T extends RailTab>({
  tabs,
  current,
  findingsBadge,
  onSelect,
  className = 'rail-tabs',
}: {
  tabs: readonly T[];
  current: T;
  findingsBadge: number;
  onSelect: (tab: T) => void;
  className?: string;
}): ReactNode {
  return (
    <div role="tablist" aria-label={t`Panels`} className={className} onKeyDown={(event) => onStepKey(event, tabs, current, onSelect, railTabId)}>
      {tabs.map((tab) => {
        const badge = tab === 'findings' ? findingsBadge : 0;
        return (
          <button
            key={tab}
            type="button"
            role="tab"
            id={railTabId(tab)}
            aria-selected={current === tab}
            aria-controls="rail-panel"
            tabIndex={current === tab ? 0 : -1}
            className={`rail-tab${current === tab ? ' is-current' : ''}`}
            onClick={() => onSelect(tab)}
          >
            {RAIL_LABELS[tab]()}
            {badge > 0 ? (
              <span className="rail-badge" aria-label={t`${plural(badge, { one: '# open', other: '# open' })}`} data-testid={`${tab}-badge`}>
                {badge}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The project desktop's component-test wiring (window-manager.md): a project, regions with nothing in them but the project and
 * the view a case gives, and a 1,400 by 800 px desktop in jsdom over the app database a case gives. A file that uses it declares
 * `// @vitest-environment jsdom` and mocks `page-content.js` away itself (a mock is hoisted per file).
 */
import { createEmptyManifest, createProjectState, type ProjectState } from '@caotang/store';
import { afterEach, beforeEach, vi } from 'vitest';

import { setActiveAppDb, type AppDb } from '../src/app/app-db.js';
import type { ShellRegions } from '../src/components/shell/regions.js';
import { WindowedDesktop } from '../src/components/shell/windows/window-manager.js';
import { setupView } from './support/dom.js';
import { setupEnglish } from './support/i18n.js';

export const DESKTOP = { w: 1400, h: 800 };

export function projectNamed(name: string): ProjectState {
  return createProjectState(createEmptyManifest(name, new Date('2026-11-11T19:00:00Z'), { locale: 'en-US' }));
}

/** The regions a desktop reads: the project's search state, `view` over a closed agent on Binder and the editor, and `extra`. */
export function desktopRegions(state: ProjectState, view: object = {}, extra: object = {}): ShellRegions {
  return {
    actions: [], agentWindow: null, binder: null, binderFooter: null, inspector: null, projectName: state.manifest.project.name, saveState: null,
    ...extra,
    search: { state, activeDocId: null },
    view: { rail: 'binder', center: 'editor', agentOpen: false, setAgentOpen: () => undefined, ...view },
  } as unknown as ShellRegions;
}

export interface DesktopView {
  readonly host: HTMLDivElement;
  draw(regions: ShellRegions): Promise<void>;
  /** Unmounts the desktop before the case ends. */
  unmount(): Promise<void>;
  /** The window of a kind, or null. */
  win(kind: string): HTMLElement | null;
}

/** Before each case: English, the database `db()` gives, and a desktop of {@link DESKTOP}'s size, unmounted after it. */
export function setupDesktop(db: () => AppDb): DesktopView {
  setupEnglish();
  beforeEach(() => {
    setActiveAppDb(db());
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(DESKTOP.w);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(DESKTOP.h);
  });
  afterEach(() => {
    setActiveAppDb(null);
    vi.restoreAllMocks();
  });
  const view = setupView({ stubs: ['resizeObserver'] });
  return {
    get host() {
      return view.host;
    },
    draw: (regions) => view.render(<WindowedDesktop regions={regions} view={'write' as never} notices={null} palette={null} />),
    unmount: () => view.unmount(),
    win: (kind) => view.host.querySelector<HTMLElement>(`[data-testid="wm-window-${kind}"]`),
  };
}

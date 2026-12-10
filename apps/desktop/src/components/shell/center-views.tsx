/**
 * The lazy feature regions every shell shows, by name, each inside a loading boundary named for it (modern-interface.md §4.3): Classic's
 * rail and centre, Modern's sidebar and page, and the windowed desktop's windows all draw them from here, so a region is named the same
 * wherever it shows. In the entry bundle, so Classic and the lazy chunks share it.
 */
/* lingui-set comment="The workspace shell: its toolbar, panels and centre views. count is a number of open findings." */

import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import type { ReactNode } from 'react';

import type { CenterMode } from '../Binder.js';
import { LazyBoundary } from '../lazy-view.js';
import { OpenOnDesktop } from '../narrow.js';
import type { ShellRegions } from './regions.js';

/** What the loading boundary around each region says is loading. */
const BOUNDARY_LABELS = {
  codex: () => t`the codex`,
  findings: () => t`Findings`,
  activity: () => t`Activity`,
  trace: () => t`Trace`,
  corkboard: () => t`the corkboard`,
  pictures: () => t`the pictures`,
  sources: () => t`the sources`,
  timeline: () => t`the timeline`,
  agent: () => t`the agent`,
  agentWindow: () => t`the agent`,
  inspector: () => t`Scene info`,
} as const satisfies Partial<Record<keyof ShellRegions, () => string>>;

export type LazyRegionName = keyof typeof BOUNDARY_LABELS;

/** A region inside its loading boundary: `regions[name]`, or `children` for one of its own (a pinned window's codex). */
export function LazyRegion({ name, regions, children }: { name: LazyRegionName; regions?: ShellRegions; children?: ReactNode }): ReactNode {
  return <LazyBoundary label={BOUNDARY_LABELS[name]()}>{children ?? regions?.[name]}</LazyBoundary>;
}

/**
 * The centre view below Classic's switch and on Modern's page, beside the always-mounted editor: the corkboard (narrow, its "Open on
 * desktop"; neither over a media view), the pictures, the sources or the timeline. `null` shows none of them.
 */
export function CenterViews({ regions, center }: { regions: ShellRegions; center: CenterMode | null }): ReactNode {
  if (center === 'corkboard') {
    if (regions.media !== null) return null;
    if (!regions.view.narrow) return <LazyRegion name="corkboard" regions={regions} />;
    return (
      <OpenOnDesktop
        feature="corkboard"
        actions={
          <button type="button" className="button" onClick={() => regions.view.setCenter('editor')}>
            <Trans>Back to the editor</Trans>
          </button>
        }
      />
    );
  }
  return center === 'pictures' || center === 'sources' || center === 'timeline' ? <LazyRegion name={center} regions={regions} /> : null;
}

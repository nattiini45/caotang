/**
 * The centre content of Modern's page (modern-interface.md §6), shared by the page and by the windowed desktop's document window
 * (window-manager.md §3.1), so both show the same views the same way.
 */
/* lingui-set comment="Modern interface: the stage and the page." */

import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import type { ReactNode } from 'react';

import { LazyBoundary } from '../../lazy-view.js';
import { OpenOnDesktop } from '../../narrow.js';
import type { ShellRegions } from '../regions.js';
import type { ModernView } from './layout.js';

/**
 * The centre content on the page, as Classic's centre has it below its view switch: a media node's view, the editor (always mounted,
 * so its undo history and its place survive a view change), the corkboard, the pictures or the timeline. The agent drawer stays at
 * the page's foot until the companion slot (#309) takes it.
 */
export function PageContent({ regions, view, agentOnPage }: { regions: ShellRegions; view: ModernView; agentOnPage: boolean }): ReactNode {
  const { setCenter, narrow, hideRails } = regions.view;
  // In Codex the centre is still whatever it was; the page shows the codex instead, with the editor kept mounted but hidden.
  const center = view === 'codex' ? null : regions.view.center;
  return (
    <>
      {regions.carriedBanner}
      {view === 'codex' ? null : regions.media}
      <div className="modern-editor-host" hidden={view === 'codex'}>
        {regions.editor}
      </div>
      {view === 'codex' ? (
        <div className="modern-codex-view">
          <LazyBoundary label={t`the codex`}>{regions.codex}</LazyBoundary>
        </div>
      ) : null}
      {center === 'corkboard' && regions.media === null && narrow ? (
        <OpenOnDesktop
          feature="corkboard"
          actions={
            <button type="button" className="button" onClick={() => setCenter('editor')}>
              <Trans>Back to the editor</Trans>
            </button>
          }
        />
      ) : null}
      {center === 'corkboard' && regions.media === null && !narrow ? <LazyBoundary label={t`the corkboard`}>{regions.corkboard}</LazyBoundary> : null}
      {center === 'pictures' ? <LazyBoundary label={t`the pictures`}>{regions.pictures}</LazyBoundary> : null}
      {center === 'sources' ? <LazyBoundary label={t`the sources`}>{regions.sources}</LazyBoundary> : null}
      {center === 'timeline' ? <LazyBoundary label={t`the timeline`}>{regions.timeline}</LazyBoundary> : null}
      {agentOnPage && !hideRails ? <LazyBoundary label={t`the agent`}>{regions.agent}</LazyBoundary> : null}
    </>
  );
}

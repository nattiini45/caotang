/**
 * The centre content of Modern's page (modern-interface.md §6), shared by the page and by the windowed desktop's document window
 * (window-manager.md §3.1), so both show the same views the same way.
 */

import type { ReactNode } from 'react';

import { CenterViews, LazyRegion } from '../center-views.js';
import type { ShellRegions } from '../regions.js';
import type { ModernView } from './layout.js';

/**
 * The centre content on the page, as Classic's centre has it below its view switch: a media node's view, the editor (always mounted,
 * so its undo history and its place survive a view change), then the centre view. In Codex the page shows the codex instead, with the
 * editor kept mounted but hidden. The agent drawer stays at the page's foot while the companion slot is empty.
 */
export function PageContent({ regions, view, agentOnPage }: { regions: ShellRegions; view: ModernView; agentOnPage: boolean }): ReactNode {
  const codex = view === 'codex';
  return (
    <>
      {regions.carriedBanner}
      {codex ? null : regions.media}
      <div className="modern-editor-host" hidden={codex}>
        {regions.editor}
      </div>
      {codex ? (
        <div className="modern-codex-view">
          <LazyRegion name="codex" regions={regions} />
        </div>
      ) : null}
      <CenterViews regions={regions} center={codex ? null : regions.view.center} />
      {agentOnPage && !regions.view.hideRails ? <LazyRegion name="agent" regions={regions} /> : null}
    </>
  );
}

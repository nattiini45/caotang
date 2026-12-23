/**
 * Owns the Home screen's "Bring a project in" section: the bundle file input and the folder
 * picker button (or the browser note where folders cannot be picked). Home.tsx supplies the
 * in-flight guard and the two lifecycle handlers the controls call.
 */
/* lingui-set comment="Interpolated values: action, documents, error, file, folder, name, project, title, words" */

import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useRef, type ReactNode } from 'react';

import type { HomeAction } from './action-texts.js';

export interface BringInSectionProps {
  readonly blocked: boolean;
  readonly native: boolean;
  readonly folderSupported: boolean;
  /** True while the given action is running for the given control, so its button shows the opening state. */
  readonly opening: (action: HomeAction, control: string) => boolean;
  /** True while an action is in flight or a demo is opening, when the file picker must not open. */
  readonly importBlocked: () => boolean;
  readonly onImportFile: (file: File) => void;
  readonly onOpenFolder: () => void;
}

export function BringInSection({ blocked, native, folderSupported, opening, importBlocked, onImportFile, onOpenFolder }: BringInSectionProps): ReactNode {
  const importInput = useRef<HTMLInputElement>(null);
  return (
    <section className="home-section" aria-labelledby="home-bring">
      <h2 id="home-bring"><Trans>Bring a project in</Trans></h2>
      <div className="bring-row">
        <button
          type="button"
          className={`button${opening('importingBundle', 'import') ? ' is-opening' : ''}`}
          disabled={blocked}
          aria-busy={opening('importingBundle', 'import') || undefined}
          onClick={() => {
            if (importBlocked()) return;
            importInput.current?.click();
          }}
        >
          <Trans>Import bundle (.caotang)</Trans>
        </button>
        <input
          ref={importInput}
          type="file"
          disabled={blocked}
          accept=".caotang,.zip,application/zip"
          className="visually-hidden"
          aria-label={t`Bundle file`}
          data-testid="bundle-input"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) onImportFile(file);
          }}
        />
        {native || folderSupported ? (
          <button type="button" data-testid="open-folder-button" className={`button${opening('openingFolder', 'folder-picker') ? ' is-opening' : ''}`} disabled={blocked} aria-busy={opening('openingFolder', 'folder-picker') || undefined} onClick={onOpenFolder}>
            <Trans>Open a folder…</Trans>
          </button>
        ) : (
          <p className="muted">
            <Trans>Opening and saving a project folder needs a Chromium-based browser. Bundles work everywhere.</Trans>
          </p>
        )}
      </div>
    </section>
  );
}

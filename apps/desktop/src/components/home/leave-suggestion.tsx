/**
 * Owns the Home screen's leave-suggestion banner (project-format §8): a project the writer left
 * with changes in no bundle is offered a bundle export here. Home.tsx owns the suggestion state
 * and passes the export and dismiss handlers.
 */
/* lingui-set comment="Interpolated values: action, documents, error, file, folder, name, project, title, words" */

import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { isolate } from '@caotang/i18n';
import type { ReactNode } from 'react';

import type { LeaveSuggestion as LeaveSuggestionRecord } from '../../app/lifecycle.js';

export interface LeaveSuggestionProps {
  readonly suggestion: LeaveSuggestionRecord;
  readonly blocked: boolean;
  readonly onExport: (projectId: string, name: string) => void;
  readonly onDismiss: () => void;
}

export function LeaveSuggestion({ suggestion, blocked, onExport, onDismiss }: LeaveSuggestionProps): ReactNode {
  return (
    <aside className="storage-banner" role="status" aria-label={t`Changes that are not in a bundle yet`} data-testid="leave-suggestion">
      <p>{t`“${{ name: isolate(suggestion.name) }}” has changes that are not in a bundle yet. A bundle is the copy that does not depend on this browser.`}</p>
      <div className="storage-banner-actions">
        <button
          type="button"
          className="button"
          disabled={blocked}
          onClick={() => onExport(suggestion.projectId, suggestion.name)}
        >
          <Trans>Export a bundle</Trans>
        </button>
        <button type="button" className="button is-quiet" onClick={() => onDismiss()}>
          <Trans>Dismiss</Trans>
        </button>
      </div>
    </aside>
  );
}

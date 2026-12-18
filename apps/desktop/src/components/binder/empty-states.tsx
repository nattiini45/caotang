/**
 * The binder's empty states (../Binder.tsx, ui-modules §0.3): when nothing matches the active filter, when the manuscript has
 * no chapters yet, and when research has no notes yet. Each pairs a named glyph with words and a next step the binder passes
 * in, wired to a real action (creating a chapter or note, clearing the filter, asking the agent to restructure).
 */
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import type { ReactNode } from 'react';
import { EMPTY_STATE_INTENTS } from '../../app/empty-intents.js';
import { PanelGlyph as Icon } from '../panel-glyph.js';
import { EmptyState } from '../shared.js';

/* lingui-set comment="Binder row labels. Interpolated values: access is an access level's name, from is the node the rule was set on, title is a row's title." */

/** The filter's empty state: the whole binder is behind a filter that matches nothing. */
export function FilterEmpty({ onClearFilter }: { onClearFilter: () => void }): ReactNode {
  return (
    <EmptyState
      title={t`No scenes match`}
      glyph={<Icon name="search" label={t`No matches`} />}
      actions={
        <button type="button" className="button is-quiet" onClick={onClearFilter}>
          <Trans>Clear filter</Trans>
        </button>
      }
    >
      <Trans>Nothing in the binder matches this filter. Clear it to see the whole binder.</Trans>
    </EmptyState>
  );
}

/** The manuscript's empty state: no chapters and no scenes yet. */
export function ManuscriptEmpty({ onCreateChapter, onAgentIntent }: { onCreateChapter: () => void; onAgentIntent: (intent: string) => void }): ReactNode {
  return (
    <EmptyState
      title={t`The manuscript is empty`}
      glyph={<Icon name="manuscript" label={t`Empty manuscript`} />}
      actions={
        <>
          <button type="button" className="button is-primary" onClick={onCreateChapter}>
            <Trans>Create Chapter 1</Trans>
          </button>
          <button type="button" className="button" onClick={() => onAgentIntent(EMPTY_STATE_INTENTS.restructure)}>
            <Trans>Let the agent structure it</Trans>
          </button>
        </>
      }
    >
      <Trans>Chapters hold scenes. Start with one, then add scenes to it from the corkboard or here.</Trans>
    </EmptyState>
  );
}

/** The research's empty state: no research notes yet. */
export function ResearchEmpty({ onCreateNote }: { onCreateNote: () => void }): ReactNode {
  return (
    <EmptyState
      title={t`Research is empty`}
      glyph={<Icon name="codex" label={t`Empty research`} />}
      actions={
        <button type="button" className="button" onClick={onCreateNote}>
          <Trans>New research note</Trans>
        </button>
      }
    >
      <Trans>Research holds notes that stay out of the manuscript. Start with one note, written first.</Trans>
    </EmptyState>
  );
}

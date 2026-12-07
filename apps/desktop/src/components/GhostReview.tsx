/**
 * The review block of the ghost bar (agent-harness §8, editor-engine §8): the critic's notes with their ticks for
 * Revise with notes, the keyed error of a malformed critique, the revised-once line and the introduced-findings count.
 * It is its own lazy chunk because the review only exists when the writer turned the setting on: a first load without
 * it pays nothing, and its stylesheet travels with the chunk.
 */

import { plural, t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useState, type ReactNode } from 'react';

import type { DraftReviewView } from '../app/agent-model.js';
import './ghost-review.css';

/* lingui-set comment="Interpolated values: critiqueError is the keyed error of a malformed critique; introducedCount is how many findings the draft introduces" */

export function GhostReview({ review, live, onRevise }: { review: DraftReviewView; live: boolean; onRevise: (noteIds: readonly string[]) => void }): ReactNode {
  useLingui();
  const [ticked, setTicked] = useState<readonly string[]>([]);
  // A JSX interpolation must be a bare name to reach the catalogue as {critiqueError}, not positional {0}.
  const critiqueError = review.critiqueError ?? '';
  const introducedCount = review.introduced;
  return (
    <div className="ghost-review" data-testid="ghost-review">
      {review.critiqueError !== undefined ? (
        <p className="ghost-review-error" role="status">
          <Trans>The review could not be read: {critiqueError}. The draft is shown without it.</Trans>
        </p>
      ) : null}
      {review.revisions === 1 ? (
        <p className="ghost-review-revised">
          <Trans>The draft was revised once against the review.</Trans>
        </p>
      ) : null}
      {review.notes.length > 0 ? (
        <>
          <ul className="ghost-review-notes">
            {review.notes.map((note) => (
              <li key={note.id} data-severity={note.severity}>
                <label>
                  <input
                    type="checkbox"
                    checked={ticked.includes(note.id)}
                    onChange={(event) => setTicked(event.target.checked ? [...ticked, note.id] : ticked.filter((id) => id !== note.id))}
                  />
                  <span className="ghost-review-category">{note.category}</span>{' '}
                  {note.quote === '' ? null : <q className="ghost-review-quote">{note.quote}</q>} {note.note}
                </label>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="button"
            disabled={!live || ticked.length === 0}
            data-testid="ghost-revise"
            onClick={() => {
              onRevise(ticked);
              setTicked([]);
            }}
          >
            <Trans>Revise with notes</Trans>
          </button>
        </>
      ) : null}
      {review.introduced > 0 ? (
        <p className="ghost-review-continuity">
          {t`The continuity checks found ${plural(introducedCount, { one: '# new finding', other: '# new findings' })} in the draft.`}
        </p>
      ) : null}
    </div>
  );
}

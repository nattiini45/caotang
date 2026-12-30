/**
 * The pieces the editor pane draws around the scene: the ghost bar that answers an agent draft (editor-engine §8), the question after a
 * footnote marker is deleted (§3.4), the load banner (§3.3, §5), and the name the editor's own surface is given.
 */

import { isolate } from '@caotang/i18n';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { t } from '@lingui/core/macro';
import { lazy, Suspense, useEffect, type ReactNode, type RefObject } from 'react';
import type { FootnoteOrphan, GhostPreview, LoadResult } from '@caotang/editor/tiptap';

import { useIsModern } from '../app/use-interface.js';
import type { GhostView } from '../app/agent-model.js';
import { describeLossGroup, dialectSentences } from '../app/load-banner.js';
import { wordsLabel } from './shared.js';

const GhostReviewBlock = lazy(() => import('./GhostReview.js').then((module) => ({ default: module.GhostReview })));

/* lingui-set comment="Interpolated values: reason is a failure message; title is the writer’s own title; words is a word count; label is a footnote’s label (a number or a name); text is the start of the footnote’s note" */

/**
 * The ghost bar (editor-engine §8, agent-harness §8): the draft the agent wrote for this scene, with Apply, Retry and Discard.
 * The buttons are the ghost's own, and each one answers the decision the loop is waiting for. Apply is live only while there is
 * a decision to answer, the card may be approved (every draft is on screen, agent-harness §2), and the draft is whole.
 */
export function GhostBar({
  ghost,
  draft,
  title,
  live,
  approvable,
  barRef,
  onRevise,
}: {
  ghost: GhostPreview;
  draft: GhostView;
  title: string;
  live: boolean;
  approvable: boolean;
  barRef: RefObject<HTMLElement | null>;
  onRevise: (noteIds: readonly string[]) => void;
}): ReactNode {
  useLingui();
  const review = draft.review;
  useEffect(() => {
    ghost.highlightQuotes(review?.notes.map((note) => note.quote).filter((quote) => quote !== '') ?? []);
  }, [ghost, review, draft.callId]);
  const modern = useIsModern();
  const rest = (
    <>
      <button type="button" className="button" disabled={!live} onClick={() => ghost.retry()}>
        <Trans>Retry</Trans>
      </button>
      <button type="button" className="button is-quiet" disabled={!live} onClick={() => ghost.discard()}>
        <Trans>Discard</Trans>
      </button>
    </>
  );
  return (
    <aside ref={barRef} className="ghost-bar" aria-label={t`Draft preview`} data-testid="ghost-bar">
      <p>
        {draft.cut
          ? t`Draft for “${{ title: isolate(title) }}”: ${{ words: wordsLabel(draft.words) }}, cut off at the model’s output limit.`
          : t`Draft for “${{ title: isolate(title) }}”: ${{ words: wordsLabel(draft.words) }}.`}
        {/* Modern says it once: the buttons name what they do (#361). */}
        {modern ? null : ` ${t`Apply writes it into the scene. Retry drafts it again. Discard leaves the scene as it is.`}`}
      </p>
      {draft.review === undefined ? null : (
        <Suspense fallback={null}>
          <GhostReviewBlock review={draft.review} live={live} onRevise={onRevise} />
        </Suspense>
      )}
      <div className="ghost-actions">
        <button type="button" className="button is-primary" disabled={!live || !approvable || !ghost.canApply()} onClick={() => ghost.apply()}>
          <Trans>Apply</Trans>
        </button>
        {/* Modern keeps one primary in view and the rest in a disclosure (#361); Classic shows all three. */}
        {modern ? (
          <details className="k-more">
            <summary>{t`More`}</summary>
            {rest}
          </details>
        ) : (
          rest
        )}
      </div>
    </aside>
  );
}

/** What the writer is told when answering "Delete the note" changed nothing. */
export function footnoteKeptNotice(outcome: 'referenced' | 'gone'): string {
  return outcome === 'referenced'
    ? t`The note was kept: a marker refers to it again.`
    : t`The note was kept: it was changed or is no longer there.`;
}

/**
 * The question after the writer deletes a footnote's marker (editor-engine §3.4). The note is kept until the writer says otherwise, so
 * ignoring the question loses nothing; it is a status region, so a screen reader hears it without the focus moving.
 */
export function FootnoteQuestion({
  orphan,
  onDelete,
  onKeep,
}: {
  orphan: FootnoteOrphan;
  onDelete: () => void;
  onKeep: () => void;
}): ReactNode {
  useLingui();
  const label = orphan.label;
  const text = orphan.text.length > 80 ? `${orphan.text.slice(0, 79)}…` : orphan.text;
  return (
    <aside className="footnote-question" role="status" aria-label={t`Footnote without a marker`} data-testid="footnote-question">
      <p>
        {orphan.text.length > 0
          ? t`You deleted the marker of footnote ${{ label }} (“${{ text }}”). Its note is still at the end of the scene. Delete the note too?`
          : t`You deleted the marker of footnote ${{ label }}. Its note is still at the end of the scene. Delete the note too?`}
      </p>
      <button type="button" className="button" onClick={onDelete}>
        <Trans>Delete the note</Trans>
      </button>
      <button type="button" className="button is-quiet" onClick={onKeep}>
        <Trans>Keep the note</Trans>
      </button>
    </aside>
  );
}

/**
 * The load banner (editor-engine §3.3 and §5). A block the save will re-style is counted once, and each construct the schema
 * cannot keep is named with its line. Nothing here is an error: the text is kept.
 */
export function LoadBanner({ load, onDismiss }: { load: LoadResult; onDismiss: () => void }): ReactNode {
  useLingui();
  const sentences = dialectSentences(load.dialect);
  return (
    <aside className="load-banner" role="status" aria-label={t`About this document's format`}>
      <div className="load-banner-text">
        {sentences.map((sentence) => (
          <p key={sentence}>{sentence}</p>
        ))}
        {load.groups.length > 0 ? (
          <>
            <p><Trans>Saving will not keep these constructs exactly:</Trans></p>
            <ul>
              {load.groups.map((group) => (
                <li key={`${group.code}:${group.mdastType}:${group.line ?? 'none'}`}>{describeLossGroup(group)}</li>
              ))}
            </ul>
          </>
        ) : null}
      </div>
      <button type="button" className="button is-quiet" onClick={onDismiss}>
        <Trans>Dismiss</Trans>
      </button>
    </aside>
  );
}

/**
 * The editor's own surface is the element the user types into. It gets the name the tests and assistive technology use for
 * it, which the editor cannot set itself.
 */
export function labelSurface(host: HTMLElement): void {
  const surface = host.querySelector<HTMLElement>('.ProseMirror');
  if (surface === null) return;
  surface.setAttribute('aria-label', t`Document text`);
  surface.setAttribute('aria-multiline', 'true');
}

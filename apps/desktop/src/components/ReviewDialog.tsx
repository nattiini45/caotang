/**
 * The review view (issue #75, agent-harness §8): every document a plan card would change in one
 * full-height dialog, each as a word-level diff against what it replaces or joins. The writer keeps
 * or leaves out each item — leaving out maps onto the plan-edit protocol, so the edited card stays
 * the executed plan — and a draft whose diff was opened here counts as previewed, so a plan of
 * several scenes no longer asks for five editor switches before one approval.
 *
 * Nothing is written from inside the dialog: **Leave out** produces plan edits the card applies as
 * every edit does, and **Approve plan** stays on the card.
 */

import { plural, t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { diffStats, diffTexts, loadProseDiff, type ProseDiffChunk } from '@caotang/editor';
import { isolate } from '@caotang/i18n';
import type { PlanCardView } from '@caotang/harness';

import { editsForLeftOut, reviewItemsOf, type ReviewItem } from '../app/review-model.js';
import { Modal } from './modal.js';
import './review-dialog.css';

/* lingui-set comment="The review-changes dialog. Interpolated values: title is the writer's own document or record name; counts are words." */

export interface ReviewDialogProps {
  readonly card: PlanCardView;
  /** Keys already reviewed at this card revision. */
  readonly reviewed: ReadonlySet<string>;
  /** An item's diff was opened — it counts as previewed unless it is stale. */
  readonly onReviewed: (stepIndex: number, key: string) => void;
  /** The leave-out edits, applied to the card as plan edits. */
  readonly onLeaveOut: (keys: readonly string[]) => void;
  readonly onClose: () => void;
}

/** Unchanged runs longer than this many words fold. */
const FOLD_EQUAL_OVER = 40;

const countWords = (text: string): number => text.split(/\s+/u).filter((token) => token.length > 0).length;

interface FoldedChunk {
  readonly op: 'equal' | 'insert' | 'delete' | 'folded';
  readonly text: string;
  readonly words: number;
}

/** Folds long unchanged runs into a single "… N unchanged words …" row. */
function foldChunks(chunks: readonly ProseDiffChunk[]): FoldedChunk[] {
  const out: FoldedChunk[] = [];
  for (const chunk of chunks) {
    if (chunk.op !== 'equal') {
      out.push({ op: chunk.op, text: chunk.text, words: countWords(chunk.text) });
      continue;
    }
    const words = countWords(chunk.text);
    if (words <= FOLD_EQUAL_OVER) {
      out.push({ op: 'equal', text: chunk.text, words });
      continue;
    }
    // Keep the first and last few words visible so the fold reads in place.
    const tokens = chunk.text.split(/(\s+)/u);
    const head = tokens.slice(0, 12).join('');
    const tail = tokens.slice(-12).join('');
    out.push({ op: 'equal', text: head, words: countWords(head) });
    out.push({ op: 'folded', text: '', words: words - countWords(head) - countWords(tail) });
    out.push({ op: 'equal', text: tail, words: countWords(tail) });
  }
  return out;
}

function renderChunks(folded: readonly FoldedChunk[], column: 'inline' | 'before' | 'after'): ReactNode[] {
  return folded.flatMap((chunk, index) => {
    if (column === 'before' && chunk.op === 'insert') return [];
    if (column === 'after' && chunk.op === 'delete') return [];
    if (chunk.op === 'folded') {
      const words = chunk.words;
      return [
        <span key={index} className="review-folded">
          {plural(words, { one: '… # unchanged word …', other: '… # unchanged words …' })}
        </span>,
      ];
    }
    if (chunk.op === 'insert') return [<ins key={index} className="review-insert">{chunk.text}</ins>];
    if (chunk.op === 'delete') return [<del key={index} className="review-delete">{chunk.text}</del>];
    return [<span key={index} className="review-equal">{chunk.text}</span>];
  });
}

function DiffBody({ before, after }: { readonly before: string; readonly after: string }): ReactNode {
  const [chunks, setChunks] = useState<readonly ProseDiffChunk[] | null>(null);
  // Inline is the default; side by side suits long rewrites, where the old passage reads as one text.
  const [sideBySide, setSideBySide] = useState(false);
  useEffect(() => {
    let live = true;
    void loadProseDiff().then(() => {
      if (live) setChunks(diffTexts(before, after));
    });
    return () => {
      live = false;
    };
  }, [before, after]);
  if (chunks === null) return <p className="review-diff-loading" role="status"><Trans>Comparing…</Trans></p>;
  const folded = foldChunks(chunks);
  return (
    <>
      <div className="review-diff-modes" role="group" aria-label={t`Diff layout`}>
        <button type="button" className={`button is-quiet${sideBySide ? '' : ' is-on'}`} onClick={() => setSideBySide(false)} aria-pressed={!sideBySide}>
          <Trans>Inline</Trans>
        </button>
        <button type="button" className={`button is-quiet${sideBySide ? ' is-on' : ''}`} onClick={() => setSideBySide(true)} aria-pressed={sideBySide} data-testid="review-side-by-side">
          <Trans>Side by side</Trans>
        </button>
      </div>
      {sideBySide ? (
        <div className="review-diff is-side-by-side" data-testid="review-diff">
          <div className="review-diff-column" aria-label={t`Before`}>{renderChunks(folded, 'before')}</div>
          <div className="review-diff-column" aria-label={t`After`}>{renderChunks(folded, 'after')}</div>
        </div>
      ) : (
        <div className="review-diff" data-testid="review-diff">
          {renderChunks(folded, 'inline')}
        </div>
      )}
    </>
  );
}

const KIND_ORDER = ['scene', 'synopsis', 'codex', 'dialogue', 'binder'] as const;

const KIND_TEXT: Readonly<Record<(typeof KIND_ORDER)[number], string>> = {
  get scene() { return t`Scenes`; },
  get synopsis() { return t`Synopses`; },
  get codex() { return t`Codex`; },
  get dialogue() { return t`Dialogue`; },
  get binder() { return t`Binder`; },
};

const BADGE_TEXT: Readonly<Record<ReviewItem['badge'], string>> = {
  get new() { return t`New`; },
  get continues() { return t`Continues`; },
  get rewrites() { return t`Rewrites a passage`; },
  get replaces() { return t`Replaces`; },
  get moves() { return t`Moves`; },
};

export function ReviewDialog({ card, reviewed, onReviewed, onLeaveOut, onClose }: ReviewDialogProps): ReactNode {
  useLingui();
  const items = useMemo(() => reviewItemsOf(card), [card]);
  // The rows count words with the real word diff, not a length delta: a rewrite of equal length is
  // still insertions and deletions. Until the lazy library lands the rows show nothing.
  const [stats, setStats] = useState<Readonly<Record<string, { readonly added: number; readonly removed: number }>>>({});
  useEffect(() => {
    let live = true;
    void loadProseDiff().then(() => {
      if (!live) return;
      const next: Record<string, { readonly added: number; readonly removed: number }> = {};
      for (const entry of items) next[entry.key] = diffStats(diffTexts(entry.before, entry.after));
      setStats(next);
    });
    return () => {
      live = false;
    };
  }, [items]);
  const [selected, setSelected] = useState(0);
  const item = items[selected];
  const listRef = useRef<HTMLUListElement>(null);

  // Opening an item's diff marks it reviewed at this card revision — never a stale one, and never
  // twice: the marking bumps the controller, which re-renders this dialog with a fresh callback.
  const markedRef = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (item === undefined || item.stale || markedRef.current.has(item.key)) return;
    markedRef.current = new Set([...markedRef.current, item.key]);
    onReviewed(item.stepIndex, item.key);
  }, [item, onReviewed]);

  const move = useCallback(
    (delta: number) => {
      setSelected((current) => Math.max(0, Math.min(items.length - 1, current + delta)));
    },
    [items.length],
  );

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      move(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      move(-1);
    }
  };

  // Leaving an item out applies its plan edit at once: the card re-enters preview as every edit
  // does, and the revision this dialog reviewed no longer stands, so the dialog closes with it.
  const leaveOut = (key: string): void => {
    onLeaveOut([key]);
  };

  return (
    <Modal className="review-dialog" aria-label={t`Review changes`} data-testid="review-dialog" onKeyDown={onKeyDown}>
      <header className="review-head">
        <h3>
          <Trans>Review changes</Trans>
        </h3>
        <button type="button" className="button" onClick={onClose}>
          <Trans>Done reviewing</Trans>
        </button>
      </header>
      <div className="review-body">
        <ul className="review-list" ref={listRef} aria-label={t`Changed documents`} role="listbox" aria-activedescendant={item === undefined ? undefined : `review-item-${item.key}`}>
          {KIND_ORDER.filter((kind) => items.some((entry) => entry.kind === kind)).map((kind) => (
            <li key={kind} className="review-kind" aria-hidden="true">
              {KIND_TEXT[kind]}
              <ul className="review-kind-items">
                {items.flatMap((entry, index) => {
                  if (entry.kind !== kind) return [];
                  const diff = stats[entry.key] ?? { added: 0, removed: 0 };
                  const isSelected = index === selected;
                  const isReviewed = reviewed.has(entry.key) && !entry.stale;
                  return [
                    <li
                      key={entry.key}
                      id={`review-item-${entry.key}`}
                      role="option"
                      aria-selected={isSelected}
                      className={`review-item${isSelected ? ' is-selected' : ''}`}
                      onClick={() => setSelected(index)}
                      data-testid="review-item"
                      data-key={entry.key}
                    >
                      <span className="review-item-title">{isolate(entry.title)}</span>
                      <span className="review-item-badge">{BADGE_TEXT[entry.badge]}</span>
                      <span className="review-item-stats">
                        {diff.added > 0 ? `+${diff.added}` : ''}
                        {diff.removed > 0 ? ` −${diff.removed}` : ''}
                      </span>
                      {entry.stale ? (
                        <span className="review-item-state is-stale"><Trans>Changed since</Trans></span>
                      ) : isReviewed ? (
                        <span className="review-item-state"><Trans>Reviewed</Trans></span>
                      ) : null}
                    </li>,
                  ];
                })}
              </ul>
            </li>
          ))}
        </ul>
        <div className="review-detail">
          {item === undefined ? (
            <p className="review-empty"><Trans>Nothing in this plan changes a document.</Trans></p>
          ) : (
            <>
              <div className="review-detail-actions">
                <button type="button" className="button" onClick={() => leaveOut(item.key)} data-testid="review-leave-out">
                  <Trans>Leave out</Trans>
                </button>
              </div>
              {item.stale ? (
                <p className="plan-notice is-warn" role="status">
                  <Trans>This draft was written against text that has since changed, so it does not count as read here. Draft it again before approving.</Trans>
                </p>
              ) : null}
              <DiffBody before={item.before} after={item.after} />
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}

/** The plan edits a set of left-out keys produces (re-exported for the card). */
export { editsForLeftOut };

/**
 * One shot's card on the storyboard board (storyboard.md §3.1): its number, picture (or alt text), its title, spec row,
 * coverage line and, at the largest size, its action, status and label. The card's footer holds Earlier, Later and
 * Fields; a picture dropped on the card, or pasted while it is focused, is the card's picture.
 */

import { accessibleText } from '../../i18n/accessible-text.js';
import { isolate } from '@caotang/i18n';
import { plural, t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import type { ClipboardEvent, DragEvent, ReactNode } from 'react';

import type { ZoomLevel } from '../../app/corkboard-model.js';
import type { MediaPorts } from '../ports.js';
import type { ShotCard } from '../storyboard-model.js';
import { firstPicture } from '../shot-image-model.js';
import { useImageUrl } from '../hooks.js';
import { isFileDrag } from './shot-drag.js';

/* lingui-set comment="The storyboard board. Interpolated values: title is the writer's own title; number is a shot number; value is a stored field value; animatic is a length line; used, limit and the counts are numbers." */
function coveredText(count: number): string {
  return plural(count, { one: '# line covered', other: '# lines covered' });
}

interface ShotCardViewProps {
  readonly card: ShotCard;
  /** The card size: S shows the number and the picture, M adds the title, the spec row and the coverage, L adds the action, status, label. */
  readonly zoom: ZoomLevel;
  readonly selected: boolean;
  readonly editable: boolean;
  readonly assets: MediaPorts['assets'];
  /** Whether a card is being dragged over this one, so the drop position shows. */
  readonly dropping: boolean;
  readonly onSelect: () => void;
  readonly onStep: (delta: -1 | 1) => void;
  /** Opens the picture larger. The element is the picture's button, which gets focus back when the lightbox closes. */
  readonly onOpenImage: (url: string, opener: HTMLElement) => void;
  readonly onPicture: (file: File) => void;
  readonly onShotDragStart: (event: DragEvent<HTMLElement>) => void;
  readonly onShotDragOver: (event: DragEvent<HTMLElement>) => void;
  readonly onShotDrop: (event: DragEvent<HTMLElement>) => void;
  readonly onShotDragEnd: () => void;
}

export function ShotCardView({
  card,
  zoom,
  selected,
  editable,
  assets,
  dropping,
  onSelect,
  onStep,
  onOpenImage,
  onPicture,
  onShotDragStart,
  onShotDragOver,
  onShotDrop,
  onShotDragEnd,
}: ShotCardViewProps): ReactNode {
  useLingui();
  const url = useImageUrl(assets, card.image);
  // The load's notices already say what was kept or dropped, the unknown values included, so each is shown once.
  const notes = card.notices;
  // storyboard.md §3.1: S is the number and the picture. M adds the title, one spec row (the four spec parts, then the lens and the
  // transition) and the coverage line; L adds the action, the status and the label. The number, the picture and the warnings stay at
  // every size, because a value the load kept as unknown must be seen (storyboard.md §2.2).
  const detail = zoom !== 'S';
  const showAction = zoom === 'L' && card.action !== '';
  const specRow = card.spec;
  return (
    <article
      className={`card sb-card${selected ? ' is-selected' : ''}${dropping ? ' is-drop-target' : ''}`}
      data-shot-id={card.id}
      aria-label={accessibleText(t`Shot ${{ number: card.number }}: ${{ title: isolate(card.title) }}`)}
      tabIndex={0}
      draggable={editable}
      onClick={onSelect}
      onDragStart={editable ? onShotDragStart : undefined}
      onDragOver={(event) => {
        if (isFileDrag(event)) {
          if (!editable) return;
          // The card takes the files dropped on it; the board's batch import is for a drop outside every card.
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (editable) onShotDragOver(event);
      }}
      onDrop={(event) => {
        if (isFileDrag(event)) {
          // A file dropped anywhere on the card is the card's picture, when it is one. Whatever it is, the browser must not open it
          // in this tab, so the drop is cancelled here, not only on the picture slot.
          event.preventDefault();
          event.stopPropagation();
          const file = editable ? firstPicture(Array.from(event.dataTransfer.files)) : undefined;
          if (file !== undefined) onPicture(file);
          return;
        }
        if (editable) onShotDrop(event);
      }}
      onDragEnd={onShotDragEnd}
      onPaste={(event: ClipboardEvent<HTMLElement>) => {
        if (!editable) return;
        const file = firstPicture(Array.from(event.clipboardData.files));
        if (file === undefined) return;
        event.preventDefault();
        onPicture(file);
      }}
    >
      <header className="card-head">
        <span className="chip sb-number" aria-label={accessibleText(t`Shot number ${{ number: card.number }}`)}>
          {card.number}
        </span>
        {detail ? <h3 className="card-title">{card.title}</h3> : null}
        {card.unknown.length === 0 ? null : <span className="badge is-warn"><Trans>Unknown value</Trans></span>}
        {zoom === 'L' ? (
          // Every node carries a status, so the chip is always named (the corkboard card does the same, ui-modules §3.1).
          <span className="chip chip-status" title={t`Status`}>
            <span className="chip-dot" style={{ background: card.status.color ?? 'var(--dot-empty)' }} aria-hidden="true" />
            {card.status.name}
          </span>
        ) : null}
      </header>
      {/* A picture dropped here is taken by the card (its drop handler), so the figure needs none of its own. */}
      <figure className="sb-frame">
        {url === null ? (
          <figcaption className="sb-frame-empty">{card.imageAlt === '' ? t`No image yet` : card.imageAlt}</figcaption>
        ) : (
          <button
            type="button"
            className="sb-frame-button"
            aria-label={accessibleText(t`Look at the image of shot ${{ number: card.number }} larger`)}
            onClick={(event) => {
              event.stopPropagation();
              onOpenImage(url, event.currentTarget);
            }}
          >
            <img src={url} alt={card.imageAlt === '' ? card.title : card.imageAlt} />
          </button>
        )}
      </figure>
      {!detail || specRow === '' ? null : <p className="sb-spec">{specRow}</p>}
      {showAction ? <p className="sb-action">{card.action}</p> : null}
      {zoom !== 'L' || card.label === null ? null : (
        <div className="card-labels">
          <span className="chip chip-label">{card.label}</span>
        </div>
      )}
      {notes.length === 0 ? null : (
        <ul className="findings sb-notes" aria-label={accessibleText(t`Notes on shot ${{ number: card.number }}`)}>
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
      {/* At S the footer is hidden from sight but stays in the tab order, so Earlier, Later and Fields are reached from the keyboard. */}
      <footer className={`card-foot sb-foot${detail ? '' : ' is-visually-hidden'}`}>
        {detail ? <span>{coveredText(card.coverage)}</span> : null}
        <span className="sb-step">
          <button
            type="button"
            className="button is-quiet"
            aria-label={accessibleText(t`Move shot ${{ number: card.number }} earlier`)}
            disabled={card.index === 0}
            onClick={(event) => {
              event.stopPropagation();
              onStep(-1);
            }}
          >
            <Trans>Earlier</Trans>
          </button>
          <button
            type="button"
            className="button is-quiet"
            aria-label={accessibleText(t`Move shot ${{ number: card.number }} later`)}
            disabled={card.index >= card.count - 1}
            onClick={(event) => {
              event.stopPropagation();
              onStep(1);
            }}
          >
            <Trans>Later</Trans>
          </button>
          {editable ? (
            <button
              type="button"
              className="button is-quiet"
              aria-label={accessibleText(t`Edit the fields of shot ${{ number: card.number }}`)}
              onClick={(event) => {
                event.stopPropagation();
                onSelect();
              }}
            >
              <Trans>Fields</Trans>
            </button>
          ) : null}
        </span>
      </footer>
    </article>
  );
}


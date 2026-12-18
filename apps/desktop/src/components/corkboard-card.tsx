/**
 * One card of the corkboard (ui-modules §3): its title (or its rename field), the status chip, its card picture, its synopsis, the
 * labels at the largest size and its footer count, with the drag, drop and key handlers the board hands it. Corkboard.tsx owns the
 * board, the gestures and the menus; a card is only what the writer sees and points at.
 */

import type { DragEvent, KeyboardEvent, ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import type { TreeNode } from '@caotang/store';
import { cardAssetOf } from '@caotang/pictures';

import { accessibleText } from '../i18n/accessible-text.js';
import { childrenOf, isMovable, wordCountOf, type DropZone } from '../app/binder-model.js';
import type { ProjectSession } from '../app/session.js';
import type { ZoomLevel } from '../app/corkboard-model.js';
import { altOf } from '../media/picture-board-model.js';
import { usePictureImage } from '../media/picture-hooks.js';
import { InlineText } from './shared.js';
import { SynopsisField } from './SynopsisField.js';
import { selectNode } from './actions.js';
import { formatCount, wordsLabel } from './shared.js';

/* lingui-set comment="The corkboard's cards. Interpolated values: title, count." */

export interface CardProps {
  readonly session: ProjectSession;
  readonly node: TreeNode;
  readonly zoom: ZoomLevel;
  /** The one card in the tab order: the board's roving focus (ui-modules §0.4). */
  readonly focusable: boolean;
  readonly onFocusCard: () => void;
  readonly onCardKey: (event: KeyboardEvent<HTMLElement>) => void;
  readonly selected: boolean;
  readonly renaming: boolean;
  readonly dropZone: DropZone | null;
  readonly dropRefused: boolean;
  /** A picture is being dragged over the card. */
  readonly pictureDrop: boolean;
  readonly onPictureLeave: () => void;
  readonly onRenameStart: () => void;
  readonly onRenameCommit: (text: string) => void;
  readonly onRenameCancel: () => void;
  readonly onGripStart: (event: DragEvent<HTMLElement>) => void;
  readonly onGripEnd: () => void;
  readonly onDragOver: (event: DragEvent<HTMLElement>) => void;
  readonly onDrop: (event: DragEvent<HTMLElement>) => void;
}

export function Card(props: CardProps): ReactNode {
  const { session, node, zoom, selected, renaming, dropZone } = props;
  const { state } = session;
  const status = node.status === null ? undefined : state.manifest.vocabulary.statuses.find((s) => s.id === node.status);
  const label = node.label === null ? undefined : state.manifest.vocabulary.labels.find((l) => l.id === node.label);
  const isContainerCard = node.type !== 'document';
  const childCount = isContainerCard ? childrenOf(state, node.id).length : 0;
  // Small cards are title only (ui-modules §3.2): no synopsis, no status and no footer count.
  const titleOnly = zoom === 'S';
  const dropClass = dropZone ? ` is-drop-${dropZone}${props.dropRefused ? ' is-refused' : ''}` : '';
  // Writer content reads in the project's direction, independent of the UI (i18n.md §5.4).
  const contentLang = state.manifest.project.language;

  return (
    <article
      className={`card${selected ? ' is-selected' : ''}${dropClass}${props.pictureDrop ? ' is-picture-drop' : ''}`}
      data-node-id={node.id}
      data-type={node.type}
      aria-label={node.title}
      tabIndex={props.focusable ? 0 : -1}
      onFocus={props.onFocusCard}
      onKeyDown={props.onCardKey}
      onClick={() => selectNode(session, node.id)}
      onDragOver={props.onDragOver}
      onDragLeave={props.onPictureLeave}
      onDrop={props.onDrop}
    >
      <header className="card-head">
        <span
          className="card-grip"
          draggable={isMovable(node) && !renaming}
          role="img"
          aria-label={t`Drag ${{ title: accessibleText(node.title) }} to reorder`}
          onDragStart={props.onGripStart}
          onDragEnd={props.onGripEnd}
        >
          ⋮⋮
        </span>
        {renaming ? (
          <InlineText
            initial={node.title}
            label={t`Rename ${{ title: accessibleText(node.title) }}`}
            className="card-rename"
            onCommit={props.onRenameCommit}
            onCancel={props.onRenameCancel}
          />
        ) : (
          <h3
            className="card-title"
            lang={contentLang}
            dir="auto"
            onDoubleClick={(event) => {
              if (!isMovable(node)) return;
              event.stopPropagation();
              props.onRenameStart();
            }}
          >
            {node.title}
          </h3>
        )}
        {titleOnly ? null : (
          // Every node carries a status, folders included (ui-modules §3.1).
          <span className="chip chip-status" title={t`Status`}>
            <span className="chip-dot" style={{ background: status?.color ?? 'var(--dot-empty)' }} aria-hidden="true" />
            {status?.name ?? (node.status === null ? t`No status` : t`Unknown status`)}
          </span>
        )}
      </header>

      {titleOnly ? null : <CardPicture session={session} nodeId={node.id} />}

      {titleOnly ? null : <SynopsisField session={session} nodeId={node.id} variant="card" />}

      {zoom === 'L' ? (
        <div className="card-labels">
          {label ? <span className="chip chip-label">{label.name}</span> : null}
          {node.keywords.map((keyword) => (
            <span key={keyword} className="chip chip-keyword">
              {keyword}
            </span>
          ))}
        </div>
      ) : null}

      {titleOnly ? null : (
        <footer className="card-foot">
          {isContainerCard ? (
            <span>{childCount === 1 ? t`1 item` : t`${{ count: formatCount(childCount) }} items`}</span>
          ) : (
            <span>{wordsLabel(wordCountOf(state, node.id))}</span>
          )}
        </footer>
      )}
    </article>
  );
}

/** The picture a binder item's card carries (M and L). Read lazily, and released with the card. */
function CardPicture({ session, nodeId }: { readonly session: ProjectSession; readonly nodeId: string }): ReactNode {
  const manifest = session.state.manifest;
  const assetId = cardAssetOf(manifest.assetLinks ?? [], nodeId);
  const record = assetId === undefined ? undefined : (manifest.assets ?? []).find((candidate) => candidate.id === assetId);
  const image = usePictureImage(session, record, record !== undefined, session.assetsVersion());
  if (record === undefined) return null;
  if (image.url !== null) return <img className="card-picture" src={image.url} alt={altOf(record)} draggable={false} />;
  if (image.state === 'missing' || image.state === 'error') {
    return (
      <div className="card-picture-missing" role="img" aria-label={t`The card picture is missing from the project`}>
        <Trans>Picture file missing</Trans>
      </div>
    );
  }
  return <div className="card-picture" aria-hidden="true" />;
}

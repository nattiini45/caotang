/**
 * One picture on the picture board (pictures.md §5): its tile in the grid, read lazily so a tile far from the screen holds no bytes,
 * and the lightbox that shows it large.
 */

import { isolate } from '@caotang/i18n';
import { plural, t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import type { ReactNode } from 'react';

import type { ZoomLevel } from '../app/corkboard-model.js';
import type { ProjectSession } from '../app/session.js';
import { accessibleText } from '../i18n/accessible-text.js';

import { PICTURE_DRAG_TYPE, altOf, bytesText, pixelsText, type PictureEntry } from './picture-board-model.js';
import { useNearViewport, usePictureImage, usePictureThumb } from './picture-hooks.js';
import { ShotLightbox } from './ShotLightbox.js';

/* lingui-set comment="The picture board. Interpolated values: title is a picture's caption or file name, a writer's own text; count and total are numbers." */

interface TileProps {
  readonly session: ProjectSession;
  readonly entry: PictureEntry;
  readonly zoom: ZoomLevel;
  readonly version: number;
  readonly lang: string | undefined;
  readonly selected: boolean;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly onOpen: () => void;
  readonly onEnlarge: (opener: HTMLElement | null) => void;
}

export function Tile({ session, entry, zoom, version, lang, selected, open, onToggle, onOpen, onEnlarge }: TileProps): ReactNode {
  const useCount = entry.uses.length;
  useLingui();
  const { watch, near } = useNearViewport<HTMLLIElement>();
  // The S size shows the small thumbnail kept in this browser; M and L show the picture itself, so a tile holds one or the other.
  const small = zoom === 'S';
  const full = usePictureImage(session, entry.record, near && !entry.missing && !small, version);
  const thumb = usePictureThumb(session, entry.record, near && !entry.missing && small, version);
  const image = small ? thumb : full;
  const missing = entry.missing || image.state === 'missing';
  const alt = altOf(entry.record);
  const size = pixelsText(entry.record);
  const tags = entry.record.tags ?? [];
  return (
    <li
      ref={watch}
      className={`pb-tile${selected ? ' is-selected' : ''}${open ? ' is-open' : ''}`}
      data-picture-tile={entry.id}
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData(PICTURE_DRAG_TYPE, entry.id);
        event.dataTransfer.effectAllowed = 'copyLink';
      }}
    >
      <label className="pb-select">
        <input
          type="checkbox"
          checked={selected}
          onChange={onToggle}
          aria-label={accessibleText(t`Select ${{ title: isolate(entry.label) }}`)}
        />
      </label>
      <button
        type="button"
        className="pb-thumb"
        aria-expanded={open}
        aria-label={accessibleText(t`Details of ${{ title: isolate(entry.label) }}`)}
        onClick={onOpen}
      >
        {image.url !== null ? (
          <img src={image.url} alt={alt} loading="lazy" decoding="async" />
        ) : missing ? (
          <span className="pb-placeholder is-missing">
            <Trans>File missing</Trans>
          </span>
        ) : image.state === 'error' ? (
          <span className="pb-placeholder is-missing">{small ? <Trans>No preview</Trans> : <Trans>Could not be read</Trans>}</span>
        ) : (
          <span className="pb-placeholder" aria-busy={image.state === 'loading'}>
            <Trans>Loading…</Trans>
          </span>
        )}
      </button>
      <div className="pb-meta">
        <p className="pb-caption" lang={lang} dir="auto" title={entry.label}>
          {entry.label}
        </p>
        <p className="pb-chips">
          {missing ? (
            <span className="badge is-warn">
              <Trans>File missing</Trans>
            </span>
          ) : null}
          {entry.orphaned ? (
            <span className="badge is-warn">
              <Trans>Lost its paragraph</Trans>
            </span>
          ) : null}
          {entry.unused ? (
            <span className="badge">
              <Trans>Unused</Trans>
            </span>
          ) : (
            <span className="badge">{t`${plural(useCount, { one: 'Used in # place', other: 'Used in # places' })}`}</span>
          )}
        </p>
        {zoom === 'L' ? (
          <>
            {tags.length === 0 ? null : (
              <p className="pb-tags" lang={lang} dir="auto">
                {tags.join(', ')}
              </p>
            )}
            <p className="pb-size muted">
              {bytesText(entry.record.bytes)}
              {size === undefined ? '' : `, ${size}`}
            </p>
          </>
        ) : null}
        {zoom === 'S' ? null : (
          <button
            type="button"
            className="button is-quiet pb-enlarge"
            disabled={image.url === null}
            aria-label={accessibleText(t`View ${{ title: isolate(entry.label) }} larger`)}
            onClick={(event) => onEnlarge(event.currentTarget)}
          >
            <Trans>View larger</Trans>
          </button>
        )}
      </div>
    </li>
  );
}

export function Enlarged({
  session,
  entry,
  version,
  opener,
  onClose,
}: {
  readonly session: ProjectSession;
  readonly entry: PictureEntry | undefined;
  readonly version: number;
  readonly opener: HTMLElement | null;
  readonly onClose: () => void;
}): ReactNode {
  const image = usePictureImage(session, entry?.record, entry !== undefined, version);
  const caption = entry?.record.caption?.trim();
  if (entry === undefined || image.url === null) return null;
  return (
    <ShotLightbox
      url={image.url}
      title={entry.label}
      alt={altOf(entry.record)}
      caption={caption === undefined || caption === '' ? null : caption}
      returnFocusTo={opener}
      onClose={onClose}
    />
  );
}

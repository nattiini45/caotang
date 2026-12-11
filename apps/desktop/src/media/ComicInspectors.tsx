/**
 * The inspector under the comic page editor's sheet (comics.md §3.3): the selected panel's reading order, border and art, or the
 * selected balloon's kind, text, tail and order. Every button is the keyboard's way to a gesture, and each is one `comic.setPage`.
 */

import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useState, type ReactNode } from 'react';

import { BALLOON_KINDS, proposedPanelCrop, type BalloonKind, type ComicPage, type Panel, type TemplateId } from '@caotang/comic';

import { isImeEnter } from '../app/keymap.js';
import { KEY_STEP, withBalloonAdded, withBalloonPatch, withPanelBorder, withPanelPicture, withPanelPictureCleared, type BalloonPatch, type PageSourceLink } from './comic-model.js';
import { withShapeMoved, withShapeRemoved, withTailAt, type ShapeRef } from './comic-gestures.js';

/* lingui-set comment="The comic page editor. Interpolated values: title is the page's own title; scriptTitle is the writer's own title of the book's script; revision is the script's revision number; name is a file the writer chose; number and count are page or panel numbers; label is a picture's caption or file name; counts are numbers grouped for the formatter locale." */

const TEMPLATE_LABELS: Readonly<Record<TemplateId, () => string>> = {
  splash: () => t`Splash`,
  '2-tier': () => t`Two tiers`,
  '3-tier': () => t`Three tiers`,
  'grid-4': () => t`Grid of four`,
  'grid-6': () => t`Grid of six`,
  'grid-9': () => t`Grid of nine`,
  'tier-1-2': () => t`Tier over two`,
  'tier-2-1': () => t`Two over a tier`,
};

/** The label of one of the eight templates the editor offers. */
export const templateLabelOf = (id: TemplateId): string => TEMPLATE_LABELS[id]();

const BALLOON_KIND_LABELS: Readonly<Record<BalloonKind, () => string>> = {
  speech: () => t`Speech`,
  thought: () => t`Thought`,
  caption: () => t`Caption`,
  sfx: () => t`Sound effect`,
  whisper: () => t`Whisper`,
  shout: () => t`Shout`,
  radio: () => t`Radio`,
};

/** The label of one of the seven balloon kinds; a kind from a newer build shows as it is stored. */
export function balloonKindLabelOf(kind: string): string {
  return Object.hasOwn(BALLOON_KIND_LABELS, kind) ? BALLOON_KIND_LABELS[kind as BalloonKind]() : kind;
}

/** The kinds whose balloon can point a tail at its speaker. */
const TAILED_KINDS: ReadonlySet<string> = new Set(['speech', 'whisper', 'shout', 'radio', 'thought']);

interface InspectorProps {
  readonly loaded: ComicPage;
  readonly commit: (next: ComicPage) => void;
  readonly setSelected: (selection: ShapeRef | null) => void;
}

/** The pair of reading-order buttons a panel and a balloon both have. */
function OrderButtons({ index, count, onMove, earlier, later }: { readonly index: number; readonly count: number; readonly onMove: (offset: number) => void; readonly earlier: ReactNode; readonly later: ReactNode }): ReactNode {
  return (
    <>
      <button type="button" className="button is-quiet" disabled={index <= 0} onClick={() => onMove(-1)}>
        {earlier}
      </button>
      <button type="button" className="button is-quiet" disabled={index < 0 || index >= count - 1} onClick={() => onMove(1)}>
        {later}
      </button>
    </>
  );
}

export function PanelInspector({
  panel,
  loaded,
  sources,
  commit,
  setSelected,
  panelInputRef,
  placePicture,
}: InspectorProps & {
  readonly panel: Panel;
  readonly sources: readonly PageSourceLink[];
  readonly panelInputRef: React.RefObject<HTMLInputElement | null>;
  readonly placePicture: (files: readonly File[]) => void;
}): ReactNode {
  useLingui();
  const index = loaded.panels.findIndex((candidate) => candidate.id === panel.id);
  const sourceAssetId = sources[0]?.assetId;
  const target: ShapeRef = { kind: 'panel', panelId: panel.id };
  return (
    <section className="comic-inspector" aria-label={t`Panel ${{ number: index + 1 }}`}>
      <h3>{t`Panel ${{ number: index + 1 }} of ${{ count: loaded.panels.length }}`}</h3>
      <div className="comic-inspector-row">
        <OrderButtons
          index={index}
          count={loaded.panels.length}
          onMove={(offset) => commit(withShapeMoved(loaded, target, offset))}
          earlier={<Trans>Earlier in reading order</Trans>}
          later={<Trans>Later in reading order</Trans>}
        />
      </div>
      <label className="comic-field">
        <span>{t`Border`}</span>
        <select
          aria-label={t`Panel border`}
          value={panel.border ?? 'thin'}
          onChange={(event) => commit(withPanelBorder(loaded, panel.id, event.target.value as Panel['border']))}
        >
          <option value="none">{t`None`}</option>
          <option value="thin">{t`Thin`}</option>
          <option value="bold">{t`Bold`}</option>
        </select>
      </label>
      <div className="comic-inspector-row">
        <p className="muted">{panel.assetId === undefined ? t`An empty placeholder — no art is placed in this panel yet.` : t`Panel art is placed in this panel.`}</p>
        <button type="button" className="button is-quiet" onClick={() => panelInputRef.current?.click()}>
          <Trans>Choose a picture…</Trans>
        </button>
        <input
          ref={panelInputRef}
          type="file"
          accept="image/*"
          className="comic-file-input"
          aria-label={t`Choose a picture for this panel`}
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = '';
            placePicture(files);
          }}
        />
        {sourceAssetId === undefined ? null : (
          <button
            type="button"
            className="button is-quiet"
            onClick={() => commit(withPanelPicture(loaded, panel.id, sourceAssetId, proposedPanelCrop(panel.rect, loaded.size)))}
          >
            <Trans>Use the page's source photo</Trans>
          </button>
        )}
        {panel.assetId === undefined ? null : (
          <button type="button" className="button is-quiet" onClick={() => commit(withPanelPictureCleared(loaded, panel.id))}>
            <Trans>Remove picture</Trans>
          </button>
        )}
      </div>
      <div className="comic-inspector-row">
        <button type="button" className="button" onClick={() => commit(withBalloonAdded(loaded, panel.id, 'speech'))}>
          <Trans>Add balloon</Trans>
        </button>
        <button
          type="button"
          className="button is-quiet"
          onClick={() => {
            commit(withShapeRemoved(loaded, target));
            setSelected(null);
          }}
        >
          <Trans>Remove panel</Trans>
        </button>
      </div>
    </section>
  );
}

export function BalloonInspector({
  panel,
  balloon,
  loaded,
  commit,
  setSelected,
}: InspectorProps & { readonly panel: Panel; readonly balloon: NonNullable<Panel['balloons'][number]> }): ReactNode {
  useLingui();
  const [draft, setDraft] = useState(balloon.text);
  const index = panel.balloons.findIndex((candidate) => candidate.id === balloon.id);
  const target: ShapeRef = { kind: 'balloon', panelId: panel.id, balloonId: balloon.id };
  const patch = (change: BalloonPatch): void => commit(withBalloonPatch(loaded, panel.id, balloon.id, change));
  /** The keyboard's way to aim a tail already placed: one step, with the same inside-or-off-panel rule as the drag's end. */
  const moveTail = (dx: number, dy: number): void => {
    const from = balloon.tail;
    if (from === undefined) return;
    commit(withTailAt(loaded, panel.id, balloon.id, [from[0] + dx, from[1] + dy]));
  };
  return (
    <section className="comic-inspector" aria-label={t`Balloon ${{ number: index + 1 }}`}>
      <h3>{t`Balloon ${{ number: index + 1 }} of ${{ count: panel.balloons.length }} on the panel`}</h3>
      <label className="comic-field">
        <span>{t`Kind`}</span>
        <select aria-label={t`Balloon kind`} value={balloon.kind} onChange={(event) => patch({ kind: event.target.value as BalloonKind })}>
          {BALLOON_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {balloonKindLabelOf(kind)}
            </option>
          ))}
        </select>
      </label>
      <label className="comic-field">
        <span>{t`Text`}</span>
        <input
          id={`comic-balloon-text-${balloon.id}`}
          type="text"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => {
            if (draft !== balloon.text) patch({ text: draft });
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !isImeEnter(event.nativeEvent)) {
              event.preventDefault();
              if (draft !== balloon.text) patch({ text: draft });
              event.currentTarget.blur();
            }
          }}
        />
      </label>
      {TAILED_KINDS.has(balloon.kind) ? (
        <div className="comic-inspector-row">
          {balloon.tail === undefined ? (
            <button type="button" className="button is-quiet" onClick={() => patch({ tail: [panel.rect[0] + panel.rect[2] / 2, panel.rect[1] + panel.rect[3] * 0.8] })}>
              <Trans>Aim the tail</Trans>
            </button>
          ) : (
            <div role="group" className="comic-inspector-row" aria-label={t`Move the tail`}>
              {(
                [
                  [t`Tail left`, -KEY_STEP, 0],
                  [t`Tail right`, KEY_STEP, 0],
                  [t`Tail up`, 0, -KEY_STEP],
                  [t`Tail down`, 0, KEY_STEP],
                ] as const
              ).map(([label, dx, dy]) => (
                <button key={label} type="button" className="button is-quiet" onClick={() => moveTail(dx, dy)}>
                  {label}
                </button>
              ))}
            </div>
          )}
          <label className="comic-check">
            <input type="checkbox" checked={balloon.offPanel === true} onChange={(event) => patch({ offPanel: event.target.checked ? true : undefined })} />
            <span>{t`Tail points off-panel`}</span>
          </label>
        </div>
      ) : null}
      <div className="comic-inspector-row">
        <OrderButtons
          index={index}
          count={panel.balloons.length}
          onMove={(offset) => commit(withShapeMoved(loaded, target, offset))}
          earlier={<Trans>Earlier in the panel</Trans>}
          later={<Trans>Later in the panel</Trans>}
        />
        <button
          type="button"
          className="button is-quiet"
          onClick={() => {
            commit(withShapeRemoved(loaded, target));
            setSelected({ kind: 'panel', panelId: panel.id });
          }}
        >
          <Trans>Remove balloon</Trans>
        </button>
      </div>
    </section>
  );
}

/**
 * The storyboard board (storyboard.md §3.1): its shot cards in shot mode, the selection, the card drag and the picture
 * drop outside any card, the notices, and the shot editor beside them. Every change goes through `commitShotCommand`
 * (commit.ts): a new card is a `binder.create`, a reorder a `binder.move`, the fields a `shot.setMeta`, and a picture
 * dropped on the board one `shot.importImages`. The board is shown on the StoryboardView's Board tab.
 */

import { accessibleText } from '../../i18n/accessible-text.js';
import { isolate } from '@caotang/i18n';
import { plural, t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import type { ZoomLevel } from '../../app/corkboard-model.js';
import type { ProjectSession } from '../../app/session.js';
import { EmptyState, useReport, useSession } from '../../components/shared.js';
import { ZoomControl } from '../../components/ZoomControl.js';
import type { TreeNode } from '@caotang/store';
import { animaticLineOf } from '../board-model.js';
import { commitShotCommand } from '../commit.js';
import { ShotLightbox } from '../ShotLightbox.js';
import { useAssetListing } from '../hooks.js';
import { dropReportOf, planPictureDrop, type DropCommit } from '../shot-image-model.js';
import { derivableSceneOf, deriveIntentOf, emptyBoardCopyOf, moveShotCommand, newShotParams, shotCardsOf, type ShotCard } from '../storyboard-model.js';
import type { MediaPorts } from '../ports.js';
import { ShotCardView } from './ShotCard.js';
import { ShotEditor, type PromptFocus } from './ShotEditor.js';
import { SHOT_DRAG_TYPE, isFileDrag, isShotDrag } from './shot-drag.js';

/* lingui-set comment="The storyboard board. Interpolated values: title is the writer's own title; number is a shot number; value is a stored field value; animatic is a length line; used, limit and the counts are numbers." */
/**
 * What each card size shows on the shot board (storyboard.md §3.1): S is the number and the picture, M adds the title, the spec row
 * and the coverage line, and L adds the action, the status and the label. The names say so, since the card is the only place the
 * writer sees the level. A label is a phrase without a colon (ZoomControl puts the letter before it).
 */
const SHOT_ZOOM_LABEL: Readonly<Record<ZoomLevel, string>> = {
  get S() {
    return t`Small cards, number and picture only`;
  },
  get M() {
    return t`Medium cards, number, picture, title, spec row and coverage`;
  },
  get L() {
    return t`Large cards, the medium card with the action, status and label`;
  },
};

function barText(shotCount: number, animatic: string, editable: boolean): string {
  return editable
    ? t`${plural(shotCount, { one: '# shot', other: '# shots' })}, ${animatic}. The numbers follow the order of the cards, so a move renumbers them. Drag a card, or use Earlier and Later, to move it.`
    : t`${plural(shotCount, { one: '# shot', other: '# shots' })}, ${animatic}. The numbers follow the order of the cards, so a move renumbers them. The fields are read only in this build.`;
}

function droppedText(count: number): string {
  return plural(count, {
    one: 'An image was dropped when the project opened, because its file is not in the project.',
    other: '# images were dropped when the project opened, because their files are not in the project.',
  });
}

interface ShotBoardProps {
  readonly session: ProjectSession;
  readonly folder: TreeNode;
  readonly ports: MediaPorts | undefined;
  /** A check's link from the pack: the shot to select, and the field to focus in its editor. */
  readonly focus?: PromptFocus | null;
  readonly zoom?: ZoomLevel;
  readonly onZoom?: (zoom: ZoomLevel) => void;
  readonly onAgentIntent?: (intent: string) => void;
}

export function ShotBoard({ session, folder, ports, focus = null, zoom: zoomProp, onZoom, onAgentIntent }: ShotBoardProps): ReactNode {
  useLingui();
  useSession(session);
  const report = useReport();
  const cards = shotCardsOf(session.state, folder.id);
  // The images are listed when they can have changed, not on every change of the session (media/hooks.ts).
  const pictureList = useAssetListing(ports?.assets, session.assetsVersion());
  const assetRecords = pictureList.records;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  // The editor's message lives here, not in the editor: a save changes the card's stored value, which remounts the editor.
  const [editMessage, setEditMessage] = useState<string | null>(null);
  // The picture open in the lightbox, and the element that opened it, which gets focus back when it closes.
  const [lightbox, setLightbox] = useState<{ readonly url: string; readonly title: string; readonly opener: HTMLElement | null } | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const activeDragId = useRef<string | null>(null);
  const [dropId, setDropId] = useState<string | null>(null);
  const [noticesShown, setNoticesShown] = useState(true);
  // What the last drop of files on the board did with each of them (storyboard.md §6).
  const [dropReport, setDropReport] = useState<{ readonly summary: string; readonly lines: readonly string[] } | null>(null);
  // The card size is the one the corkboard shares, when the centre passes it; a board shown without it keeps its own.
  const [ownZoom, setOwnZoom] = useState<ZoomLevel>('M');
  const zoom = zoomProp ?? ownZoom;
  const setZoom = onZoom ?? setOwnZoom;
  const editable = ports?.commitShot !== undefined;
  const selected = cards.find((card) => card.id === selectedId) ?? null;
  const [appliedFocus, setAppliedFocus] = useState<PromptFocus | null>(null);
  const notices = session.imageNotices();

  // The board is the first place a picture is shown, so the session's image check (a dangling reference is dropped, once) runs
  // when it opens. The open has finished loading the project's images by then, so the check reads a complete list.
  useEffect(() => {
    void session.checkImageReferences();
  }, [session]);

  // A check's link from the pack selects its shot, so the editor the link names is the one on screen. A new link is applied
  // while rendering, the way React adjusts state for a changed prop, so the board never shows the previous shot for a frame.
  if (focus !== null && focus !== appliedFocus) {
    setAppliedFocus(focus);
    setSelectedId(focus.shotId);
    setEditMessage(null);
  }

  const step = (card: ShotCard, toIndex: number): void => {
    const planned = moveShotCommand(session.state, card.id, toIndex);
    if (!planned.ok) {
      setMessage(planned.refusal.message);
      return;
    }
    const result = commitShotCommand(session, planned.value, ports);
    if (!result.ok) {
      setMessage(result.message);
      report({ text: result.message, tone: 'error' });
      return;
    }
    setMessage(null);
    setSelectedId(card.id);
  };

  /**
   * A new empty shot at the end of the folder, created by `binder.create` (storyboard.md §3.1) through the same commit as every
   * other storyboard change, and opened for its fields when it lands.
   */
  const newShot = (): void => {
    const planned = newShotParams(session.state, folder.id);
    if (!planned.ok) {
      setMessage(planned.refusal.message);
      return;
    }
    const result = commitShotCommand(session, { name: 'binder.create', params: planned.value }, ports);
    if (!result.ok) {
      setMessage(result.message);
      report({ text: result.message, tone: 'error' });
      return;
    }
    setMessage(null);
    if (result.createdId !== undefined) {
      setSelectedId(result.createdId);
      setEditMessage(null);
    }
  };

  /** A picture the writer chose, dropped or pasted onto a card: read, then imported as that shot's image (storyboard.md §3.1). */
  const picture = async (shotId: string, file: File): Promise<void> => {
    if (ports?.importImage === undefined) {
      setMessage(t`Pictures cannot be added to a shot in this build.`);
      return;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const result = await ports.importImage(shotId, bytes);
    if (!result.ok) {
      setMessage(result.message);
      report({ text: result.message, tone: 'error' });
      return;
    }
    setMessage(null);
  };

  /**
   * The files dropped on the board, not on a card: each is matched to a shot by the number its name starts with, and the matched pictures
   * are imported as one command, so one Undo takes them all back (storyboard.md §6). The notice says what became of every file.
   */
  const dropPictures = async (files: readonly File[]): Promise<void> => {
    if (ports?.importImages === undefined || !editable) {
      setMessage(t`Pictures cannot be added to a shot in this build.`);
      return;
    }
    const verdicts = planPictureDrop(
      files,
      cards.map((card) => ({ id: card.id, number: card.number, title: card.title })),
    );
    const items: { shotId: string; bytes: Uint8Array }[] = [];
    for (const verdict of verdicts) {
      const file = files[verdict.file];
      if (verdict.kind === 'import' && file !== undefined) items.push({ shotId: verdict.shot.id, bytes: new Uint8Array(await file.arrayBuffer()) });
    }
    const commit: DropCommit = items.length === 0 ? { ok: true } : await ports.importImages(items);
    setMessage(null);
    setDropReport(dropReportOf(verdicts, cards.length, commit));
    if (!commit.ok) report({ text: commit.message, tone: 'error' });
  };

  const newShotButton = editable ? (
    <button type="button" className="button is-primary" onClick={newShot}>
      <Trans>New shot</Trans>
    </button>
  ) : null;

  if (cards.length === 0) {
    // The derive action names the one scene this board can derive (derivableSceneOf). Where no scene is named, the copy points to the scene.
    const sceneToDerive = editable && onAgentIntent !== undefined ? derivableSceneOf(session.state, folder) : undefined;
    const derive =
      sceneToDerive === undefined || onAgentIntent === undefined ? null : (
        <button type="button" className="button" onClick={() => onAgentIntent(deriveIntentOf(sceneToDerive))}>
          {t`Derive shots from “${{ title: isolate(sceneToDerive.title) }}”`}
        </button>
      );
    const copy = emptyBoardCopyOf({ editable, canDerive: onAgentIntent !== undefined, scene: sceneToDerive });
    return (
      // A file dropped here is cancelled, so the tab does not open it; there is no shot for it to go on.
      <div
        onDragOver={(event) => {
          if (isFileDrag(event)) event.preventDefault();
        }}
        onDrop={(event) => {
          if (!isFileDrag(event)) return;
          event.preventDefault();
          setMessage('This board has no shots yet, so there is nothing to put the pictures on.');
        }}
      >
        <EmptyState
          title={copy.title}
          actions={
            <>
              {newShotButton}
              {derive}
            </>
          }
        >
          {copy.body}
        </EmptyState>
        {message === null ? null : (
          <p className="drop-note" role="status" aria-live="polite">
            {message}
          </p>
        )}
      </div>
    );
  }

  const animatic = animaticLineOf(session.state, folder.id);
  const dragging = dragId !== null;

  return (
    // A drop of files on the board, outside any card, is the batch import. A card takes the files dropped on it itself, and a card
    // drag is not a file drag, so neither is taken here. Whatever the files are, the tab must not open them.
    <div
      className="sb-board"
      onDragOver={(event) => {
        if (isFileDrag(event)) event.preventDefault();
      }}
      onDrop={(event) => {
        if (!isFileDrag(event)) return;
        event.preventDefault();
        void dropPictures(Array.from(event.dataTransfer.files));
      }}
    >
      <div className="sb-bar">
        <p className="muted">
          {barText(cards.length, animatic.text, editable)}
        </p>
        <div className="sb-bar-controls">
          <ZoomControl zoom={zoom} onZoom={setZoom} labels={SHOT_ZOOM_LABEL} ariaLabel="Shot card size" />
          {newShotButton}
        </div>
      </div>
      {notices.length === 0 || !noticesShown ? null : (
        <div className="sb-notices" role="status">
          <p className="field-note">
            {droppedText(notices.length)}
          </p>
          <ul className="findings" aria-label={t`Image notices`}>
            {notices.map((notice) => (
              <li key={notice}>{notice}</li>
            ))}
          </ul>
          <button type="button" className="button is-quiet" onClick={() => setNoticesShown(false)}>
            <Trans>Dismiss</Trans>
          </button>
        </div>
      )}
      {dropReport === null ? null : (
        <div className="sb-notices" role="status">
          <p className="field-note">{dropReport.summary}</p>
          <ul className="findings" aria-label={t`Pictures dropped on the board`}>
            {dropReport.lines.map((line, index) => (
              <li key={`${index}:${line}`}>{line}</li>
            ))}
          </ul>
          <button type="button" className="button is-quiet" onClick={() => setDropReport(null)}>
            <Trans>Dismiss</Trans>
          </button>
        </div>
      )}
      <div className={`sb-workspace${editable ? ' has-editor' : ''}`}>
        <ol className={`cards zoom-${zoom} sb-cards`} aria-label={accessibleText(t`Shots in ${{ title: isolate(folder.title) }}`)}>
          {cards.map((card) => (
            <li key={card.id} className="card-slot">
              <ShotCardView
                card={card}
                zoom={zoom}
                selected={card.id === selected?.id}
                editable={editable}
                assets={ports?.assets}
                dropping={dropId === card.id && dragging && dragId !== card.id}
                onSelect={() => {
                  setSelectedId(card.id);
                  setEditMessage(null);
                }}
                onStep={(delta) => step(card, card.index + delta)}
                onOpenImage={(url, opener) => setLightbox({ url, title: card.title, opener })}
                onPicture={(file) => void picture(card.id, file)}
                onShotDragStart={(event) => {
                  // Keep the source synchronously as well as in DataTransfer: some engines expose a reduced type list during dragover.
                  activeDragId.current = card.id;
                  event.dataTransfer.setData(SHOT_DRAG_TYPE, card.id);
                  event.dataTransfer.effectAllowed = 'move';
                  setDragId(card.id);
                }}
                onShotDragOver={(event) => {
                  if (activeDragId.current === null && !isShotDrag(event)) return;
                  event.preventDefault();
                  setDropId(card.id);
                }}
                onShotDrop={(event) => {
                  if (activeDragId.current === null && !isShotDrag(event)) return;
                  event.preventDefault();
                  const movedId = event.dataTransfer.getData(SHOT_DRAG_TYPE) || activeDragId.current;
                  const moved = cards.find((candidate) => candidate.id === movedId);
                  activeDragId.current = null;
                  setDragId(null);
                  setDropId(null);
                  if (moved !== undefined && moved.id !== card.id) step(moved, card.index);
                }}
                onShotDragEnd={() => {
                  activeDragId.current = null;
                  setDragId(null);
                  setDropId(null);
                }}
              />
            </li>
          ))}
        </ol>
        {editable && selected !== null ? (
          <ShotEditor
            key={selected.id}
            session={session}
            card={selected}
            folderId={folder.id}
            ports={ports}
            assets={assetRecords}
            pictures={pictureList.listing}
            focus={focus !== null && focus.shotId === selected.id ? focus : null}
            message={editMessage}
            onMessage={setEditMessage}
            onPicture={(file) => void picture(selected.id, file)}
          />
        ) : null}
      </div>
      {message === null ? null : (
        <p className="drop-note" role="status" aria-live="polite">
          {message}
        </p>
      )}
      {lightbox === null ? null : (
        <ShotLightbox url={lightbox.url} title={lightbox.title} returnFocusTo={lightbox.opener} onClose={() => setLightbox(null)} />
      )}
    </div>
  );
}


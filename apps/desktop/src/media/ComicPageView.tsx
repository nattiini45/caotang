/**
 * The comic page editor — comics.md §3.3. An SVG page at the trim size: the eight layout templates, panel drag and
 * resize with gutter snapping (`snapMove`/`snapResize`), panel add and remove, pictures dropped, pasted or chosen onto
 * a panel (`asset.importBatch` + `comic.setPage`), balloons of all seven kinds drawn from the same `balloonGeometry`
 * the comic PDF reads, and explicit reading-order controls. Every gesture is one guarded `comic.setPage` — the whole
 * page value over the one it replaces as `expect` — so each is undoable and a page that changed since it was read is
 * refused, not overwritten. Keyboard alternatives exist for every gesture, and focus stays on the element it was on.
 * The gestures themselves are planned in `comic-gestures.ts`; the shapes are drawn by `ComicShapes.tsx` and the
 * selection is edited in `ComicInspectors.tsx`.
 *
 * The paper round trip (§3.4) lands here too: photographs dropped or pasted on the sheet return by their file-name
 * number as one reviewed batch, each stored as the page's source link, with its proposed panel crops reviewed against
 * the photograph before any panel claims art.
 */

import { isolate } from '@caotang/i18n';
import { accessibleText } from '../i18n/accessible-text.js';
import { plural, t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useMemo, useRef, useState, type ReactNode } from 'react';

import './comic-page.css';

import {
  FULL_RECT,
  TEMPLATE_IDS,
  isTemplateId,
  loadComicPage,
  type ComicPage,
  type Point,
  type Rect,
} from '@caotang/comic';
import { nodeById, type TreeNode } from '@caotang/store';

import { isImeEnter, layoutLetter } from '../app/keymap.js';
import type { ProjectSession } from '../app/session.js';
import { explain } from '../components/actions.js';
import { ConfirmDialog, EmptyState, useReport, useSession } from '../components/shared.js';
import { ComicPhotoReturn, type PhotoReview } from './ComicPhotoReturn.js';
import { BalloonInspector, PanelInspector, templateLabelOf } from './ComicInspectors.js';
import { ComicSheet } from './comic/ComicSheet.js';
import { useComicLetteringFaces } from './comic/useComicLettering.js';
import { useComicPhotoReturn } from './comic/useComicPhotoReturn.js';
import {
  arrowStepOf,
  draggedTo,
  droppedPage,
  shapeRect,
  withShapeMoved,
  withShapeRect,
  withShapeRemoved,
  type Drag,
  type ShapeRef,
} from './comic-gestures.js';
import {
  KEY_STEP,
  comicBookOf,
  comicPageNodesOf,
  drawnPageOf,
  liveOfMm,
  movedPanelRect,
  pagePlaceOf,
  pageSourceLinksOf,
  scriptFromPagesCommand,
  scriptLinkOf,
  setBookDirectionCommand,
  setPageCommand,
  withBalloonAdded,
  withPanelAdded,
  withPanelPicture,
  withTemplate,
  type ScriptFromPagesCommand,
} from './comic-model.js';
import { IMPORT_SOURCE, fileTargetHandlers, takeChosenFiles, usePictureImporter } from './picture-hooks.js';

/* lingui-set comment="The comic page editor. Interpolated values: title is the page's own title; scriptTitle is the writer's own title of the book's script; revision is the script's revision number; name is a file the writer chose; number and count are page or panel numbers; label is a picture's caption or file name; counts are numbers grouped for the formatter locale." */
export interface ComicPageViewProps {
  readonly session: ProjectSession;
  /** The comic page node. */
  readonly node: TreeNode;
}

export function ComicPageView({ session, node }: ComicPageViewProps): ReactNode {
  useLingui();
  useSession(session);
  const report = useReport();
  const importer = usePictureImporter(session);
  useComicLetteringFaces();

  const tree = session.state.manifest.tree;
  const page = nodeById(session.state, node.id) ?? node;
  const book = comicBookOf(tree, page.id);
  const bookPages = book === undefined ? [] : comicPageNodesOf(tree, book.id);
  const drawn = useMemo(() => drawnPageOf(page.comicPage, book?.comic), [page.comicPage, book?.comic]);
  const loaded = useMemo(() => loadComicPage(page.comicPage).value, [page.comicPage]);
  const place = pagePlaceOf(tree, page);
  const version = session.assetsVersion();

  const svgRef = useRef<SVGSVGElement | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const panelInputRef = useRef<HTMLInputElement | null>(null);
  const [selected, setSelected] = useState<ShapeRef | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [review, setReview] = useState<PhotoReview | null>(null);
  /** The script write the writer is being asked to confirm, frozen with the script revision it was planned against. */
  const [scriptPlan, setScriptPlan] = useState<ScriptFromPagesCommand | null>(null);
  const scriptLink = book === undefined ? undefined : scriptLinkOf(session.state, book);

  const sourceLinks = useMemo(() => pageSourceLinksOf(session.state.manifest.assetLinks, page.id), [session.state.manifest.assetLinks, page.id]);

  const fail = (message: string): void => {
    setNotice(message);
    report({ text: message, tone: 'error' });
  };
  const sheetFiles = useComicPhotoReturn({ session, importer, bookPages, fail, onReview: setReview });

  /** One guarded `comic.setPage`: the whole new page over the stored value (or `expect`), which a page that changed since refuses. */
  const writePage = (target: TreeNode, next: ComicPage, expect?: unknown): string | null => {
    const command = setPageCommand(target, next, expect);
    const outcome = session.dispatch(command.name, command.params);
    return outcome.ok ? null : explain(outcome.error);
  };

  const commit = (next: ComicPage): void => {
    const refusal = writePage(nodeById(session.state, node.id) ?? node, next);
    if (refusal === null) setNotice(null);
    else fail(refusal);
  };

  const toLive = (event: { readonly clientX: number; readonly clientY: number }): Point => {
    const svg = svgRef.current;
    if (svg === null) return liveOfMm(drawn, 0, 0);
    const box = svg.getBoundingClientRect();
    return liveOfMm(drawn, ((event.clientX - box.left) / box.width) * drawn.width, ((event.clientY - box.top) / box.height) * drawn.height);
  };

  /* ---------------------------------------------------------------- *
   * Pointer gestures: one command at pointer-up, snapped while dragging
   * ---------------------------------------------------------------- */

  /**
   * Starts a drag from a press of the main button. A press that grabs a shape is the writer's choice of it: `preventDefault` stops the
   * browser's own focus-on-press, so `choose` selects and focuses it here.
   */
  const beginDrag = (event: React.PointerEvent, start: (at: Point) => Drag, choose?: ShapeRef): void => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    (event.currentTarget as Element).setPointerCapture(event.pointerId);
    if (choose !== undefined) {
      setSelected(choose);
      (event.currentTarget as SVGElement).focus({ preventScroll: true });
    }
    setDrag(start(toLive(event)));
  };

  const onDragMove = (event: React.PointerEvent): void => {
    if (drag !== null) setDrag(draggedTo(loaded, drag, toLive(event)));
  };

  const onDragEnd = (): void => {
    if (drag === null) return;
    setDrag(null);
    const next = droppedPage(loaded, drag);
    if (next !== null) commit(next);
  };

  /* ---------------------------------------------------------------- *
   * Keyboard alternatives for every gesture
   * ---------------------------------------------------------------- */

  /** The arrows move a shape, with Shift resize it and with Alt change its reading order; Delete removes it; B adds a balloon to a panel and T edits a balloon's text. */
  const onShapeKey = (event: React.KeyboardEvent, target: ShapeRef, rect: Rect): void => {
    const arrow = arrowStepOf(event.key);
    if (arrow !== undefined) {
      event.preventDefault();
      if (event.altKey) commit(withShapeMoved(loaded, target, arrow.offset));
      else commit(withShapeRect(loaded, target, shapeRect(loaded, target.panelId, rect, event.shiftKey ? arrow.edges : null, arrow.dx * KEY_STEP, arrow.dy * KEY_STEP, true)));
      return;
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      commit(withShapeRemoved(loaded, target));
      if (target.kind === 'balloon') {
        setSelected({ kind: 'panel', panelId: target.panelId });
        return;
      }
      setSelected(null);
      svgRef.current?.focus();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey || isImeEnter(event.nativeEvent)) return;
    const letter = layoutLetter(event.key, event.code);
    if (target.kind === 'panel' && letter === 'b') {
      event.preventDefault();
      commit(withBalloonAdded(loaded, target.panelId, 'speech'));
    } else if (target.kind === 'balloon' && letter === 't') {
      event.preventDefault();
      document.getElementById(`comic-balloon-text-${target.balloonId}`)?.focus();
    }
  };

  /* ---------------------------------------------------------------- *
   * Pictures: drop, paste or choose onto a panel; the sheet takes the numbered photo return
   * ---------------------------------------------------------------- */

  const placePictureOnPanel = async (panelId: string, files: readonly File[]): Promise<void> => {
    if (files.length === 0) return;
    const result = await importer.importFiles(files, { source: IMPORT_SOURCE });
    const assetId = result.assetIds[0];
    if (result.status !== 'imported' || assetId === undefined) {
      if (result.message !== undefined) fail(result.message);
      return;
    }
    const fresh = loadComicPage((nodeById(session.state, node.id) ?? node).comicPage).value;
    commit(withPanelPicture(fresh, panelId, assetId, FULL_RECT));
  };

  /* ---------------------------------------------------------------- *
   * Toolbar gestures
   * ---------------------------------------------------------------- */

  const onTemplate = (value: string): void => {
    if (!isTemplateId(value)) return;
    commit(withTemplate(loaded, value, drawn.direction, loaded.size));
  };

  const onDirection = (value: string): void => {
    if (book === undefined || (value !== 'ltr' && value !== 'rtl')) return;
    const command = setBookDirectionCommand(book, value);
    const outcome = session.dispatch(command.name, command.params);
    if (!outcome.ok) fail(explain(outcome.error));
  };

  const onAddPanel = (): void => {
    const snapped = movedPanelRect(loaded, '__new__', [0.25, 0.25, 0.5, 0.5]);
    commit(withPanelAdded(loaded, snapped));
  };

  const onAskScript = (): void => {
    if (book === undefined) return;
    const fresh = nodeById(session.state, book.id) ?? book;
    const command = scriptFromPagesCommand(fresh, scriptLinkOf(session.state, fresh), comicPageNodesOf(session.state.manifest.tree, fresh.id).length);
    if (command !== null) setScriptPlan(command);
  };

  /** Writes against the script revision the confirmation named, not the one the script has by the time Confirm is pressed. */
  const onConfirmScript = (): void => {
    const command = scriptPlan;
    setScriptPlan(null);
    if (command === null) return;
    const outcome = session.dispatch(command.name, command.params);
    if (outcome.ok) report({ text: t`The script was written from the pages. Undo puts it back as it was.`, tone: 'info' });
    else fail(explain(outcome.error));
  };

  /** The review's placement writes against the page value the review read when it opened. */
  const commitReviewPage = (pageId: string, next: ComicPage, expect: unknown): string | null => {
    const target = nodeById(session.state, pageId);
    return target === undefined ? t`The page is no longer in the project.` : writePage(target, next, expect);
  };

  /* ---------------------------------------------------------------- *
   * Render
   * ---------------------------------------------------------------- */

  if (book === undefined) {
    return (
      <EmptyState title={t`${{ title: isolate(page.title) }} is not in a comic book`}>
        <Trans>A comic page belongs to a comic book. Move it into one, or choose another item.</Trans>
      </EmptyState>
    );
  }

  const selectedPanel = selected === null ? undefined : loaded.panels.find((panel) => panel.id === selected.panelId);
  const selectedBalloon = selected?.kind === 'balloon' ? selectedPanel?.balloons.find((balloon) => balloon.id === selected.balloonId) : undefined;

  const scriptBroken = scriptLink?.kind === 'broken';
  const panels = drawn.panels.length;
  const balloons = drawn.panels.reduce((total, panel) => total + panel.balloons.length, 0);
  const pictures = drawn.panels.filter((panel) => panel.assetId !== undefined).length;
  const sources = sourceLinks.length;
  const summary = t`${plural(panels, { one: '# panel', other: '# panels' })}, ${plural(balloons, { one: '# balloon', other: '# balloons' })}, ${plural(pictures, { one: '# picture', other: '# pictures' })}`;


  return (
    <section className="media-view comic-view" aria-label={accessibleText(t`Comic page ${{ title: isolate(page.title) }}`)}>
      <header className="media-head">
        <div>
          <span className="badge">{t`Page ${{ number: place.number }} of ${{ count: place.count }}`}</span>
          <span className="badge">{drawn.direction === 'rtl' ? t`Reads right to left` : t`Reads left to right`}</span>
          {sources === 0 ? null : <span className="badge">{t`${plural(sources, { one: '# source photo', other: '# source photos' })}`}</span>}
          <h2 className="media-title">{page.title}</h2>
        </div>
        <div className="comic-tools">
          <label className="comic-field">
            <span>{t`Layout`}</span>
            <select aria-label={t`Page layout template`} value={isTemplateId(loaded.layout) ? loaded.layout : ''} onChange={(event) => onTemplate(event.target.value)}>
              {!isTemplateId(loaded.layout) && loaded.layout !== undefined ? <option value="">{loaded.layout}</option> : null}
              {TEMPLATE_IDS.map((id) => (
                <option key={id} value={id}>
                  {templateLabelOf(id)}
                </option>
              ))}
            </select>
          </label>
          <label className="comic-field">
            <span>{t`Reading direction`}</span>
            <select aria-label={t`Reading direction`} value={drawn.direction} onChange={(event) => onDirection(event.target.value)}>
              <option value="ltr">{t`Reads left to right`}</option>
              <option value="rtl">{t`Reads right to left`}</option>
            </select>
          </label>
          <button type="button" className="button" onClick={onAddPanel}>
            <Trans>Add panel</Trans>
          </button>
          <button type="button" className="button" onClick={() => photoInputRef.current?.click()}>
            <Trans>Return photographs…</Trans>
          </button>
          <button type="button" className="button" disabled={scriptBroken || bookPages.length === 0} onClick={onAskScript}>
            <Trans>Write the script from the pages…</Trans>
          </button>
          <input
            ref={photoInputRef}
            type="file"
            accept="image/*"
            multiple
            className="comic-file-input"
            aria-label={t`Choose the photographed pages`}
            onChange={(event) => void sheetFiles(takeChosenFiles(event.target))}
          />
        </div>
      </header>
      <p className="muted comic-note">
        <Trans>
          Drag a panel to move it and an edge to resize it; both snap to the gutters. Every change is one undoable step. Arrow keys move the focused panel or balloon, Shift with the arrows resizes, Alt with up and down changes the reading order, Delete removes, B adds a balloon, T edits a balloon's text, and the tail buttons below a selected balloon aim its tail. Drop, paste or choose a picture on a panel to place its art; drop numbered photographs of printed pages on the sheet to return them.
        </Trans>
      </p>
      {scriptBroken ? (
        <p className="comic-notice" role="status">
          <Trans>The script for this book is no longer in the project. Choose a script, or work from the pages.</Trans>
        </p>
      ) : null}
      {notice === null ? null : (
        <p className="comic-notice" role="alert">
          {notice}
        </p>
      )}
      <ConfirmDialog
        open={scriptPlan !== null}
        title={scriptPlan?.params.expectedRevision !== undefined ? t`Replace the script with one written from the pages?` : t`Write a script from the pages?`}
        confirmLabel={t`Write the script`}
        onCancel={() => setScriptPlan(null)}
        onConfirm={onConfirmScript}
      >
        {scriptPlan?.params.expectedRevision === undefined ? (
          <p>
            <Trans>A new comic script is made from the panels and balloons on this book's pages and linked to the book. Pictures are never copied into it.</Trans>
          </p>
        ) : (
          <>
            <p>
              {t`The script ${{ scriptTitle: isolate(scriptLink?.kind === 'linked' ? scriptLink.title : '') }} is rewritten from the panels and balloons on this book's pages. Pictures are never copied into it.`}
            </p>
            <p>
              {t`It is only replaced if it is still at revision ${{ revision: scriptPlan.params.expectedRevision }}, the one read for this question. If you or the agent changed it since, nothing is written and you can ask again.`}
            </p>
          </>
        )}
        <p>
          <Trans>Undo restores the script as it was, or removes the new one.</Trans>
        </p>
      </ConfirmDialog>
      <div className="comic-sheet-wrap" {...fileTargetHandlers((files) => void sheetFiles(files))}>
        <ComicSheet
          session={session}
          pageId={page.id}
          loaded={loaded}
          drawn={drawn}
          selected={selected}
          drag={drag}
          version={version}
          svgRef={svgRef}
          summary={summary}
          onSelect={setSelected}
          beginDrag={beginDrag}
          onDragMove={onDragMove}
          onDragEnd={onDragEnd}
          onShapeKey={onShapeKey}
          placePictureOnPanel={placePictureOnPanel}
        />
        {review === null ? null : (
          <ComicPhotoReturn session={session} review={review} onReview={setReview} onClose={() => setReview(null)} commitPage={commitReviewPage} />
        )}
      </div>

      {selectedPanel === undefined ? null : selectedBalloon !== undefined ? (
        <BalloonInspector key={selectedBalloon.id} panel={selectedPanel} balloon={selectedBalloon} loaded={loaded} commit={commit} setSelected={setSelected} />
      ) : (
        <PanelInspector
          panel={selectedPanel}
          loaded={loaded}
          sources={sourceLinks}
          commit={commit}
          setSelected={setSelected}
          panelInputRef={panelInputRef}
          placePicture={(files) => void placePictureOnPanel(selectedPanel.id, files)}
        />
      )}

      <p className="muted">{summary}</p>
      {importer.dialog}
    </section>
  );
}

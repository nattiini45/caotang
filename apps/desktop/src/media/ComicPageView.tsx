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
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import './comic-page.css';

import {
  BANGERS_FAMILY,
  COMIC_NEUE_FAMILY,
  FULL_RECT,
  TEMPLATE_IDS,
  isTemplateId,
  loadComicPage,
  planPhotoReturn,
  type ComicPage,
  type PhotoReturnPlan,
  type Point,
  type Rect,
} from '@caotang/comic';
import { nodeById, type TreeNode } from '@caotang/store';

import { isImeEnter, layoutLetter } from '../app/keymap.js';
import type { ProjectSession } from '../app/session.js';
import { explain } from '../components/actions.js';
import { ConfirmDialog, EmptyState, useReport, useSession } from '../components/shared.js';
import { ComicPhotoReturn, emptyReview, pictureLabelOf, type PhotoReturnEntry, type PhotoReview } from './ComicPhotoReturn.js';
import { BalloonInspector, PanelInspector, balloonKindLabelOf, templateLabelOf } from './ComicInspectors.js';
import { BalloonShape, Handles, PanelArt } from './ComicShapes.js';
import {
  arrowStepOf,
  draggedRectOf,
  draggedTo,
  droppedPage,
  sameShape,
  shapeDrag,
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
  rectOfLive,
  scriptFromPagesCommand,
  scriptLinkOf,
  setBookDirectionCommand,
  setPageCommand,
  withBalloonAdded,
  withPanelAdded,
  withPanelPicture,
  withTemplate,
  type DrawnBalloon,
  type DrawnPanel,
  type DrawnRect,
  type ScriptFromPagesCommand,
} from './comic-model.js';
import { IMPORT_SOURCE, fileTargetHandlers, usePictureImporter } from './picture-hooks.js';

/* lingui-set comment="The comic page editor. Interpolated values: title is the page's own title; scriptTitle is the writer's own title of the book's script; revision is the script's revision number; name is a file the writer chose; number and count are page or panel numbers; label is a picture's caption or file name; counts are numbers grouped for the formatter locale." */
export interface ComicPageViewProps {
  readonly session: ProjectSession;
  /** The comic page node. */
  readonly node: TreeNode;
}

/** Registers the vendored lettering faces for the editor, best effort: when a face cannot load, the CSS fallback stack renders the balloons anyway. */
function useComicLetteringFaces(): void {
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const add = async (family: string, load: () => Promise<{ default: string }>): Promise<void> => {
      try {
        const { default: url } = await load();
        const response = await fetch(url);
        if (!response.ok) return;
        const face = new FontFace(family, await response.arrayBuffer());
        await face.load();
        document.fonts.add(face);
      } catch {
        // A face that did not load falls back to the CSS stack, so the page still renders.
      }
    };
    void Promise.all([
      add(COMIC_NEUE_FAMILY, () => import('@caotang/font-comic-lettering/ComicNeue-Regular.woff?url')),
      add(BANGERS_FAMILY, () => import('@caotang/font-comic-lettering/Bangers-Regular.woff?url')),
    ]);
  }, []);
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

  const planRefusalText = (plan: Extract<PhotoReturnPlan, { ok: false }>, count: number): string => {
    const parts = plan.refusals.map((refusal) => {
      if (refusal.reason === 'no-number') return t`${{ name: isolate(refusal.name) }} has no page number in its file name, like 0012.jpg`;
      if (refusal.reason === 'duplicate-page') return t`${{ name: isolate(refusal.name) }} names page ${{ number: refusal.pageNumber ?? 0 }}, and another file in this batch already names it`;
      return t`${{ name: isolate(refusal.name) }} names page ${{ number: refusal.pageNumber ?? 0 }}, which this book does not have (${{ count }} pages)`;
    });
    return `${t`Nothing was imported.`} ${parts.join(' ')}`;
  };

  /** The numbered photo return: one reviewed batch, each photograph the page's source by its file-name number. */
  const startPhotoReturn = async (files: readonly File[], assignments: readonly { readonly name: string; readonly pageNumber: number }[]): Promise<void> => {
    const result = await importer.importFiles(files, { source: IMPORT_SOURCE });
    if (result.status !== 'imported') {
      if (result.message !== undefined) fail(result.message);
      return;
    }
    const skipped = new Set(result.skipped.map((skip) => skip.name));
    const byName = new Map<string, string>();
    let index = 0;
    for (const file of files) {
      if (skipped.has(file.name)) continue;
      const assetId = result.assetIds[index];
      index += 1;
      if (assetId !== undefined) byName.set(file.name, assetId);
    }
    const entries: PhotoReturnEntry[] = [];
    for (const assignment of assignments) {
      const assetId = byName.get(assignment.name);
      const target = bookPages[assignment.pageNumber - 1];
      if (assetId === undefined || target === undefined) continue;
      const outcome = session.dispatch('asset.link', { assetId, target: { kind: 'node', nodeId: target.id }, role: 'source' });
      if (!outcome.ok) {
        fail(explain(outcome.error));
        continue;
      }
      const record = (session.state.manifest.assets ?? []).find((candidate) => candidate.id === assetId);
      entries.push({ pageId: target.id, pageNumber: assignment.pageNumber, assetId, name: assignment.name, label: pictureLabelOf(record) });
    }
    if (entries.length > 0) setReview(emptyReview(entries, tree));
  };

  const sheetFiles = async (files: readonly File[]): Promise<void> => {
    if (files.length === 0 || bookPages.length === 0) return;
    const plan = planPhotoReturn(files.map((file) => file.name), bookPages.length);
    if (!plan.ok) {
      fail(planRefusalText(plan, bookPages.length));
      return;
    }
    await startPhotoReturn(files, plan.assignments);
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

  /** Where a shape is drawn: where the drag holds it, else where the page has it. */
  const rectOf = (target: ShapeRef, shape: DrawnRect): DrawnRect => {
    const dragged = draggedRectOf(drag, target);
    return dragged === undefined ? shape : rectOfLive(drawn, dragged);
  };

  const panelLabel = (panel: DrawnPanel): string => {
    const state = panel.assetId === undefined ? t`empty` : t`with panel art`;
    return t`Panel ${{ number: panel.number }} of ${{ count: drawn.panels.length }}, ${{ state: state }} — drag to move, Shift with the arrow keys resizes, Alt with up and down changes the reading order, Delete removes, B adds a balloon`;
  };

  const balloonLabel = (panel: DrawnPanel, balloon: DrawnBalloon): string =>
    t`Balloon ${{ number: panel.balloons.findIndex((candidate) => candidate.id === balloon.id) + 1 }} of ${{ count: panel.balloons.length }} on panel ${{ panelNumber: panel.number }}, ${{ kind: balloonKindLabelOf(balloon.kind) }} — drag to move, T edits the text, Delete removes`;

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
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              event.target.value = '';
              void sheetFiles(files);
            }}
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
        <svg
          ref={svgRef}
          className="comic-sheet"
          viewBox={`0 0 ${drawn.width} ${drawn.height}`}
          role="img"
          aria-label={summary}
          preserveAspectRatio="xMidYMin meet"
          tabIndex={-1}
        >
          <defs>
            {drawn.panels.map((panel) => (
              <clipPath key={panel.id} id={`comic-clip-${page.id}-${panel.id}`}>
                <rect x={panel.x} y={panel.y} width={panel.width} height={panel.height} />
              </clipPath>
            ))}
          </defs>
          <rect className="comic-trim" x={0} y={0} width={drawn.width} height={drawn.height} />
          <rect className="comic-live" x={drawn.live.x} y={drawn.live.y} width={drawn.live.width} height={drawn.live.height} />
          {drawn.panels.map((drawnPanel) => {
            const panel = loaded.panels.find((candidate) => candidate.id === drawnPanel.id);
            const target: ShapeRef = { kind: 'panel', panelId: drawnPanel.id };
            const rect = rectOf(target, drawnPanel);
            const isSelected = sameShape(selected, target);
            return (
              <g
                key={drawnPanel.id}
                className={`comic-panel-g${isSelected ? ' is-selected' : ''}`}
                tabIndex={0}
                role="button"
                aria-label={panel === undefined ? t`Panel ${{ number: drawnPanel.number }}` : panelLabel(drawnPanel)}
                onFocus={(event) => {
                  if (event.target === event.currentTarget) setSelected(target);
                }}
                onPointerDown={(event) => {
                  if (panel !== undefined) beginDrag(event, (at) => shapeDrag(target, panel.rect, null, at), target);
                }}
                onPointerMove={onDragMove}
                onPointerUp={onDragEnd}
                onKeyDown={(event) => {
                  if (panel !== undefined) onShapeKey(event, target, panel.rect);
                }}
                {...fileTargetHandlers((files) => void placePictureOnPanel(drawnPanel.id, files), true)}
              >
                <title>{t`Panel ${{ number: drawnPanel.number }}`}</title>
                {panel !== undefined && panel.assetId !== undefined ? (
                  <PanelArt session={session} assetId={panel.assetId} crop={panel.crop} panel={rect} clipId={`comic-clip-${page.id}-${panel.id}`} version={version} />
                ) : (
                  <rect className="comic-panel-placeholder" x={rect.x} y={rect.y} width={rect.width} height={rect.height} />
                )}
                {panel !== undefined && panel.assetId === undefined ? (
                  <foreignObject className="comic-panel-note is-empty" x={rect.x} y={rect.y} width={rect.width} height={rect.height}>
                    <div className="comic-panel-empty">
                      <Trans>This panel is empty. Drop, paste or choose a picture to add art.</Trans>
                    </div>
                  </foreignObject>
                ) : null}
                <rect
                  className={`comic-panel-frame${panel?.border === 'none' ? ' is-borderless' : panel?.border === 'bold' ? ' is-bold' : ''}`}
                  x={rect.x}
                  y={rect.y}
                  width={rect.width}
                  height={rect.height}
                />
                <text className="comic-panel-number" x={rect.x + 2} y={rect.y + 7}>
                  {drawnPanel.number}
                </text>
                {isSelected && panel !== undefined ? <Handles rect={rect} onStart={(event, edges) => beginDrag(event, (at) => shapeDrag(target, panel.rect, edges, at))} /> : null}
              </g>
            );
          })}
          {drawn.panels.map((drawnPanel) => {
            const panel = loaded.panels.find((candidate) => candidate.id === drawnPanel.id);
            if (panel === undefined) return null;
            return panel.balloons.map((balloon) => {
              const drawnBalloon = drawnPanel.balloons.find((candidate) => candidate.id === balloon.id);
              if (drawnBalloon === undefined) return null;
              const target: ShapeRef = { kind: 'balloon', panelId: panel.id, balloonId: balloon.id };
              const rect = rectOf(target, drawnBalloon);
              const isSelected = sameShape(selected, target);
              return (
                <g
                  key={balloon.id}
                  className={`comic-balloon-g${isSelected ? ' is-selected' : ''}`}
                  tabIndex={0}
                  role="button"
                  aria-label={balloonLabel(drawnPanel, drawnBalloon)}
                  onFocus={(event) => {
                    if (event.target === event.currentTarget) setSelected(target);
                  }}
                  onPointerDown={(event) => beginDrag(event, (at) => shapeDrag(target, balloon.rect, null, at), target)}
                  onPointerMove={onDragMove}
                  onPointerUp={onDragEnd}
                  onKeyDown={(event) => onShapeKey(event, target, balloon.rect)}
                >
                  <BalloonShape balloon={drawnBalloon} rect={rect} />
                  {/* The press target: the outline and lettering take no pointer events, and WebKit does not hit-test a
                      foreignObject whose content opts out, so without this the balloon cannot be grabbed there. */}
                  <rect className="comic-balloon-hit" x={rect.x} y={rect.y} width={rect.width} height={rect.height} aria-hidden="true" />
                  {drawnBalloon.tail !== undefined && isSelected ? (
                    <circle
                      className="comic-tail-handle"
                      cx={drawnBalloon.tail.tip[0]}
                      cy={drawnBalloon.tail.tip[1]}
                      r={2.4}
                      tabIndex={-1}
                      aria-label={t`Tail target — drag to aim it, or use the tail buttons below the page`}
                      onPointerDown={(event) => beginDrag(event, (at) => ({ kind: 'tail', panelId: panel.id, balloonId: balloon.id, current: at }))}
                    />
                  ) : null}
                  {isSelected ? <Handles rect={rect} onStart={(event, edges) => beginDrag(event, (at) => shapeDrag(target, balloon.rect, edges, at))} /> : null}
                  <foreignObject x={drawnBalloon.textBox.x} y={drawnBalloon.textBox.y} width={drawnBalloon.textBox.width} height={drawnBalloon.textBox.height}>
                    <div
                      className={`comic-balloon-text${drawnBalloon.fontRole === 'sfx' ? ' is-sfx' : ''}${drawnBalloon.italic ? ' is-italic' : ''}`}
                      dir="auto"
                    >
                      {balloon.text}
                    </div>
                  </foreignObject>
                </g>
              );
            });
          })}
        </svg>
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

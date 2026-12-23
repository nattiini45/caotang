/**
 * The comic page editor's working sheet (comics.md §3.3): the SVG page with each panel's art or empty note, its frame
 * and number, the balloons drawn by ComicShapes and the resize handles and tail target of the selected shape. Each shape
 * selects on focus and starts a drag on press; its picture handlers call back to the view for a picture dropped or pasted.
 */

import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode, RefObject } from 'react';

import type { ComicPage, Point, Rect } from '@caotang/comic';

import type { ProjectSession } from '../../app/session.js';
import { balloonKindLabelOf } from '../ComicInspectors.js';
import { BalloonShape, Handles, PanelArt } from '../ComicShapes.js';
import { draggedRectOf, sameShape, shapeDrag, type Drag, type ShapeRef } from '../comic-gestures.js';
import { rectOfLive, type DrawnBalloon, type DrawnPage, type DrawnPanel, type DrawnRect } from '../comic-model.js';
import { fileTargetHandlers } from '../picture-hooks.js';

/* lingui-set comment="The comic page editor. Interpolated values: title is the page's own title; scriptTitle is the writer's own title of the book's script; revision is the script's revision number; name is a file the writer chose; number and count are page or panel numbers; label is a picture's caption or file name; counts are numbers grouped for the formatter locale." */
export interface ComicSheetProps {
  readonly session: ProjectSession;
  readonly pageId: string;
  readonly loaded: ComicPage;
  readonly drawn: DrawnPage;
  readonly selected: ShapeRef | null;
  readonly drag: Drag | null;
  readonly version: number;
  readonly svgRef: RefObject<SVGSVGElement | null>;
  /** The reading of the page, for the svg's accessible name. */
  readonly summary: string;
  readonly onSelect: (target: ShapeRef) => void;
  readonly beginDrag: (event: ReactPointerEvent, start: (at: Point) => Drag, choose?: ShapeRef) => void;
  readonly onDragMove: (event: ReactPointerEvent) => void;
  readonly onDragEnd: () => void;
  readonly onShapeKey: (event: ReactKeyboardEvent, target: ShapeRef, rect: Rect) => void;
  readonly placePictureOnPanel: (panelId: string, files: readonly File[]) => Promise<void>;
}

export function ComicSheet({
  session,
  pageId,
  loaded,
  drawn,
  selected,
  drag,
  version,
  svgRef,
  summary,
  onSelect,
  beginDrag,
  onDragMove,
  onDragEnd,
  onShapeKey,
  placePictureOnPanel,
}: ComicSheetProps): ReactNode {
  useLingui();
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
              <clipPath key={panel.id} id={`comic-clip-${pageId}-${panel.id}`}>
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
                  if (event.target === event.currentTarget) onSelect(target);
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
                  <PanelArt session={session} assetId={panel.assetId} crop={panel.crop} panel={rect} clipId={`comic-clip-${pageId}-${panel.id}`} version={version} />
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
                    if (event.target === event.currentTarget) onSelect(target);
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
  );
}
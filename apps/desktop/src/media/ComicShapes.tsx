/**
 * What the comic page editor draws on its SVG sheet (comics.md §3.3): a balloon's outline, tail and thought circles from the same
 * `balloonGeometry` the comic PDF reads, a panel's picture clipped to its frame, and the resize handles of the selected shape.
 */

import { t } from '@lingui/core/macro';
import type { ReactNode } from 'react';

import { cloudPathOps, type Rect, type ResizeEdges } from '@caotang/comic';

import type { ProjectSession } from '../app/session.js';
import { imagePlacementOf, type DrawnBalloon, type DrawnRect } from './comic-model.js';
import { usePictureImage } from './picture-hooks.js';

/* lingui-set comment="The comic page editor. Interpolated values: title is the page's own title; scriptTitle is the writer's own title of the book's script; revision is the script's revision number; name is a file the writer chose; number and count are page or panel numbers; label is a picture's caption or file name; counts are numbers grouped for the formatter locale." */

const PAPER = 'var(--comic-paper, var(--raised))';
const STROKE_WIDTHS: Readonly<Record<DrawnBalloon['stroke'], number>> = { bold: 1.1, normal: 0.55, none: 0 };

/** One balloon's outline, tail and thought circles, from the drawn geometry the comic PDF reads. */
export function BalloonShape({ balloon, rect }: { readonly balloon: DrawnBalloon; readonly rect: DrawnRect }): ReactNode {
  const strokeWidth = STROKE_WIDTHS[balloon.stroke];
  const dash = balloon.dash === undefined ? undefined : `${balloon.dash[0] * strokeWidth} ${balloon.dash[1] * strokeWidth}`;
  const paint = { className: 'comic-balloon-shape', fill: PAPER, stroke: 'var(--ink)', strokeWidth, strokeDasharray: dash, strokeLinejoin: 'round' } as const;
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  const outlines: Readonly<Record<string, () => ReactNode>> = {
    ellipse: () => <ellipse cx={cx} cy={cy} rx={rect.width / 2} ry={rect.height / 2} {...paint} />,
    rect: () => <rect x={rect.x} y={rect.y} width={rect.width} height={rect.height} {...paint} />,
    // The scalloped outline of a thought balloon: the same path the comic PDF draws.
    cloud: () => <path d={cloudPathOps(cx, cy, rect.width / 2, rect.height / 2, balloon.lobes ?? 12).flat().join(' ')} {...paint} />,
    burst: () => <polygon points={(balloon.points ?? []).map((point) => `${point[0]},${point[1]}`).join(' ')} {...paint} />,
  };
  const outline = outlines[balloon.shape === 'spiky' ? 'burst' : balloon.shape];
  const tail = balloon.tail;
  return (
    <>
      {outline === undefined ? null : outline()}
      {tail === undefined || strokeWidth === 0 ? null : (
        <polygon
          className="comic-balloon-tail"
          points={`${tail.base[0][0]},${tail.base[0][1]} ${tail.tip[0]},${tail.tip[1]} ${tail.base[1][0]},${tail.base[1][1]}`}
          fill={PAPER}
          stroke="var(--ink)"
          strokeWidth={strokeWidth}
          strokeLinejoin="round"
        />
      )}
      {(balloon.circles ?? []).map((circle, index) => (
        <ellipse key={index} cx={circle.cx} cy={circle.cy} rx={circle.rx} ry={circle.ry} className="comic-balloon-circle" fill={PAPER} stroke="var(--ink)" strokeWidth={strokeWidth} />
      ))}
    </>
  );
}

/** A panel's picture: its crop scaled to cover the panel, clipped to it, or the note a missing picture leaves. */
export function PanelArt({
  session,
  assetId,
  crop,
  panel,
  clipId,
  version,
}: {
  readonly session: ProjectSession;
  readonly assetId: string;
  readonly crop: Rect | undefined;
  readonly panel: DrawnRect;
  readonly clipId: string;
  readonly version: number;
}): ReactNode {
  const record = (session.state.manifest.assets ?? []).find((candidate) => candidate.id === assetId);
  const image = usePictureImage(session, record, true, version);
  if (record === undefined || image.url === null) {
    return (
      <text className="comic-panel-note" x={panel.x + panel.width / 2} y={panel.y + panel.height / 2} textAnchor="middle">
        {record === undefined ? t`The picture is no longer in the project` : image.state === 'missing' ? t`The picture's file could not be read` : t`Loading the picture…`}
      </text>
    );
  }
  const placement = imagePlacementOf(panel, crop, record.width, record.height);
  return (
    <image
      className="comic-panel-art"
      href={image.url}
      x={placement.x}
      y={placement.y}
      width={placement.width}
      height={placement.height}
      preserveAspectRatio="none"
      clipPath={`url(#${clipId})`}
    />
  );
}

/** Each handle: its spot, the edges it drags, and where it sits as fractions of the rectangle's width and height. */
const HANDLES: readonly (readonly [string, ResizeEdges, number, number])[] = [
  ['nw', { left: true, top: true }, 0, 0],
  ['n', { top: true }, 0.5, 0],
  ['ne', { right: true, top: true }, 1, 0],
  ['e', { right: true }, 1, 0.5],
  ['se', { right: true, bottom: true }, 1, 1],
  ['s', { bottom: true }, 0.5, 1],
  ['sw', { left: true, bottom: true }, 0, 1],
  ['w', { left: true }, 0, 0.5],
];

const HANDLE_SIZE = 5;

/** The eight resize handles of a selected panel or balloon, at its edges and corners. */
export function Handles({ rect, onStart }: { readonly rect: DrawnRect; readonly onStart: (event: React.PointerEvent, edges: ResizeEdges) => void }): ReactNode {
  return (
    <>
      {HANDLES.map(([spot, edges, fx, fy]) => (
        <rect
          key={spot}
          className="comic-handle"
          x={rect.x + rect.width * fx - HANDLE_SIZE / 2}
          y={rect.y + rect.height * fy - HANDLE_SIZE / 2}
          width={HANDLE_SIZE}
          height={HANDLE_SIZE}
          tabIndex={-1}
          aria-hidden="true"
          onPointerDown={(event) => onStart(event, edges)}
        />
      ))}
    </>
  );
}

/**
 * The timeline's stage ([timeline.md §5.2, §7](docs/architecture/timeline.md)): the scroller, the SVG drawing, the day pins
 * above the axis, the ARIA grid of scenes or blocks, the proposal ghosts and the drag ghost. It draws only the window the writer
 * is looking at, so a 2,000-scene book stays inside the DOM budget. The scroller is `dir="ltr"` on purpose: `@caotang/timeline`
 * has already mirrored every box for a right-to-left book, and a second flip by the browser's own scroll origin would undo it.
 *
 * Nothing here writes to the project.
 */
/* lingui-set comment="The story timeline view. Interpolated values: title, label, name, part, count, number, scheduled, total, shown are writer text, part words or counts." */

import type { ReactNode, RefObject } from 'react';
import { t } from '@lingui/core/macro';
import type { TimelineItem, TimelineLabels } from '@caotang/timeline';

import { boxStyle, type BlockBox, type Placed, type Rect } from '../../app/timeline-model.js';
import { portraitOf } from '../../app/timeline-pictures.js';
import type { PinRow } from '../../app/timeline-proposals.js';
import type { ProjectSession } from '../../app/session.js';
import { UserText } from '../../i18n/UserText.js';
import { LanePortrait } from './TimelinePictures.js';
import { BlockChip, PinMarker, SceneChip, type ChipContext } from './TimelineChips.js';
import { TimelineDrawing } from './TimelineDrawing.js';
import type { DrawFrame, Ghost, PinEntry } from './timeline-geometry.js';
import type { TimelineDrag } from './use-timeline-drag.js';
import type { TimelineKeys } from './use-timeline-keys.js';

/** The lane box the stage draws: a grid row's id and where it sits on the canvas. */
interface StageLane {
  readonly id: string;
  readonly box: Rect;
}

export interface TimelineStageProps {
  readonly session: ProjectSession;
  readonly assetsVersion: number;
  readonly language: string | undefined;
  readonly labels: TimelineLabels;
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly syncViewport: () => void;
  readonly dragGhost: RefObject<HTMLDivElement | null>;
  readonly drag: TimelineDrag;
  readonly keys: TimelineKeys;
  readonly frame: DrawFrame;
  readonly sceneLevel: boolean;
  /** Chapter and act zoom draws blocks instead of scenes. */
  readonly blocks: boolean;
  readonly canvasW: number;
  readonly canvasH: number;
  readonly contentH: number;
  readonly ghostsDrawn: readonly Ghost[];
  readonly highlight: string | null;
  readonly onOpenFindings: (factGroup: string) => void;
  readonly pinsDrawn: readonly PinEntry[];
  readonly pinRowOf: ReadonlyMap<string, PinRow>;
  readonly gridLabel: string;
  readonly gridRows: number;
  readonly gridRowsById: readonly StageLane[];
  readonly laneLabel: ReadonlyMap<string, string>;
  readonly chipsByLane: ReadonlyMap<string, readonly Placed[]>;
  readonly rowIndexOf: ReadonlyMap<string, number>;
  readonly laneCharacter: ReadonlyMap<string, string>;
  readonly itemByKey: ReadonlyMap<string, TimelineItem>;
  readonly blockById: ReadonlyMap<string, BlockBox['block']>;
  readonly chipContext: ChipContext;
}

/** The scroller, its canvas and every layer drawn on the canvas. */
export function TimelineStage(props: TimelineStageProps): ReactNode {
  const { session, assetsVersion, language, labels, scrollRef, syncViewport, dragGhost, drag, keys, frame, sceneLevel, blocks, canvasW, canvasH, contentH, ghostsDrawn, highlight, onOpenFindings, pinsDrawn, pinRowOf, gridLabel, gridRows, gridRowsById, laneLabel, chipsByLane, rowIndexOf, laneCharacter, itemByKey, blockById, chipContext } = props;

  return (
    <div className="tl-stage">
      <div className="tl-scroll" dir="ltr" ref={scrollRef} onScroll={syncViewport} onPointerDown={drag.onScrollPointerDown} data-testid="timeline-scroll">
        <div className="tl-canvas" style={{ inlineSize: canvasW, blockSize: canvasH }}>
          <TimelineDrawing
            frame={frame}
            sceneLevel={sceneLevel}
            canvasW={canvasW}
            canvasH={canvasH}
            contentH={contentH}
            labels={labels}
            language={language}
            ghosts={ghostsDrawn}
            highlight={highlight}
            onOpenFindings={onOpenFindings}
          />
          {pinsDrawn.length === 0 ? null : (
            <div role="group" className="tl-pins" aria-label={t`Pictures pinned to a day`} data-testid="timeline-pins">
              {pinsDrawn.map((entry) => (
                <PinMarker key={entry.pin.linkId} entry={entry} proposed={pinRowOf.get(entry.pin.linkId)} marked={keys.markedPins.has(entry.pin.linkId)} ctx={chipContext} keys={keys} />
              ))}
            </div>
          )}
          <div role="grid" aria-label={gridLabel} aria-rowcount={gridRows} className="tl-grid" onKeyDown={keys.onGridKeyDown} data-testid="timeline-grid">
            {gridRowsById.map((lane) => {
              const label = blocks ? labels.lane.all : (laneLabel.get(lane.id) ?? '');
              const chips = chipsByLane.get(lane.id) ?? [];
              return (
                <div
                  key={lane.id}
                  role="row"
                  aria-rowindex={rowIndexOf.get(lane.id)}
                  className="tl-row"
                  data-lane={lane.id}
                  style={{ transform: `translateY(${lane.box.y}px)`, inlineSize: canvasW, blockSize: lane.box.h }}
                >
                  <div role="rowheader" className="tl-rowhead">
                    {laneCharacter.has(lane.id) && !blocks ? (
                      <LanePortrait session={session} version={assetsVersion} record={portraitOf(session.state, laneCharacter.get(lane.id) as string)} name={label} />
                    ) : null}
                    <UserText value={label} lang={language} />
                  </div>
                  {chips.map((entry) => {
                    const item = itemByKey.get(entry.key);
                    if (item !== undefined) return <SceneChip key={entry.key} entry={entry} laneY={lane.box.y} ctx={chipContext} item={item} />;
                    const block = blockById.get(entry.key);
                    return block === undefined ? null : <BlockChip key={entry.key} entry={entry} laneY={lane.box.y} ctx={chipContext} block={block} />;
                  })}
                </div>
              );
            })}
          </div>
          {ghostsDrawn.map((ghost) => (
            <div
              key={ghost.id}
              className={`tl-ghost${ghost.suggestion ? ' is-suggestion' : ''}`}
              aria-hidden="true"
              data-row={ghost.rowId}
              style={boxStyle(ghost.box.x, ghost.box.y, ghost.box.w, ghost.box.h)}
            >
              <span className="tl-pnum">{ghost.number}</span>
            </div>
          ))}
          <div className="tl-drag-ghost" aria-hidden="true" hidden ref={dragGhost} data-testid="timeline-drag-ghost" />
        </div>
      </div>
    </div>
  );
}

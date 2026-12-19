/**
 * The geometry of the timeline ([timeline.md §5.2, §7](docs/architecture/timeline.md)): an `aria-hidden` SVG of zones, ticks, breaks,
 * folds, gap bands, slots and connectors, then the folder bands, the fold separators and the buttons that open a gap's finding. Only what
 * falls inside the drawn window is drawn.
 */
/* lingui-set comment="The story timeline view. Interpolated values: title, label, name, part, count, number, scheduled, total, shown are writer text, part words or counts." */

import { useMemo, type ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import type { Box, StoryPart, TimelineLabels } from '@caotang/timeline';

import { HEADER_PX, MAX_BANDS, PAIR_GLYPH, boxStyle, curveBetween, groupOfFinding, intersects } from '../../app/timeline-model.js';
import { accessibleText } from '../../i18n/accessible-text.js';
import { UserText } from '../../i18n/UserText.js';
import { bandBoxesIn, connectorsIn, gapBandsIn, shifted, slotBoxesIn, ticksIn, type DrawFrame, type Ghost } from './timeline-geometry.js';

export interface TimelineDrawingProps {
  readonly frame: DrawFrame;
  readonly sceneLevel: boolean;
  readonly canvasW: number;
  readonly canvasH: number;
  /** The height of the lanes, below the header. */
  readonly contentH: number;
  readonly labels: TimelineLabels;
  readonly language: string | undefined;
  /** The proposal ghosts on screen, each linked to where its scene stands now. */
  readonly ghosts: readonly Ghost[];
  /** The finding "Show on timeline" asked for, whose connector is drawn heavier. */
  readonly highlight: string | null;
  readonly onOpenFindings: (factGroup: string) => void;
}

/** The SVG layer, then the HTML layers drawn over it and under the grid. */
export function TimelineDrawing({ frame, sceneLevel, canvasW, canvasH, contentH, labels, language, ghosts, highlight, onOpenFindings }: TimelineDrawingProps): ReactNode {
  const { model, geometry, win, ox, oy } = frame;
  const narrative = model.axis.kind === 'narrative';
  const storyScenes = sceneLevel && !narrative;
  const ticks = useMemo(() => (storyScenes ? ticksIn(frame) : []), [frame, storyScenes]);
  const connectors = useMemo(() => (sceneLevel ? connectorsIn(frame) : []), [frame, sceneLevel]);
  const gapBands = useMemo(() => (sceneLevel ? gapBandsIn(frame) : []), [frame, sceneLevel]);
  const slots = useMemo(() => (sceneLevel ? slotBoxesIn(frame) : []), [frame, sceneLevel]);
  const bands = useMemo(() => (sceneLevel ? bandBoxesIn(frame) : []), [frame, sceneLevel]);
  const zoneLabel = (box: Box, y: number, part: StoryPart): ReactNode => (
    <text className="tl-zone-label" x={model.direction === 'ltr' ? box.x + 6 : box.x + box.w - 6} y={y} textAnchor={model.direction === 'ltr' ? 'start' : 'end'}>
      {labels.partName(part)}
    </text>
  );
  const onScreen = (entries: readonly { readonly index: number; readonly box: Box }[]): { readonly index: number; readonly at: Box; readonly box: Box }[] =>
    storyScenes ? entries.map((entry) => ({ index: entry.index, at: entry.box, box: shifted(entry.box, ox, oy) })).filter((entry) => intersects(entry.box, win)) : [];
  const breaks = onScreen(geometry.breaks);
  const folds = onScreen(geometry.folds);

  return (
    <>
      <svg className="tl-svg" width={canvasW} height={canvasH} aria-hidden="true" focusable="false">
        <defs>
          <pattern id="tl-pat-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="6" height="6" className="tl-pat-bg" />
            <line x1="0" y1="0" x2="0" y2="6" className="tl-pat-line" />
          </pattern>
        </defs>
        {model.zones.length > 0 && !narrative
          ? geometry.zones.map((zone) => {
              const box = shifted(zone.box, ox, oy);
              return (
                <g key={zone.part} data-part={zone.part}>
                  <rect className={`tl-zone is-${zone.part}`} x={box.x} y={oy - HEADER_PX + 2} width={box.w} height={contentH + HEADER_PX - 2} />
                  {zoneLabel(box, oy - HEADER_PX + 14, zone.part)}
                </g>
              );
            })
          : null}
        {narrative
          ? geometry.partRuns
              .map((run) => ({ part: run.part, box: shifted(run.box, ox, oy) }))
              .filter((run) => intersects(run.box, win))
              .slice(0, MAX_BANDS)
              .map((run, at) => (
                <g key={`${run.part}:${at}`} data-part={run.part}>
                  <rect className={`tl-zone is-${run.part}`} x={run.box.x} y={4} width={run.box.w} height={contentH + oy - 4} />
                  {zoneLabel(run.box, 14, run.part)}
                </g>
              ))
          : null}
        {ticks.map((tick) => (
          <g key={`${tick.x}:${tick.level}`} className={`tl-tick is-level-${tick.level}`}>
            <line x1={tick.x} x2={tick.x} y1={oy - 6 - tick.level * 3} y2={oy + contentH} />
            {tick.label === '' ? null : (
              <text x={tick.x + 3} y={oy - 10}>
                {tick.label}
              </text>
            )}
          </g>
        ))}
        {breaks.map(({ index, at, box }) => {
          const source = model.axis.breaks[index];
          return (
            <g key={`break:${index}`} className={`tl-break is-${source?.kind ?? 'gap'}`}>
              <rect x={box.x} y={box.y} width={box.w} height={contentH - at.y} />
              <text transform={`rotate(-90 ${box.x + box.w / 2} ${box.y + 8})`} x={box.x + box.w / 2 - 6} y={box.y + 12}>
                {source?.label}
              </text>
            </g>
          );
        })}
        {folds.map(({ index, box }) => (
          <rect key={`fold:${index}`} className="tl-fold-rect" x={box.x} y={oy - HEADER_PX + 2} width={box.w} height={contentH + HEADER_PX - 2} />
        ))}
        {gapBands.map((pair) => {
          const band = pair.band as Box;
          return (
            <g key={pair.id} className={`tl-gap-band is-${pair.severity}`}>
              <rect x={band.x} y={band.y} width={band.w} height={band.h} fill="url(#tl-pat-hatch)" />
              <text x={band.x + band.w / 2} y={band.y + band.h / 2 + 4} textAnchor="middle">
                {PAIR_GLYPH['timeline.gap']}
              </text>
            </g>
          );
        })}
        {slots.map((slot) => (
          <rect key={slot.key} className="tl-slot" x={slot.box.x} y={slot.box.y} width={Math.max(slot.box.w - 1, 1)} height={slot.box.h} />
        ))}
        {ghosts.map((ghost) => (ghost.from === undefined ? null : <path key={`link:${ghost.id}`} className="tl-ghost-link" d={curveBetween(ghost.from, ghost.box).d} fill="none" />))}
        {connectors.map((connector) => (
          <g key={connector.id} className={connector.cls} data-active={connector.findingId !== undefined && connector.findingId === highlight ? 'true' : undefined}>
            <path d={connector.d} fill="none" />
            {connector.glyph === undefined ? null : (
              <text x={connector.glyph.x} y={connector.glyph.y + 4} textAnchor="middle">
                {connector.glyph.text}
              </text>
            )}
          </g>
        ))}
      </svg>
      {bands.map((band) => (
        <div key={band.key} className="tl-band" aria-hidden="true" style={boxStyle(band.box.x, band.box.y, band.box.w, band.box.h)}>
          <UserText value={band.title} lang={language} />
        </div>
      ))}
      {folds.map(({ index, box }) => {
        const fold = model.axis.folds[index];
        if (fold === undefined) return null;
        return (
          <div
            key={`fold:${index}`}
            role="separator"
            aria-orientation="vertical"
            tabIndex={-1}
            className="tl-fold"
            aria-label={accessibleText(fold.a11yLabel)}
            data-part={fold.part}
            style={boxStyle(box.x, oy, box.w, contentH)}
          >
            <span aria-hidden="true">{fold.label}</span>
          </div>
        );
      })}
      {breaks.map(({ index, box }) => {
        const source = model.axis.breaks[index];
        const group = source?.findingId === undefined ? undefined : groupOfFinding(model, source.findingId);
        if (source === undefined || group === undefined) return null;
        return (
          <button
            key={`break:${index}`}
            type="button"
            className="tl-break-link"
            aria-label={t`${{ label: source.label }}: open the gap finding`}
            style={boxStyle(box.x, oy, box.w, Math.min(contentH, 120))}
            onClick={() => onOpenFindings(group)}
          />
        );
      })}
    </>
  );
}

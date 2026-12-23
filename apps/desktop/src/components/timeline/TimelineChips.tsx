/**
 * The cells of the timeline's canvas ([timeline.md §4.6, §5.2, §9.1](docs/architecture/timeline.md)): a scene's bar with its glyphs,
 * thumbnails, finding badge and proposal numbers, a chapter or act block with its count at chapter and act zoom, and a picture pinned to
 * a day. Every fact a glyph or a colour shows is also in the cell's accessible name.
 */
/* lingui-set comment="The story timeline view. Interpolated values: title, label, name, part, count, number, scheduled, total, shown are writer text, part words or counts." */

import type { CSSProperties, ReactNode } from 'react';
import { plural, t } from '@lingui/core/macro';
import { isolate } from '@caotang/i18n';
import type { CalendarLens, TimelineItem, TimelineLabels } from '@caotang/timeline';

import { SEVERITY_GLYPH, badgeOf, boxStyle, type BlockBox, type Placed } from '../../app/timeline-model.js';
import { barPictures, type PictureIndex } from '../../app/timeline-pictures.js';
import type { PinRow } from '../../app/timeline-proposals.js';
import type { ProjectSession } from '../../app/session.js';
import { accessibleText } from '../../i18n/accessible-text.js';
import { UserText } from '../../i18n/UserText.js';
import { mediaNoteOf } from './TimelineMedia.js';
import { BarThumbs, PictureButton, picturesNote, type OpenedPicture } from './TimelinePictures.js';
import type { PinEntry } from './timeline-geometry.js';
import type { TimelineDrag } from './use-timeline-drag.js';
import type { TimelineKeys } from './use-timeline-keys.js';

/** What every cell of the grid reads, and what it calls back. */
export interface ChipContext {
  readonly session: ProjectSession;
  readonly assetsVersion: number;
  readonly language: string | undefined;
  readonly lens: CalendarLens;
  readonly labels: TimelineLabels;
  readonly focused: string | undefined;
  readonly selected: ReadonlySet<string>;
  readonly activeDocId: string | null;
  /** The tray numbers that name each scene. */
  readonly proposedBy: ReadonlyMap<string, readonly number[]>;
  readonly pictures: PictureIndex;
  /** Bars carry thumbnails at day zoom on a story axis. */
  readonly barThumbs: boolean;
  readonly drag: Pick<TimelineDrag, 'onChipPointerDown' | 'onPinPointerDown' | 'clickAllowed'>;
  readonly onFocusKey: (key: string) => void;
  /** A click marks the scene alone, or adds it to the marked ones with Shift, Ctrl or Cmd. */
  readonly onSelect: (nodeId: string, add: boolean) => void;
  readonly onOpen: (nodeId: string) => void;
  readonly onZoomInto: (nodeId: string) => void;
  readonly onOpenFindings: (item: TimelineItem) => void;
  readonly onLightbox: (opened: OpenedPicture) => void;
}

interface CellProps {
  readonly entry: Placed;
  /** The top of the cell's lane: a cell is placed inside its row. */
  readonly laneY: number;
  readonly ctx: ChipContext;
}

const styleOf = (entry: Placed, laneY: number): CSSProperties => boxStyle(entry.box.x, entry.box.y - laneY, entry.box.w, entry.box.h);

export function BlockChip({ entry, laneY, ctx, block }: CellProps & { readonly block: BlockBox['block'] }): ReactNode {
  const { count, openFindings: openCount, label: name } = block;
  const part = ctx.labels.partName(block.part);
  const first = block.start === undefined ? '' : ctx.lens.label(block.start, 'long');
  const description = [t`${{ name }}, ${plural(count, { one: '# scene', other: '# scenes' })}`, part, first, openCount > 0 ? plural(openCount, { one: '# open finding', other: '# open findings' }) : '']
    .filter((piece) => piece !== '')
    .join(', ');
  return (
    <div
      role="gridcell"
      data-key={entry.key}
      className="tl-chip is-block"
      data-part={block.part}
      tabIndex={ctx.focused === entry.key ? 0 : -1}
      aria-label={accessibleText(description)}
      style={styleOf(entry, laneY)}
      onFocus={() => ctx.onFocusKey(entry.key)}
      onDoubleClick={() => ctx.onZoomInto(block.nodeId)}
    >
      <UserText value={block.label} lang={ctx.language} />
      <span className="tl-count" aria-hidden="true">
        {count}
      </span>
      {openCount === 0 ? null : (
        <span aria-hidden="true" className="tl-badge is-warning">
          {SEVERITY_GLYPH.warning}
          {openCount}
        </span>
      )}
    </div>
  );
}

export function SceneChip({ entry, laneY, ctx, item }: CellProps & { readonly item: TimelineItem }): ReactNode {
  const badge = badgeOf(item.findings);
  const proposedNumbers = ctx.proposedBy.get(item.nodeId);
  const proposedCount = proposedNumbers?.length ?? 0;
  const placed = ctx.pictures.of(item.nodeId);
  const name = [accessibleText(item.a11yLabel), mediaNoteOf(item.mediumGlyph), picturesNote(placed.length)].filter((piece) => piece !== '').join(', ');
  const bar = ctx.barThumbs ? barPictures(placed, entry.box.w) : undefined;
  return (
    <div
      role="gridcell"
      data-key={entry.key}
      data-node={item.nodeId}
      data-mode={item.mode}
      data-pattern={item.glyph.pattern}
      data-part={item.part}
      data-inferred={item.inferred === true ? 'true' : undefined}
      data-narrow={entry.box.w < 40 ? 'true' : undefined}
      data-proposed={proposedCount > 0 ? 'true' : undefined}
      className="tl-chip"
      tabIndex={ctx.focused === entry.key ? 0 : -1}
      aria-selected={ctx.selected.has(item.nodeId)}
      aria-current={item.nodeId === ctx.activeDocId ? 'true' : undefined}
      aria-label={proposedCount === 0 ? name : `${name}, ${plural(proposedCount, { one: '# proposed change', other: '# proposed changes' })}`}
      style={styleOf(entry, laneY)}
      onFocus={() => ctx.onFocusKey(entry.key)}
      onPointerDown={(event) => ctx.drag.onChipPointerDown(event, item)}
      onClick={(event) => {
        if (ctx.drag.clickAllowed()) ctx.onSelect(item.nodeId, event.shiftKey || event.ctrlKey || event.metaKey);
      }}
      onDoubleClick={() => ctx.onOpen(item.nodeId)}
    >
      {proposedNumbers === undefined ? null : (
        <span aria-hidden="true" className="tl-pnum">
          {proposedNumbers.join(',')}
        </span>
      )}
      <span aria-hidden="true" className="tl-glyph">
        {item.partNote === undefined ? item.glyph.glyph : `${item.glyph.glyph}\u26a0`}
      </span>
      {item.mediumGlyph === undefined ? null : (
        <span aria-hidden="true" className="tl-glyph tl-media-glyph">
          {item.mediumGlyph}
        </span>
      )}
      {bar === undefined ? null : <BarThumbs session={ctx.session} version={ctx.assetsVersion} bar={bar} canOpen={ctx.drag.clickAllowed} onOpen={ctx.onLightbox} />}
      <UserText value={item.label} lang={ctx.language} />
      {badge === undefined ? null : (
        <span
          aria-hidden="true"
          className={`tl-badge is-${badge.severity}`}
          onClick={(event) => {
            event.stopPropagation();
            ctx.onOpenFindings(item);
          }}
        >
          {SEVERITY_GLYPH[badge.severity]}
          {badge.count}
        </span>
      )}
    </div>
  );
}

interface PinProps {
  readonly entry: PinEntry;
  /** The tray's row that moves this pin. */
  readonly proposed: PinRow | undefined;
  /** Marked with Space: the arrow keys propose a new day. */
  readonly marked: boolean;
  readonly ctx: ChipContext;
  readonly keys: Pick<TimelineKeys, 'onPinKeyDown' | 'onPinKeyUp'>;
}

export function PinMarker({ entry, proposed, marked, ctx, keys }: PinProps): ReactNode {
  const { pin, rect } = entry;
  const title = pin.name;
  const day = ctx.lens.label(pin.day, 'long');
  const parts = [accessibleText(t`${{ title: isolate(title) }}, pinned to ${{ day }}`)];
  if (proposed?.to?.dayOffset !== undefined) {
    const to = ctx.lens.label(proposed.to.dayOffset, 'long');
    parts.push(t`proposed for ${{ to }}`);
  }
  if (marked) parts.push(t`marked, the arrow keys propose a new day`);
  return (
    <PictureButton
      session={ctx.session}
      version={ctx.assetsVersion}
      record={pin.record}
      title={pin.name}
      alt={pin.alt}
      className="tl-pin"
      label={parts.join(', ')}
      canOpen={ctx.drag.clickAllowed}
      onOpen={ctx.onLightbox}
      extras={{
        'data-pin': pin.linkId,
        'data-marked': marked ? 'true' : undefined,
        'data-proposed': proposed === undefined ? undefined : 'true',
        style: boxStyle(rect.x, rect.y, rect.w, rect.h),
        onKeyDown: (event) => keys.onPinKeyDown(event, pin),
        onKeyUp: (event) => keys.onPinKeyUp(event, pin),
        onPointerDown: (event) => ctx.drag.onPinPointerDown(event, pin),
      }}
    />
  );
}

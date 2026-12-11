/**
 * The proposals the timeline's gestures make ([timeline.md §4.2, §9.1](docs/architecture/timeline.md)): a nudge, a length, a lane, a
 * binder move and a pin's day, from a key chord or a drop alike. Each reads the value a scene or a pin would have once the tray is
 * applied, so a second nudge builds on the first, and each says in the live region what it did. Nothing here writes to the project.
 */
/* lingui-set comment="The story timeline view. Interpolated values: title, label, name, part, count, number, scheduled, total, shown are writer text, part words or counts." */

import { t } from '@lingui/core/macro';
import type { CalendarLens, TimelineItem } from '@caotang/timeline';

import { SHIFT_ABOVE, datedAmong, declaredOf, isProposableDay, pinNow, pinWithDay, type MetaIntent, type MetaRow, type MoveTarget, type PinRow } from '../../app/timeline-proposals.js';
import type { PicturePin } from '../../app/timeline-pictures.js';
import type { ProjectSession } from '../../app/session.js';
import type { Proposals } from './use-proposals.js';

/** Where a narrative gesture would put a scene, or why it goes nowhere (`planNarrativeMove`). */
export type NarrativeTarget = MoveTarget | 'same-place' | 'refused';

export interface TimelineEdits {
  /** Says that a row was added and that nothing is written yet. */
  readonly said: () => void;
  /** The tray's row that changes a scene's own fields. */
  readonly metaRowOf: (nodeId: string) => MetaRow | undefined;
  /** The day a scene would have once the tray's row for it is applied. */
  readonly dayNow: (nodeId: string) => number | null;
  readonly durationNow: (nodeId: string) => number | null;
  /** One scene, or every marked scene when the scene is one of them; many scenes at once become one shift. */
  readonly nudgeDays: (item: TimelineItem, delta: number) => void;
  readonly proposeIntent: (nodeId: string, intent: MetaIntent) => void;
  /** A binder place planned for a scene, or the words for why there is none. */
  readonly proposeMove: (item: TimelineItem, target: NarrativeTarget) => void;
  /** The day a pin would have once the tray's row for it is applied. */
  readonly pinDayNow: (pin: PicturePin) => number;
  readonly proposePinDay: (pin: PicturePin, day: number) => void;
}

export interface EditsInput {
  readonly session: ProjectSession;
  readonly proposals: Proposals;
  readonly pinRowOf: ReadonlyMap<string, PinRow>;
  readonly selected: ReadonlySet<string>;
  readonly lens: CalendarLens;
  readonly announce: (text: string) => void;
}

export function timelineEdits({ session, proposals, pinRowOf, selected, lens, announce }: EditsInput): TimelineEdits {
  const rows = proposals.tray.set.rows;
  const said = (): void => announce(t`Added to the proposed changes. Nothing is written until you apply.`);
  const metaRowOf = (nodeId: string): MetaRow | undefined => rows.find((row): row is MetaRow => row.kind === 'meta' && row.nodeId === nodeId);
  const dayNow = (nodeId: string): number | null => {
    const day = metaRowOf(nodeId)?.day;
    return day !== undefined ? day.to : declaredOf(session.state, nodeId).day;
  };
  const pinDayNow = (pin: PicturePin): number => pinRowOf.get(pin.linkId)?.to?.dayOffset ?? pin.day;
  return {
    said,
    metaRowOf,
    dayNow,
    durationNow: (nodeId) => {
      const duration = metaRowOf(nodeId)?.duration;
      return duration !== undefined ? duration.to : declaredOf(session.state, nodeId).duration;
    },
    nudgeDays: (item, delta) => {
      if (delta === 0) return;
      const ids = selected.has(item.nodeId) && selected.size > 1 ? [...selected] : [item.nodeId];
      const { dated } = datedAmong(session.state, ids);
      if (dated.length > SHIFT_ABOVE) {
        proposals.shift(delta, dated, 'gesture');
        return;
      }
      for (const id of dated) {
        const now = dayNow(id);
        if (now !== null && isProposableDay(now + delta)) proposals.meta(id, { day: now + delta }, 'gesture');
      }
    },
    proposeIntent: (nodeId, intent) => {
      if (Object.keys(intent).length === 0) return;
      proposals.meta(nodeId, intent, 'gesture');
      said();
    },
    proposeMove: (item, target) => {
      if (target === 'same-place') announce(t`The scene is already there.`);
      else if (target === 'refused') announce(t`The binder does not allow the scene there.`);
      else {
        proposals.move(item.nodeId, target, 'gesture');
        said();
      }
    },
    pinDayNow,
    proposePinDay: (pin, day) => {
      if (!isProposableDay(day)) return;
      const current = pinRowOf.get(pin.linkId)?.to ?? pinNow(session.state, pin.linkId) ?? null;
      proposals.pin(pin.linkId, pinWithDay(current, day), 'gesture');
      const title = pin.name;
      const when = lens.label(day, 'long');
      announce(t`Proposed moving the pin of “${{ title }}” to ${{ when }}. Nothing is written until you apply.`);
    },
  };
}

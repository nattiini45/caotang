/**
 * The timeline's keys ([timeline.md §4.2, §6, §9.1](docs/architecture/timeline.md)). On a scene the arrows move focus, Enter opens it,
 * Space marks it, F opens its findings, Delete takes its proposals back, and Alt with a key proposes a change. On the view Ctrl with plus
 * or minus zooms and F6 moves between the canvas and the tray. On a picture pin Space marks it and the arrows propose its day.
 */
/* lingui-set comment="The story timeline view. Interpolated values: title, label, name, part, count, number, scheduled, total, shown are writer text, part words or counts." */

import { useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { t } from '@lingui/core/macro';
import type { TimelineItem, TimelineModel } from '@caotang/timeline';

import { badgeOf, moveFocus, moveOfKey, type Grid } from '../../app/timeline-model.js';
import { adjacentLane, altChordOf, laneIntent, planNarrativeMove, type AltChord } from '../../app/timeline-edit-model.js';
import { declaredOf, type PinRow } from '../../app/timeline-proposals.js';
import { pinKeyDelta, type PicturePin } from '../../app/timeline-pictures.js';
import { isImeEnter, layoutLetter } from '../../app/keymap.js';
import { uiIsRtl } from '../../i18n/direction.js';
import type { ProjectSession } from '../../app/session.js';
import type { Proposals } from './use-proposals.js';
import type { TimelineEdits } from './timeline-edits.js';

export interface KeysContext {
  readonly session: ProjectSession;
  readonly model: TimelineModel;
  readonly grid: Grid;
  readonly itemByKey: ReadonlyMap<string, TimelineItem>;
  readonly pinRowOf: ReadonlyMap<string, PinRow>;
  readonly proposals: Proposals;
  readonly edits: TimelineEdits;
  readonly focused: string | undefined;
  readonly agenda: boolean;
  readonly rootRef: RefObject<HTMLElement | null>;
  readonly announce: (text: string) => void;
  readonly goTo: (key: string, from?: string) => void;
  /** Enter on a cell: a scene opens, a block zooms into its chapter or act. */
  readonly openKey: (key: string) => void;
  readonly toggle: (nodeId: string) => void;
  readonly zoom: (direction: 'in' | 'out') => void;
  readonly onOpenFindings: (factGroup: string) => void;
}

type Handlers<E> = (event: ReactKeyboardEvent<HTMLElement>, target: E) => void;

export interface TimelineKeys {
  readonly onGridKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
  readonly onRootKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
  readonly onPinKeyDown: Handlers<PicturePin>;
  readonly onPinKeyUp: Handlers<PicturePin>;
  /** The pins marked with Space: their arrows propose a day without Alt. */
  readonly markedPins: ReadonlySet<string>;
  /** Alt+R: a new serial opens the scene panel's form that places the scene some days after another. */
  readonly placeRequest: { readonly serial: number } | null;
}

interface ChordContext extends KeysContext {
  readonly requestPlace: () => void;
}

type Chords = { readonly [K in AltChord['kind']]: (chord: Extract<AltChord, { kind: K }>, item: TimelineItem, ctx: ChordContext) => void };

/** What each Alt chord on a scene proposes. */
const CHORDS: Chords = {
  day: (chord, item, { edits, announce }) => {
    if (item.dayOffset === undefined) {
      announce(t`This scene has no day yet. Use Set day to give it one.`);
      return;
    }
    edits.nudgeDays(item, chord.delta);
    edits.said();
  },
  duration: (chord, item, { edits, session }) => {
    const next = Math.max(0, (edits.durationNow(item.nodeId) ?? 0) + chord.delta);
    if (item.dayOffset === undefined) return;
    edits.proposeIntent(item.nodeId, { duration: next === 0 && declaredOf(session.state, item.nodeId).duration === null ? null : next });
  },
  lane: (chord, item, { model, edits, announce }) => {
    const laneId = adjacentLane(model, item.lane, chord.step);
    const intent = laneId === undefined ? undefined : laneIntent(model, laneId, item);
    if (intent === undefined) announce(t`There is no lane to change to. Group the timeline by point of view or by mode first.`);
    else edits.proposeIntent(item.nodeId, intent);
  },
  narrative: (chord, item, { session, proposals, edits }) => edits.proposeMove(item, planNarrativeMove(session.state, proposals.tray.set.rows, item.nodeId, { step: chord.step })),
  place: (_chord, _item, { requestPlace }) => requestPlace(),
};

/** Ctrl or Cmd with these keys zooms the canvas. */
const ZOOM_KEYS = new Map<string, 'in' | 'out'>([
  ['=', 'in'],
  ['+', 'in'],
  ['-', 'out'],
]);

/** The set with the key added, or taken out when it was in. */
export function toggled(set: ReadonlySet<string>, key: string): ReadonlySet<string> {
  const next = new Set(set);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

export function useTimelineKeys(ctx: KeysContext): TimelineKeys {
  const [markedPins, setMarkedPins] = useState<ReadonlySet<string>>(() => new Set());
  const [placeRequest, setPlaceRequest] = useState<{ readonly serial: number } | null>(null);
  const { itemByKey, proposals, announce } = ctx;

  const onChord = (event: ReactKeyboardEvent<HTMLElement>, item: TimelineItem): void => {
    const facts = { key: event.key, code: event.code, shift: event.shiftKey, ctrl: event.ctrlKey, meta: event.metaKey, altGraph: event.getModifierState('AltGraph') };
    const chord = altChordOf(facts, ctx.model.axis.kind, uiIsRtl());
    if (chord === null) return;
    event.preventDefault();
    const requestPlace = (): void => setPlaceRequest((now) => ({ serial: (now?.serial ?? 0) + 1 }));
    (CHORDS[chord.kind] as (chord: AltChord, item: TimelineItem, ctx: ChordContext) => void)(chord, item, { ...ctx, requestPlace });
  };

  const removeSceneRows: Handlers<string> = (event, key) => {
    const nodeId = itemByKey.get(key)?.nodeId;
    const mine = nodeId === undefined ? [] : proposals.tray.set.rows.filter((row) => row.kind !== 'shift' && row.kind !== 'pin' && row.nodeId === nodeId);
    if (mine.length === 0) return;
    event.preventDefault();
    for (const row of mine) proposals.remove(row.id);
    announce(t`The proposed change to this scene is removed.`);
  };
  const openCell: Handlers<string> = (event, key) => {
    event.preventDefault();
    ctx.openKey(key);
  };
  const markCell: Handlers<string> = (event, key) => {
    event.preventDefault();
    const item = itemByKey.get(key);
    if (item !== undefined) ctx.toggle(item.nodeId);
  };
  /** The keys a focused cell answers besides the chords, the F key and the arrows. */
  const cellKeys = new Map<string, Handlers<string>>([
    ['Delete', removeSceneRows],
    ['Backspace', removeSceneRows],
    ['Enter', openCell],
    [' ', markCell],
  ]);

  const onGridKeyDown = (event: ReactKeyboardEvent<HTMLElement>): void => {
    const key = (event.target as HTMLElement).closest<HTMLElement>('[data-key]')?.dataset['key'];
    if (key === undefined) return;
    if (event.altKey) {
      const item = itemByKey.get(key);
      if (item !== undefined) onChord(event, item);
      return;
    }
    const handler = cellKeys.get(event.key);
    if (handler !== undefined) {
      handler(event, key);
      return;
    }
    if (layoutLetter(event.key, event.code) === 'f' && !event.ctrlKey && !event.metaKey && !isImeEnter(event.nativeEvent) && !event.getModifierState('AltGraph')) {
      const group = badgeOf(itemByKey.get(key)?.findings ?? [])?.groups[0];
      if (group !== undefined) {
        event.preventDefault();
        ctx.onOpenFindings(group);
      }
      return;
    }
    const move = moveOfKey(event.key, event.ctrlKey || event.metaKey, uiIsRtl());
    if (move === null) return;
    event.preventDefault();
    const next = moveFocus(ctx.grid, key, move);
    if (next !== undefined) ctx.goTo(next, key);
  };

  const onRootKeyDown = (event: ReactKeyboardEvent<HTMLElement>): void => {
    if (event.key === 'F6') {
      const tray = ctx.rootRef.current?.querySelector<HTMLElement>('#tl-tray');
      if (tray === null || tray === undefined) return;
      event.preventDefault();
      if (!tray.contains(document.activeElement)) tray.focus();
      else if (ctx.focused !== undefined) ctx.goTo(ctx.focused);
      else document.getElementById('tl-agenda')?.focus();
      return;
    }
    const direction = ZOOM_KEYS.get(event.key);
    if (!(event.ctrlKey || event.metaKey) || event.altKey || direction === undefined || ctx.agenda) return;
    event.preventDefault();
    ctx.zoom(direction);
  };

  const onPinKeyDown = (event: ReactKeyboardEvent<HTMLElement>, pin: PicturePin): void => {
    if (event.key === ' ') {
      // A button opens on the key's release, so the release is what is held back and what marks the pin.
      event.preventDefault();
      return;
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      const row = ctx.pinRowOf.get(pin.linkId);
      if (row === undefined) return;
      event.preventDefault();
      proposals.remove(row.id);
      announce(t`The proposed change to this pin is removed.`);
      return;
    }
    const delta = pinKeyDelta({ key: event.key, shift: event.shiftKey, alt: event.altKey, ctrl: event.ctrlKey, meta: event.metaKey, selected: markedPins.has(pin.linkId) }, uiIsRtl());
    if (delta === null) return;
    event.preventDefault();
    ctx.edits.proposePinDay(pin, ctx.edits.pinDayNow(pin) + delta);
  };

  const onPinKeyUp = (event: ReactKeyboardEvent<HTMLElement>, pin: PicturePin): void => {
    if (event.key !== ' ') return;
    event.preventDefault();
    setMarkedPins((now) => toggled(now, pin.linkId));
  };

  return { onGridKeyDown, onRootKeyDown, onPinKeyDown, onPinKeyUp, markedPins, placeRequest };
}

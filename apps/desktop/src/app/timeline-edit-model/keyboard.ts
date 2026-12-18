/**
 * The keyboard's alternatives on a focused timeline scene (timeline.md §4.2): the Alt+arrow chord read from the key facts and
 * the days an earlier or later move goes. Part of the timeline edit model (timeline-edit-model.ts).
 */
import { moveOfKey, type FocusMove } from '../timeline-model.js';

/* ------------------------------------------------------------------ *
 * The keyboard's alternatives
 * ------------------------------------------------------------------ */

export type AltChord =
  | { readonly kind: 'day'; readonly delta: number }
  | { readonly kind: 'duration'; readonly delta: number }
  | { readonly kind: 'lane'; readonly step: -1 | 1 }
  | { readonly kind: 'narrative'; readonly step: 'up' | 'down' }
  | { readonly kind: 'place' };

export interface ChordFacts {
  readonly key: string;
  readonly code: string;
  readonly shift: boolean;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly altGraph: boolean;
}

/**
 * Alt+arrow and its relatives on a focused scene (timeline.md §4.2). On the story and braid axes Alt+Left and Alt+Right change the day by
 * one, Alt+Shift by seven, **toward the interface's start for the earlier day** (in a right-to-left interface the right arrow is earlier);
 * on the narrative axis the same keys move the scene one place in the binder. Alt+Up and Alt+Down change lane, Alt+[ and Alt+] shorten
 * and lengthen by a day, and Alt+R asks for a relative placement. AltGraph types a character and is never a chord.
 */
export function altChordOf(facts: ChordFacts, axis: 'story' | 'narrative' | 'braid', rtlUi: boolean): AltChord | null {
  if (facts.altGraph || facts.ctrl || facts.meta) return null;
  if (facts.code === 'BracketLeft') return { kind: 'duration', delta: facts.shift ? -7 : -1 };
  if (facts.code === 'BracketRight') return { kind: 'duration', delta: facts.shift ? 7 : 1 };
  if (facts.code === 'KeyR' && !facts.shift) return { kind: 'place' };
  const move = moveOfKey(facts.key, false, rtlUi);
  if (move === 'lane-up') return { kind: 'lane', step: -1 };
  if (move === 'lane-down') return { kind: 'lane', step: 1 };
  const delta = daysOfMove(move, facts.shift);
  if (delta === null) return null;
  if (axis === 'narrative') return facts.shift ? null : { kind: 'narrative', step: delta < 0 ? 'up' : 'down' };
  return { kind: 'day', delta };
}

/** The days an earlier or later move goes: one, seven with Shift, negative toward the earlier day. `null` for any other move. */
export function daysOfMove(move: FocusMove | null, shift: boolean): number | null {
  if (move !== 'earlier' && move !== 'later') return null;
  const size = shift ? 7 : 1;
  return move === 'earlier' ? -size : size;
}

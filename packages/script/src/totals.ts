/**
 * Segment timing and episode totals — [av-script.md §4](../../../docs/architecture/av-script.md).
 *
 * A cue ends at `atSec + forSec` when it has a duration; a cue with no `forSec` is a point and ends at its `atSec`,
 * except an `under` cue (a bed), which ends at the segment's speech end. A segment's speech end is the sum of its timed
 * lines, and its duration is the later of its speech end and its last cue end. A segment is timed when it has at least
 * one timed line or one cue with a declared `forSec`; any other segment is untimed, left out of the total and listed in
 * `ScriptTotals.untimed`, as `animaticTotals` lists an untimed shot. Seconds are rounded to two places, as there.
 */

import type { ScriptCue, ScriptLine, ScriptSegment, ScriptTotals } from './model.js';

/** Two decimal places, the rounding `animaticTotals` uses. */
export function roundSeconds(seconds: number): number {
  return Math.round(seconds * 100) / 100;
}

/** The timing of one segment's lines and cues: its speech end, its duration, and whether it is timed at all. */
export interface SegmentTiming {
  readonly speechEndSec: number;
  /** Absent when the segment is untimed. */
  readonly durationSec?: number;
  readonly timed: boolean;
}

/** Where a cue ends: after its duration, at the speech end for a bed, else at its offset (a point). */
function cueEnd(cue: ScriptCue, speechEnd: number): number {
  return cue.forSec !== undefined ? cue.atSec + cue.forSec : cue.under ? speechEnd : cue.atSec;
}

/** One segment's timing (§4). */
export function segmentTiming(lines: readonly ScriptLine[], cues: readonly ScriptCue[]): SegmentTiming {
  const timedLines = lines.filter((line) => line.durationSec !== undefined);
  const speechEnd = timedLines.reduce((total, line) => total + (line.durationSec ?? 0), 0);
  if (timedLines.length === 0 && !cues.some((cue) => cue.forSec !== undefined)) {
    return { speechEndSec: roundSeconds(speechEnd), timed: false };
  }
  let end = speechEnd;
  for (const cue of cues) {
    const ends = cueEnd(cue, speechEnd);
    if (ends > end) end = ends;
  }
  return { speechEndSec: roundSeconds(speechEnd), durationSec: roundSeconds(end), timed: true };
}

/** True when a cue's derived offset sits on a speech clock that already contains an estimate (§4). */
export function cueOffsetHasEstimate(segment: ScriptSegment, cue: ScriptCue): boolean {
  if (cue.atDeclared) return false;
  return segment.lines.some((line) => line.line < cue.line && line.durationSec !== undefined && !line.declared);
}

/**
 * True when the duration §4 chooses for a segment depends on a speech-rate estimate. An estimate inside the speech can be
 * covered by a later, fully declared cue end: then the segment's duration is exact even though the line's own duration is not.
 */
export function segmentHasEstimate(segment: ScriptSegment): boolean {
  if (segment.durationSec === undefined) return false;
  let speechEnd = 0;
  let speechEstimated = false;
  for (const line of segment.lines) {
    if (line.durationSec === undefined) continue;
    speechEnd += line.durationSec;
    if (!line.declared) speechEstimated = true;
  }
  speechEnd = roundSeconds(speechEnd);
  let end = speechEnd;
  let endEstimated = speechEstimated && speechEnd > 0;
  for (const cue of segment.cues) {
    const ends = cueEnd(cue, speechEnd);
    const cueEstimated = cue.forSec === undefined && cue.under ? speechEstimated && speechEnd > 0 : cueOffsetHasEstimate(segment, cue);
    if (ends > end) {
      end = ends;
      endEstimated = cueEstimated;
    } else if (ends === end && ends > 0) {
      endEstimated = endEstimated || cueEstimated;
    }
  }
  return endEstimated;
}

/** The episode totals over its segments, in body order: the `AnimaticTotals` shape (§2). */
export function scriptTotals(segments: readonly Pick<ScriptSegment, 'id' | 'durationSec'>[]): ScriptTotals {
  let seconds = 0;
  let timedCount = 0;
  const untimed: string[] = [];
  for (const segment of segments) {
    if (segment.durationSec === undefined) {
      untimed.push(segment.id);
    } else {
      seconds += segment.durationSec;
      timedCount += 1;
    }
  }
  return { seconds: roundSeconds(seconds), timedCount, untimed };
}

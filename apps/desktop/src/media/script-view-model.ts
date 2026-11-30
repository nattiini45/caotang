/**
 * The episode view's pure rules (av-script.md §2 and §4): reading order, clock formatting, and which timings are estimates.
 * Nothing here touches React, the session or the DOM, so the rules are tested without a browser.
 */

import { t } from '@lingui/core/macro';

import { ensureScriptLineIds, roundSeconds, type ScriptCue, type ScriptLine, type ScriptSegment } from '@caotang/script';
import type { FlushReport } from '@caotang/store';

/** One row of a segment in body order: a speech, narration or text line, or a cue. */
export type EpisodeRow =
  | { readonly kind: 'line'; readonly line: ScriptLine; readonly bodyLine: number }
  | { readonly kind: 'cue'; readonly cue: ScriptCue; readonly bodyLine: number };

/**
 * The segment's rows in the order the writer wrote them. The parser keeps lines and cues in two lists because their
 * shapes differ; each still carries its 1-based body line, which is the order the episode reads in.
 */
export function episodeRows(segment: ScriptSegment): readonly EpisodeRow[] {
  const rows: EpisodeRow[] = [
    ...segment.lines.map((line) => ({ kind: 'line' as const, line, bodyLine: line.line })),
    ...segment.cues.map((cue) => ({ kind: 'cue' as const, cue, bodyLine: cue.line })),
  ];
  return rows.sort((a, b) => a.bodyLine - b.bodyLine);
}


/** True when a cue's derived offset sits on a speech clock that already contains an estimate. */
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
    const cueEnd = cue.forSec !== undefined ? cue.atSec + cue.forSec : cue.under ? speechEnd : cue.atSec;
    // A duration cue inherits only its offset's uncertainty; a bed without a duration ends at speech end and inherits that uncertainty.
    const cueEstimated = cue.forSec !== undefined ? cueOffsetHasEstimate(segment, cue) : cue.under ? speechEstimated && speechEnd > 0 : cueOffsetHasEstimate(segment, cue);
    if (cueEnd > end) {
      end = cueEnd;
      endEstimated = cueEstimated;
    } else if (cueEnd === end && cueEnd > 0) {
      endEstimated = endEstimated || cueEstimated;
    }
  }
  return endEstimated;
}

/** True when any timed segment's own duration is estimated. */
export function episodeHasEstimate(segments: readonly ScriptSegment[]): boolean {
  return segments.some((segment) => segmentHasEstimate(segment));
}

/** The ids of timed segments whose start clock has an estimated segment before them. */
export function segmentStartEstimates(segments: readonly ScriptSegment[]): ReadonlySet<string> {
  const estimated = new Set<string>();
  let before = false;
  for (const segment of segments) {
    if (segment.durationSec === undefined) continue;
    if (before) estimated.add(segment.id);
    if (segmentHasEstimate(segment)) before = true;
  }
  return estimated;
}

const two = (n: number): string => String(n).padStart(2, '0');

/** The decimal part a timing needs: nothing for a whole second, one or two digits otherwise. */
function fraction(seconds: number): string {
  const hundredths = Math.round((seconds - Math.floor(seconds)) * 100);
  if (hundredths === 0) return '';
  return hundredths % 10 === 0 ? `.${hundredths / 10}` : `.${two(hundredths)}`;
}

/** Seconds as `mm:ss` (`h:mm:ss` past an hour), keeping one or two decimal places when the script declared them. */
export function scriptClock(seconds: number): string {
  const rounded = roundSeconds(Math.max(0, seconds));
  const whole = Math.floor(rounded);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  const base = h > 0 ? `${h}:${two(m)}:${two(s)}` : `${two(m)}:${two(s)}`;
  return `${base}${fraction(rounded)}`;
}

/** Seconds as an ISO 8601 duration for a `time` element's machine-readable value. */
export function durationIso(seconds: number): string {
  return `PT${Number(Math.max(0, seconds).toFixed(2))}S`;
}

/** Where the caret lands after a mint. A mint only appends an id at the end of a line, so the caret keeps its line and column and shifts only by the tags on earlier lines. */
export function caretAfterMint(before: string, after: string, caret: number): number {
  const beforeLines = before.split('\n');
  const afterLines = after.split('\n');
  let line = 0;
  let start = 0;
  while (line < beforeLines.length - 1 && start + beforeLines[line]!.length + 1 <= caret) {
    start += beforeLines[line]!.length + 1;
    line += 1;
  }
  const column = caret - start;
  let shift = 0;
  for (let index = 0; index < line; index += 1) shift += (afterLines[index]?.length ?? 0) - (beforeLines[index]?.length ?? 0);
  return start + shift + column;
}

/** The status line's words when a flush the episode view started on leaving did not write. */
export function unwrittenEpisodeFlushOf(reports: readonly FlushReport[]): string | null {
  const unwritten = reports.some((report) => report.outcome === 'failed' || report.outcome === 'conflict');
  return unwritten ? t`The episode did not save when its view closed. Your words are in this tab; they will be written again on the next change.` : null;
}

/** The text a save writes: every speech line, narration line and cue that can take an id has one (av-script.md §3). */
export function episodeTextOnSave(text: string, vocabulary?: readonly string[]): { readonly text: string; readonly minted: number } {
  const result = ensureScriptLineIds(text, { ...(vocabulary === undefined ? {} : { vocabulary }) });
  return { text: result.body, minted: result.minted.length };
}

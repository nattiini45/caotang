// i18n: package-refs
/**
 * The AV script checks — [av-script.md §7](../../../../docs/architecture/av-script.md): `av.untimed-segment`,
 * `av.speaker-unknown` and `av.runtime-overrun`.
 *
 * An episode is a document, so its findings quote the lines they name and obey the scan scope like other document
 * checks. They are keyed by the episode id plus the fact they name: an untimed segment uses its heading and first
 * minted line or cue id where it has one, and only an unminted segment falls back to its line position. The
 * episode title and speaker are writer text inside the message reference's values, so the app's renderer isolates them
 * for the interface direction.
 */

import { roundSeconds, segmentHasEstimate, type ScriptSegment } from '@caotang/script';

import { EVIDENCE_QUOTE_LIMIT, type Evidence } from '../model.js';
import { codePointPrefix } from '../text.js';

import { groupKey, type AvScriptFact, type CheckInput, type CheckOutput, type DraftFinding } from './common.js';

const UNTIMED = 'av.untimed-segment';
const SPEAKER = 'av.speaker-unknown';
const OVERRUN = 'av.runtime-overrun';

function episodeTitle(episode: AvScriptFact): string {
  return episode.episode.title ?? episode.title;
}

/** The verbatim body line as evidence. AV scripts are Markdown documents, so body offsets are the projection offsets. */
function lineEvidence(episode: AvScriptFact, line: number): Evidence {
  let from = 0;
  for (let current = 1; current < line; current += 1) {
    const newline = episode.body.indexOf('\n', from);
    if (newline < 0) return { docId: episode.docId, quote: '', from: episode.body.length, to: episode.body.length };
    from = newline + 1;
  }
  const newline = episode.body.indexOf('\n', from);
  let to = newline < 0 ? episode.body.length : newline;
  if (episode.body[to - 1] === '\r') to -= 1;
  const quote = codePointPrefix(episode.body.slice(from, to), EVIDENCE_QUOTE_LIMIT);
  return { docId: episode.docId, quote, from, to: from + quote.length };
}

/** The episode's opening as evidence for a total that no one line owns. */
function headEvidence(episode: AvScriptFact): Evidence {
  const quote = codePointPrefix(episode.body, EVIDENCE_QUOTE_LIMIT);
  return { docId: episode.docId, quote, from: 0, to: quote.length };
}

function secondsText(seconds: number): string {
  return String(Number(seconds.toFixed(2)));
}

function secondsCount(seconds: number): string {
  return `${secondsText(seconds)} ${seconds === 1 ? 'second' : 'seconds'}`;
}

function segmentLabel(segment: ScriptSegment, opening: boolean): string {
  if (opening) return 'the opening segment';
  return segment.title === '' ? `the untitled segment at line ${segment.line}` : `the segment "${segment.title}"`;
}

function openingSegment(segment: ScriptSegment): boolean {
  return segment.id === 'segment-0';
}

/** The most stable key the episode has for a segment: its heading plus a minted line or cue id when one is present. */
function segmentKey(segment: ScriptSegment): string {
  const firstMinted = [...segment.lines, ...segment.cues].sort((a, b) => a.line - b.line).find((item) => item.minted)?.id;
  return JSON.stringify([segment.title, firstMinted ?? `line:${segment.line}`]);
}

function untimedDraft(episode: AvScriptFact, segment: ScriptSegment): DraftFinding {
  const title = episodeTitle(episode);
  const opening = openingSegment(segment);
  const unnamed = !opening && segment.title === '';
  const message = opening
    ? `The opening segment of the episode "${title}" is untimed, so it is left out of the episode total. Add a duration to a line or cue, or write speech the speech-rate estimate can time.`
    : unnamed
      ? `The untitled segment at line ${segment.line} of the episode "${title}" is untimed, so it is left out of the episode total. Add a duration to a line or cue, or write speech the speech-rate estimate can time.`
      : `The segment "${segment.title}" in the episode "${title}" is untimed, so it is left out of the episode total. Add a duration to a line or cue, or write speech the speech-rate estimate can time.`;
  return {
    checkId: UNTIMED,
    type: 'untimed-segment',
    severity: 'info',
    factGroup: groupKey(episode.docId, `untimed-segment:${segmentKey(segment)}`),
    evidence: [lineEvidence(episode, segment.line)],
    message,
    messageRef: opening
      ? {
          id: 'coherence.av.untimedOpeningSegment',
          message:
            'The opening segment of the episode "{episodeTitle}" is untimed, so it is left out of the episode total. Add a duration to a line or cue, or write speech the speech-rate estimate can time.',
          values: { episodeTitle: title },
        }
      : unnamed
        ? {
            id: 'coherence.av.untimedUnnamedSegment',
            message:
              'The untitled segment at line {line} of the episode "{episodeTitle}" is untimed, so it is left out of the episode total. Add a duration to a line or cue, or write speech the speech-rate estimate can time.',
            values: { episodeTitle: title, line: segment.line },
          }
        : {
            id: 'coherence.av.untimedSegment',
            message:
              'The segment "{segmentTitle}" in the episode "{episodeTitle}" is untimed, so it is left out of the episode total. Add a duration to a line or cue, or write speech the speech-rate estimate can time.',
            values: { episodeTitle: title, segmentTitle: segment.title },
          },
    expected: 'a timed line, or a cue with a declared duration',
  };
}

/** `av.untimed-segment`: one info finding for each segment §4 excludes from the episode total. */
export function checkAvUntimedSegment(input: CheckInput): CheckOutput {
  const episodes = input.avScripts ?? [];
  const drafts: DraftFinding[] = [];
  for (const episode of episodes) {
    const untimed = new Set(episode.episode.totals.untimed);
    for (const segment of episode.episode.segments) if (untimed.has(segment.id)) drafts.push(untimedDraft(episode, segment));
  }
  return { drafts, notes: episodes.length === 0 ? [] : [`av untimed-segment read ${episodes.length} episode(s)`] };
}

/** `av.speaker-unknown`: one warning per unknown speaker label in an episode, however many lines use it. */
export function checkAvSpeakerUnknown(input: CheckInput): CheckOutput {
  const episodes = input.avScripts ?? [];
  const drafts: DraftFinding[] = [];
  for (const episode of episodes) {
    const lines = new Map(episode.episode.segments.flatMap((segment) => segment.lines.map((line) => [line.line, line])));
    const speakers = new Map<string, { readonly name: string; readonly lines: number[] }>();
    for (const notice of episode.episode.notices) {
      if (notice.kind !== 'speaker-unknown') continue;
      const line = lines.get(notice.line);
      const speaker = line?.label;
      if (speaker === undefined || speaker === '') continue;
      const key = speaker.toLowerCase();
      const found = speakers.get(key) ?? { name: speaker, lines: [] };
      if (found.lines.length < 2) found.lines.push(notice.line);
      speakers.set(key, found);
    }
    for (const [key, found] of speakers) {
      const speaker = found.name;
      const title = episodeTitle(episode);
      drafts.push({
        checkId: SPEAKER,
        type: 'unresolved-speaker',
        severity: 'warning',
        factGroup: groupKey(episode.docId, `speaker:${key}`),
        evidence: found.lines.map((line) => lineEvidence(episode, line)),
        message: `The speaker "${speaker}" in the episode "${title}" matches no codex character. Add ${speaker} to the codex, or add the label to the show's cue vocabulary if it was meant as a cue.`,
        messageRef: {
          id: 'coherence.av.unknownSpeaker',
          message:
            'The speaker "{speaker}" in the episode "{episodeTitle}" matches no codex character. Add {speaker} to the codex, or add the label to the show\'s cue vocabulary if it was meant as a cue.',
          values: { episodeTitle: title, speaker },
        },
        expected: 'a codex character for this speaker, or a cue vocabulary label',
      });
    }
  }
  return { drafts, notes: episodes.length === 0 ? [] : [`av speaker-unknown read ${episodes.length} episode(s)`] };
}

/** The titles of the timed segments whose chosen duration depends on an estimate, in episode order. */
function estimatedSegments(episode: AvScriptFact): readonly ScriptSegment[] {
  return episode.episode.segments.filter((segment) => segmentHasEstimate(segment));
}

function listSegmentNames(segments: readonly ScriptSegment[]): string {
  return segments.map((segment) => segmentLabel(segment, openingSegment(segment))).join(', ');
}

/** `av.runtime-overrun`: the episode total is over the show target; estimates in the total are named by segment. */
export function checkAvRuntimeOverrun(input: CheckInput): CheckOutput {
  const episodes = input.avScripts ?? [];
  const drafts: DraftFinding[] = [];
  for (const episode of episodes) {
    const target = episode.targetRuntimeSec;
    const total = episode.episode.totals.seconds;
    if (target === undefined || total <= target) continue;
    const title = episodeTitle(episode);
    const over = roundSeconds(total - target);
    if (over <= 0) continue;
    const estimated = estimatedSegments(episode);
    const declared = estimated.length === 0;
    const detail = declared
      ? 'All timings in the total are declared.'
      : `The total uses speech-rate estimates in ${listSegmentNames(estimated)}.`;
    const overText = secondsCount(over);
    const message = `The episode "${title}" runs ${secondsCount(total)} against its ${secondsText(target)}-second target, ${overText} over. ${detail} Cut the episode, raise the target, or declare timings.`;
    drafts.push({
      checkId: OVERRUN,
      type: 'runtime-overrun',
      severity: 'warning',
      factGroup: groupKey(episode.docId, 'runtime-overrun'),
      evidence: [headEvidence(episode)],
      message,
      messageRef: declared
        ? {
            id: 'coherence.av.runtimeOverrunDeclared',
            message:
              'The episode "{episodeTitle}" runs {totalSeconds, plural, one {# second} other {# seconds}} against its {targetSeconds, number}-second target, {overSeconds, plural, one {# second} other {# seconds}} over. All timings in the total are declared. Cut the episode, raise the target, or declare timings.',
            values: { episodeTitle: title, totalSeconds: total, targetSeconds: target, overSeconds: over },
          }
        : {
            id: 'coherence.av.runtimeOverrunEstimated',
            message:
              'The episode "{episodeTitle}" runs {totalSeconds, plural, one {# second} other {# seconds}} against its {targetSeconds, number}-second target, {overSeconds, plural, one {# second} other {# seconds}} over. The total uses speech-rate estimates in {estimatedSegments}. Cut the episode, raise the target, or declare timings.',
            values: {
              episodeTitle: title,
              totalSeconds: total,
              targetSeconds: target,
              overSeconds: over,
              estimatedSegments: listSegmentNames(estimated),
            },
          },
      expected: 'an episode total at or below its target runtime',
    });
  }
  return { drafts, notes: episodes.length === 0 ? [] : [`av runtime-overrun read ${episodes.length} episode(s)`] };
}

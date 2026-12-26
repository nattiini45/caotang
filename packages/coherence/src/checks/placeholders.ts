// i18n: package-refs
/**
 * The placeholder and gaps sweep — [coherence.md §5.1](../../../../docs/architecture/coherence.md): `draft.placeholders`.
 *
 * Every scanned document is read against the declared marker list (`placeholders.ts`): the literal markers, matched at a
 * word edge on whole code points, never a guess about the prose. Fenced code, inline code and web addresses are skipped.
 * One finding per document and marker, quoting the first place the marker appears; the finding goes away when the
 * marker is gone or the writer dismisses it.
 */

import { EVIDENCE_QUOTE_LIMIT, type Evidence } from '../model.js';
import { excludedRanges, firstMatchOf, PLACEHOLDER_MARKERS, type PlaceholderMarker } from '../placeholders.js';
import { codePointPrefix } from '../text.js';

import { groupKey, stated, type CheckInput, type CheckOutput, type DraftFinding } from './common.js';

const CHECK = 'draft.placeholders';
/** How much of the same line is quoted on each side of the marker. */
const AROUND = 60;

function isHigh(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLow(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** Moves a window edge off the middle of a surrogate pair, so a quote never starts or ends with half a character. */
function windowBounds(body: string, from: number, to: number): readonly [number, number] {
  let start = from;
  let end = to;
  if (start > 0 && isLow(body.charCodeAt(start)) && isHigh(body.charCodeAt(start - 1))) start -= 1;
  if (end < body.length && isHigh(body.charCodeAt(end - 1)) && isLow(body.charCodeAt(end))) end -= 1;
  return [start, end];
}

/** The verbatim line around a match, at most the evidence quote limit, in the body projection's offsets. */
function lineEvidence(docId: string, body: string, index: number, length: number): Evidence {
  const before = body.lastIndexOf('\n', Math.max(0, index - 1));
  const after = body.indexOf('\n', index + length);
  const lineStart = before < 0 ? 0 : before + 1;
  const lineEnd = after < 0 ? body.length : after;
  const [from, to] = windowBounds(body, Math.max(lineStart, index - AROUND), Math.min(lineEnd, index + length + AROUND));
  const quote = codePointPrefix(body.slice(from, to), EVIDENCE_QUOTE_LIMIT);
  return { docId, quote, from, to: from + quote.length };
}

function draftOf(scene: CheckInput['scenes'][number], marker: PlaceholderMarker, index: number): DraftFinding {
  return {
    checkId: CHECK,
    type: 'placeholder',
    severity: 'warning',
    factGroup: groupKey(scene.docId, `placeholder:${marker.id}`),
    evidence: [lineEvidence(scene.docId, scene.body, index, marker.match.length)],
    ...stated({
      id: 'coherence.draft.placeholder',
      message: '"{sceneTitle}" still contains the placeholder "{marker}"',
      values: { sceneTitle: scene.title, marker: marker.match },
    }),
    expected: 'the placeholder filled in or removed',
  };
}

export function checkPlaceholders(input: CheckInput): CheckOutput {
  const drafts: DraftFinding[] = [];
  for (const scene of input.scenes) {
    if (scene.body === '') continue;
    const excluded = excludedRanges(scene.body);
    for (const marker of PLACEHOLDER_MARKERS) {
      const first = firstMatchOf(scene.body, marker, excluded);
      if (first === undefined) continue;
      drafts.push(draftOf(scene, marker, first));
    }
  }
  return { drafts, notes: [] };
}

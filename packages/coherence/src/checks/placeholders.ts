// i18n: package-refs
/**
 * The placeholder and gaps sweep — [coherence.md §5.1](../../../../docs/architecture/coherence.md): `draft.placeholders`.
 *
 * Every scanned document is read against the declared marker list (`placeholders.ts`): the literal markers, matched at a
 * word edge, never a guess about the prose. One finding per document and marker, quoting the first place the marker
 * appears; the finding goes away when the marker is gone or the writer dismisses it.
 */

import { EVIDENCE_QUOTE_LIMIT, type Evidence } from '../model.js';
import { matchesOf, PLACEHOLDER_MARKERS, type PlaceholderMarker } from '../placeholders.js';
import { codePointPrefix } from '../text.js';

import { groupKey, stated, type CheckInput, type CheckOutput, type DraftFinding } from './common.js';

const CHECK = 'draft.placeholders';
/** How much of the same line is quoted on each side of the marker. */
const AROUND = 60;

/** The verbatim line around a match, at most the evidence quote limit, in the body projection's offsets. */
function lineEvidence(docId: string, body: string, index: number, length: number): Evidence {
  const before = body.lastIndexOf('\n', Math.max(0, index - 1));
  const after = body.indexOf('\n', index + length);
  const lineStart = before < 0 ? 0 : before + 1;
  const lineEnd = after < 0 ? body.length : after;
  const from = Math.max(lineStart, index - AROUND);
  const to = Math.min(lineEnd, index + length + AROUND);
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
    for (const marker of PLACEHOLDER_MARKERS) {
      const first = matchesOf(scene.body, marker)[0];
      if (first === undefined) continue;
      drafts.push(draftOf(scene, marker, first));
    }
  }
  return { drafts, notes: [] };
}

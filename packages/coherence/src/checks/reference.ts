// i18n: package-refs
/**
 * The cross-reference check — [coherence.md §5.1](../../../../docs/architecture/coherence.md): `reference.unresolved`.
 *
 * A body writes a cross-reference as `@<kind>:<name>` and a label as `{#<kind>:<name>}` (crossref.ts, exporter.md §2).
 * The compile resolves a reference against the labels the compile holds; this check resolves every reference the
 * scanned documents write against every label the project declares, whichever document holds it, and raises one
 * warning per unknown name in a document, quoting the line where it is first written. A reference inside code is
 * not a reference, so code is masked before the scan.
 */

import { referencesOfBody } from '../crossref.js';
import { EVIDENCE_QUOTE_LIMIT, type Evidence } from '../model.js';
import { codePointPrefix } from '../text.js';

import { groupKey, stated, type CheckInput, type CheckOutput, type DraftFinding } from './common.js';

const UNRESOLVED = 'reference.unresolved';

/** The verbatim body line a reference sits on, as evidence. Bodies are Markdown, so body offsets are the projection's. */
function lineEvidence(docId: string, body: string, line: number): Evidence {
  let from = 0;
  for (let current = 1; current < line; current += 1) {
    const newline = body.indexOf('\n', from);
    if (newline < 0) return { docId, quote: '', from: body.length, to: body.length };
    from = newline + 1;
  }
  const newline = body.indexOf('\n', from);
  let to = newline < 0 ? body.length : newline;
  if (body[to - 1] === '\r') to -= 1;
  const quote = codePointPrefix(body.slice(from, to), EVIDENCE_QUOTE_LIMIT);
  return { docId, quote, from, to: from + quote.length };
}

/** `reference.unresolved`: a warning for each reference in a scanned document whose label the project does not declare. */
export function checkUnresolvedReference(input: CheckInput): CheckOutput {
  const labels = input.crossrefLabels ?? new Set<string>();
  const drafts: DraftFinding[] = [];
  for (const scene of input.scenes) {
    const seen = new Set<string>();
    for (const reference of referencesOfBody(scene.body)) {
      if (labels.has(reference.name) || seen.has(reference.name)) continue;
      seen.add(reference.name);
      drafts.push({
        checkId: UNRESOLVED,
        type: 'broken-reference',
        severity: 'warning',
        factGroup: groupKey(scene.docId, `reference:${reference.name}`),
        evidence: [lineEvidence(scene.docId, scene.body, reference.line)],
        ...stated({
          id: 'coherence.reference.unresolved',
          message: 'The cross-reference "{reference}" in "{sceneTitle}" names no label in the project, so nothing answers it',
          values: { reference: reference.written, sceneTitle: scene.title },
        }),
        expected: `a label {#${reference.name}} in a document of the project`,
      });
    }
  }
  return { drafts, notes: [] };
}

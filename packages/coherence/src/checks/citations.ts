// i18n: package-refs
/**
 * The citation and authority register, and the shelf's linked quotes — coherence.md §5.4, sources-and-evidence.md §5.6, halls.md §4.3
 * (#437).
 *
 * Four findings, all from what the writer declared and what the shelf stores; nothing is inferred from prose:
 *   - `citation.unregistered` (warning): a `[@key]` in a scanned body names a key no register entry carries;
 *   - `citation.uncited` (info): a key-bearing codex source or authority entry, or shelf source, that no scanned body cites;
 *   - `citation.quote-mismatch` (warning): a citation annotation whose quote does not verify at its stored range in the source's
 *     reading projection (`verifyAnchor`, sources-and-evidence.md §3.2): drifted, moved or ambiguous;
 *   - `citation.pinpoint-missing` (warning): a citation annotation whose source or passage is no longer there to verify.
 *
 * The register is the union of the keys the codex declares (a `source` or `authority` entry's `citation.bibliographyKey`) and the
 * keys the shelf declares (a source record's `bibliographyKey`, including a `kind: 'reference'` authority with no file). An entry
 * with no key cannot be cited by `[@key]` and is not a register entry.
 */

import {
  verifyAnchor,
  type ReadingProjection,
  type Source,
  type SourceAnnotation,
  type VerificationStatus,
} from '@caotang/store';

import { citationKeys } from '../citation-keys.js';
import { DETERMINISTIC_CHECK_LABELS, EVIDENCE_QUOTE_LIMIT } from '../model.js';
import { codePointLength, codePointPrefix } from '../text.js';
import { groupKey, labelOf, stated, type CheckInput, type CheckOutput, type DraftFinding } from './common.js';

const QUOTE_BRIEF = 80;

/** A quote in a finding's one-line message: whitespace folded and capped at code-point boundaries, so a 4,000-character passage does not fill the card. */
function brief(text: string): string {
  const folded = text.replace(/\s+/gu, ' ').trim();
  return codePointLength(folded) <= QUOTE_BRIEF ? folded : `${codePointPrefix(folded, QUOTE_BRIEF - 1)}…`;
}

/**
 * The finding identity token for a bibliography key: its code points as fixed-width lowercase hex. A key is case-sensitive in the
 * register, while a fact group is lowercased; encoding the exact key keeps `Smith` and `smith` two findings without changing the
 * group's lowercase rule.
 */
function keyToken(key: string): string {
  let token = '';
  for (const character of key) token += (character.codePointAt(0) ?? 0).toString(16).padStart(6, '0');
  return token;
}

interface RegisterEntry {
  readonly id: string;
  readonly key: string;
  readonly label: string;
}

/** Every key the register declares: codex `source` and `authority` entries, then the shelf's sources. */
function registerEntries(input: CheckInput): RegisterEntry[] {
  const entries: RegisterEntry[] = [];
  for (const entry of input.entries) {
    if (entry.type !== 'source' && entry.type !== 'authority') continue;
    const key = entry.citation?.bibliographyKey?.trim() ?? '';
    if (key === '') continue;
    entries.push({ id: entry.id, key, label: labelOf(entry) });
  }
  for (const source of input.shelf?.sources ?? []) {
    const key = source.bibliographyKey?.trim() ?? '';
    if (key === '') continue;
    entries.push({ id: source.id, key, label: source.title.trim() === '' ? source.id : source.title });
  }
  return entries;
}

function sourceTitleOf(source: Source): string {
  return source.title.trim() === '' ? source.id : source.title;
}

/** A `[@key]` in a scanned body whose key no register entry carries. One finding per document and key, quoting the bracket. */
export function checkCitationUnregistered(input: CheckInput): CheckOutput {
  const label = `“${DETERMINISTIC_CHECK_LABELS['citation.unregistered']}”`;
  // A partial codex (entries a read rule withheld) cannot prove a key unregistered; the run keeps its earlier findings instead.
  if (input.registerIncomplete === true) return { drafts: [], notes: [`${label} not evaluated: codex entries were withheld from this scan`] };
  const registered = new Set(registerEntries(input).map((entry) => entry.key));
  const drafts: DraftFinding[] = [];
  for (const scene of input.scenes) {
    const seen = new Set<string>();
    for (const mark of citationKeys(scene.body)) {
      if (registered.has(mark.key) || seen.has(mark.key)) continue;
      seen.add(mark.key);
      const quote = codePointPrefix(scene.body.slice(mark.start, mark.end), EVIDENCE_QUOTE_LIMIT);
      drafts.push({
        checkId: 'citation.unregistered',
        type: 'citation-unregistered',
        severity: 'warning',
        factGroup: groupKey(`${scene.docId}|${keyToken(mark.key)}`, 'citation-unregistered'),
        evidence: [{ docId: scene.docId, quote, from: mark.start, to: mark.start + quote.length }],
        ...stated({
          id: 'coherence.citation.unregistered',
          message: '"{citation}" in "{sceneTitle}" cites "{key}", which no source or authority in the register carries',
          values: { citation: quote, sceneTitle: scene.title, key: mark.key },
        }),
        expected: `a codex source or authority entry, or a shelf source, whose bibliography key is "${mark.key}"`,
      });
    }
  }
  return { drafts, notes: [] };
}

/** A register entry no scanned body cites. One finding per register entry, its fact group naming the entry. */
export function checkCitationUncited(input: CheckInput): CheckOutput {
  const check = `“${DETERMINISTIC_CHECK_LABELS['citation.uncited']}”`;
  if (input.scenes.length === 0) return { drafts: [], notes: [`${check} not evaluated: no scanned documents`] };
  const cited = new Set<string>();
  for (const scene of input.scenes) for (const mark of citationKeys(scene.body)) cited.add(mark.key);
  const drafts: DraftFinding[] = [];
  for (const entry of registerEntries(input)) {
    if (cited.has(entry.key)) continue;
    drafts.push({
      checkId: 'citation.uncited',
      type: 'citation-uncited',
      severity: 'info',
      factGroup: groupKey(entry.id, 'citation-uncited'),
      evidence: [],
      ...stated({
        id: 'coherence.citation.uncited',
        message: '"{entry}" is in the register under the key "{key}", but no scanned document cites it',
        values: { entry: entry.label, key: entry.key },
      }),
      expected: `a citation [@${entry.key}] in the scanned manuscript, or remove the key from the register`,
    });
  }
  return { drafts, notes: [] };
}

interface AnchoredCitation {
  readonly annotation: SourceAnnotation;
  readonly source: Source | undefined;
  readonly status: VerificationStatus;
}

/** Every citation annotation on the shelf, verified against its source's reading projection. */
function anchoredCitations(input: CheckInput): { citations: AnchoredCitation[]; notes: string[] } {
  const shelf = input.shelf;
  const annotations = (shelf?.annotations ?? []).filter((annotation) => annotation.kind === 'citation');
  if (shelf === undefined || annotations.length === 0) return { citations: [], notes: [] };
  if (shelf.projections === undefined) {
    return { citations: [], notes: ['shelf quote checks not evaluated: the reading projections were not read for this run'] };
  }
  const projections: ReadonlyMap<string, ReadingProjection> = shelf.projections;
  const sources = new Map(shelf.sources.map((source) => [source.id, source] as const));
  const citations = annotations.map((annotation) => {
    const source = sources.get(annotation.sourceId);
    const result = verifyAnchor(annotation.anchor, projections.get(annotation.sourceId), source?.sha256, source?.text?.sha256);
    return { annotation, source, status: result.status };
  });
  return { citations, notes: [] };
}

const QUOTE_EXPECTED = 'the linked quote verifying at its stored range in the source';

/** A citation annotation whose quote no longer verifies at its stored range (`drifted`, `moved` or `ambiguous`). */
export function checkCitationQuoteMismatch(input: CheckInput): CheckOutput {
  const { citations, notes } = anchoredCitations(input);
  const drafts: DraftFinding[] = [];
  for (const { annotation, source, status } of citations) {
    if (status !== 'drifted' && status !== 'moved' && status !== 'ambiguous') continue;
    const sourceTitle = source === undefined ? annotation.sourceId : sourceTitleOf(source);
    const quote = brief(annotation.anchor.exact);
    const found =
      status === 'moved'
        ? {
            type: 'quote-moved',
            ...stated({
              id: 'coherence.citation.quoteMoved',
              message: 'The linked quote "{quote}" now sits at a different range in "{sourceTitle}" than the one saved',
              values: { quote, sourceTitle },
            }),
          }
        : status === 'ambiguous'
          ? {
              type: 'quote-ambiguous',
              ...stated({
                id: 'coherence.citation.quoteAmbiguous',
                message: 'The linked quote "{quote}" occurs more than once in "{sourceTitle}"',
                values: { quote, sourceTitle },
              }),
            }
          : {
              type: 'quote-drifted',
              ...stated({
                id: 'coherence.citation.quoteDrifted',
                message: 'The linked quote "{quote}" no longer matches the stored text of "{sourceTitle}"',
                values: { quote, sourceTitle },
              }),
            };
    drafts.push({
      checkId: 'citation.quote-mismatch',
      severity: 'warning',
      factGroup: groupKey(annotation.id, 'citation-quote'),
      evidence: [],
      ...found,
      expected: QUOTE_EXPECTED,
    });
  }
  return { drafts, notes };
}

/** A citation annotation whose source or passage is no longer there to verify (`verifyAnchor` answers `missing`). */
export function checkCitationPinpointMissing(input: CheckInput): CheckOutput {
  const { citations, notes } = anchoredCitations(input);
  const drafts: DraftFinding[] = [];
  for (const { annotation, source, status } of citations) {
    if (status !== 'missing') continue;
    const quote = brief(annotation.anchor.exact);
    const said =
      source === undefined
        ? stated({
            id: 'coherence.citation.sourceGone',
            message: 'The source "{sourceId}" linked to the quote "{quote}" is no longer on the shelf',
            values: { sourceId: annotation.sourceId, quote },
          })
        : stated({
            id: 'coherence.citation.pinpointMissing',
            message: 'The linked quote "{quote}" is no longer at its passage in "{sourceTitle}"',
            values: { quote, sourceTitle: sourceTitleOf(source) },
          });
    drafts.push({
      checkId: 'citation.pinpoint-missing',
      type: 'pinpoint-missing',
      severity: 'warning',
      factGroup: groupKey(annotation.id, 'citation-quote'),
      evidence: [],
      ...said,
      expected: 'the linked quote’s passage present in its source’s stored text',
    });
  }
  return { drafts, notes };
}

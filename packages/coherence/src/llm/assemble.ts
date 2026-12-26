/**
 * Stage 4 — [coherence.md §5.3](../../../../docs/architecture/coherence.md): deterministic
 * assembly. No model call happens here. Contradictory verdicts become llm-class
 * findings, their factGroups are normalised against the codex (§4.2), duplicates
 * fold into one, and the cap applies.
 *
 * Severity follows the spec's category table. Factual and timeline-plot findings
 * are errors, characterization and world-building are warnings, and narrative
 * style is information. The writer adjusts a finding by dismissing it, and the
 * severity itself is never re-weighted per run (§5.3).
 */

import type { CodexEntry } from '@caotang/store';

import { groupKey } from '../checks/common.js';
import { isCoherenceId } from '../ids.js';
import { type Evidence, type FindingSeverity, type LlmCategory, type ModelMeta } from '../model.js';
import { codePointLength, codePointPrefix } from '../text.js';
import { identityOf, type UpsertDraft } from '../upsert.js';

import type { ModelUsage } from './port.js';
import type { PairRef } from './pairs.js';
import type { ExtractedSpan } from './parse.js';
import type { ParsedVerdict } from './parse.js';
import type { PromptThread } from './prompts.js';

/** The category table from §5.3. */
export const SEVERITY_BY_CATEGORY: Readonly<Record<LlmCategory, FindingSeverity>> = {
  'timeline-plot': 'error',
  factual: 'error',
  characterization: 'warning',
  'world-building': 'warning',
  'narrative-style': 'info',
};

/**
 * A world-rule id, as the shape check the module owns: **`isCoherenceId`**, the
 * same check `mintCoherenceId`'s output goes through.
 *
 * A second copy of the alphabet and the length here would be a second thing to
 * get wrong — an alphabet or a length that changed in `@caotang/ids` would
 * split this check from the mint, and the two would disagree about what a
 * world-rule id is without either of them failing loudly.
 */
function isRuleId(value: string): boolean {
  return isCoherenceId('w', value);
}

const SEVERITY_RANK: Readonly<Record<FindingSeverity, number>> = { error: 0, warning: 1, info: 2 };
const MESSAGE_CHARS = 200;

/**
 * §4.2: an entity that names a codex entry by exact name or alias becomes that
 * entry's id. A world-rule id is kept as it is. Anything else, including an
 * ambiguous name, becomes the lowercased name, since guessing the entry would
 * merge two different problems.
 */
export function normalizeEntity(entity: string, entries: readonly CodexEntry[]): string {
  const trimmed = entity.trim();
  if (isRuleId(trimmed)) return trimmed;
  const wanted = trimmed.toLowerCase();
  const matches = entries.filter((entry) => [entry.name, ...entry.aliases].some((term) => term.trim().toLowerCase() === wanted));
  return matches.length === 1 && matches[0] !== undefined ? matches[0].id : wanted;
}

export function normalizeFactGroup(entity: string, attribute: string, entries: readonly CodexEntry[]): string {
  return groupKey(normalizeEntity(entity, entries), attribute.trim().toLowerCase());
}

/** The span's quote as Stage 1 verified it: already within the limit, so it is kept whole, never cut. */
function toEvidence(span: ExtractedSpan): Evidence {
  return { docId: span.docId, quote: span.quote, from: span.from, to: span.to };
}

/** The card's one-line statement: the first sentence of the reasoning, or a plain default. */
function messageFor(reasoning: string, category: LlmCategory): string {
  const first = reasoning.split(/(?<=[.!?])\s/)[0]?.trim() ?? '';
  if (first === '') return `Possible ${category} contradiction`;
  return codePointLength(first) > MESSAGE_CHARS ? `${codePointPrefix(first, MESSAGE_CHARS - 1)}…` : first;
}

/**
 * §5.5 (D13): one foreshadowing finding from Stage 1 — a span whose note names a declared thread for its document, and
 * the declared thread it names. It becomes a finding directly, with no contradiction pair and no Stage 2 verdict.
 */
export interface ForeshadowingFinding {
  readonly span: ExtractedSpan;
  readonly thread: PromptThread;
  /** Title of the payoff document the span quotes. */
  readonly payoffTitle: string;
  /** Usage of the extraction call that produced the span, when the run knows it. */
  readonly usage?: ModelUsage;
}

export interface AssemblyContext {
  readonly pairs: ReadonlyMap<string, PairRef>;
  readonly entries: readonly CodexEntry[];
  readonly model: string;
  /** Binder position per document. Ties on severity are ordered by it, so the cut-off is reproducible. */
  readonly docOrder: ReadonlyMap<string, number>;
  readonly maxFindings: number;
  /** Usage of the call that produced each pair's verdict (§3 `modelMeta`). */
  readonly usageByPair: ReadonlyMap<string, ModelUsage | undefined>;
  /** §5.5 (D13): the foreshadowing findings of the run's spans. They join the contradictions' candidate list. */
  readonly foreshadowing?: readonly ForeshadowingFinding[];
}

export interface AssemblyResult {
  readonly drafts: UpsertDraft[];
  /** Repeat verdicts merged into an earlier one with the same identity. */
  readonly folded: number;
  /** Contradictions beyond the cap, which were not recorded. */
  readonly overflow: number;
  readonly notes: string[];
}

function modelMetaFor(model: string, usage: ModelUsage | undefined): ModelMeta {
  return { model, promptTokens: usage?.promptTokens ?? 0, completionTokens: usage?.completionTokens ?? 0 };
}

/**
 * §5.5 (D13): the finding a foreshadowing span becomes — the same category, check id and severity as a timeline-plot
 * verdict, the span as its evidence, the model's note as its reasoning, and the thread's fact group (the one
 * `plot.unresolved-thread` uses), so the card is the thread's card and a dismissal stands against the thread.
 */
function foreshadowingDraft(finding: ForeshadowingFinding, model: string): UpsertDraft {
  return {
    class: 'llm',
    checkId: 'llm:timeline-plot',
    type: 'timeline-plot',
    severity: SEVERITY_BY_CATEGORY['timeline-plot'],
    factGroup: groupKey(finding.thread.setupDocId, `thread:${finding.thread.id}`),
    evidence: [toEvidence(finding.span)],
    message: `"${finding.payoffTitle}" does not pay off the thread "${finding.thread.id}" that "${finding.thread.setupTitle}" sets up. Rewrite the payoff, or edit the thread on "${finding.thread.setupTitle}".`,
    reasoning: finding.span.note,
    modelMeta: modelMetaFor(model, finding.usage),
  };
}

export function assembleFindings(verdicts: readonly ParsedVerdict[], context: AssemblyContext): AssemblyResult {
  type Kind = 'contradiction' | 'foreshadowing';
  const candidates: { draft: UpsertDraft; rank: number; order: number; at: number; key: string; kind: Kind }[] = [];
  const seen = new Set<string>();
  let folded = 0;
  const foldedByKind: Record<Kind, number> = { contradiction: 0, foreshadowing: 0 };

  const addCandidate = (draft: UpsertDraft, kind: Kind): void => {
    const key = identityOf(draft);
    if (seen.has(key)) {
      folded += 1;
      foldedByKind[kind] += 1;
      return;
    }
    seen.add(key);
    const first = draft.evidence[0];
    candidates.push({
      draft,
      rank: SEVERITY_RANK[draft.severity],
      order: first === undefined ? Number.MAX_SAFE_INTEGER : (context.docOrder.get(first.docId) ?? Number.MAX_SAFE_INTEGER),
      at: first?.from ?? 0,
      key: draft.factGroup,
      kind,
    });
  };

  for (const verdict of verdicts) {
    if (verdict.verdict !== 'contradictory') continue;
    const pair = context.pairs.get(verdict.pairId);
    if (pair === undefined) continue;
    const evidence = verdict.evidence !== undefined ? [...verdict.evidence] : [toEvidence(pair.a), toEvidence(pair.b)];
    addCandidate(
      {
        class: 'llm',
        checkId: `llm:${pair.category}`,
        type: pair.category,
        severity: SEVERITY_BY_CATEGORY[pair.category],
        factGroup: normalizeFactGroup(verdict.entity, verdict.attribute, context.entries),
        evidence,
        message: messageFor(verdict.reasoning, pair.category),
        reasoning: verdict.reasoning,
        modelMeta: modelMetaFor(context.model, context.usageByPair.get(verdict.pairId)),
      },
      'contradiction',
    );
  }
  for (const finding of context.foreshadowing ?? []) addCandidate(foreshadowingDraft(finding, context.model), 'foreshadowing');

  candidates.sort((a, b) => a.rank - b.rank || a.order - b.order || a.at - b.at || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const kept = candidates.slice(0, context.maxFindings);
  const dropped = candidates.slice(kept.length);
  const overflow = dropped.length;
  const droppedContradictions = dropped.filter((candidate) => candidate.kind === 'contradiction').length;
  const droppedForeshadowing = overflow - droppedContradictions;

  // Run notes call a finding what it is: a contradiction verdict or a foreshadowing finding, and say so when both are present.
  const notes: string[] = [];
  const foldedContradictions = foldedByKind.contradiction;
  const foldedForeshadowing = foldedByKind.foreshadowing;
  if (folded > 0) {
    notes.push(
      foldedForeshadowing === 0
        ? `${folded} repeated verdict(s) merged into an earlier finding`
        : foldedContradictions === 0
          ? `${folded} repeated foreshadowing finding(s) merged into an earlier finding`
          : `${folded} repeated finding(s) merged into an earlier finding (${foldedContradictions} contradiction verdict(s), ${foldedForeshadowing} foreshadowing finding(s))`,
    );
  }
  if (overflow > 0) {
    notes.push(
      droppedForeshadowing === 0
        ? `${overflow} further contradiction(s) not recorded; raise maxFindings or narrow the scope`
        : droppedContradictions === 0
          ? `${overflow} further foreshadowing finding(s) not recorded; raise maxFindings or narrow the scope`
          : `${overflow} further finding(s) not recorded (${droppedContradictions} contradiction(s), ${droppedForeshadowing} foreshadowing finding(s)); raise maxFindings or narrow the scope`,
    );
  }
  return { drafts: kept.map((candidate) => candidate.draft), folded, overflow, notes };
}

/**
 * What of the citation register an agent may be shown — coherence.md §5.4, agent-harness §7.2 (#437).
 *
 * The register checks read the whole codex and shelf, so a finding may name a shelf source or a codex entry that is not in the
 * agent's context: a shelf source is visible only when the turn pins it (sources-and-evidence.md §4.1), and a codex entry only when
 * its inclusion policy would put it in the prompt (never is never; a withheld entry never; a manual entry only when the step pins
 * it — the context projection admits a manual entry only through the turn's focus scopes, which a goal check and a scan answer do
 * not have, so a readable document elsewhere in the project does not authorize it). A finding whose subject is not visible is
 * redacted before its message or group identity reaches an agent — the goal check's failures and the coherence.scan answer both
 * ask here.
 */

import { entryWithheld, pinnedSourceIds, type ContextOverrides } from '@caotang/context';
import type { ProjectState } from '@caotang/store';

/** The part of a finding or finding group the rule reads: its check id and its fact group. */
export interface CitationFindingRef {
  readonly checkId: string;
  readonly factGroup: string;
}

/** The entity a fact group starts with, lowercased (groupKey lowercases the whole group). */
function entityOf(factGroup: string): string {
  const bar = factGroup.indexOf('|');
  return (bar === -1 ? factGroup : factGroup.slice(0, bar)).toLowerCase();
}

function chosenIds(overrides: ContextOverrides | undefined, choice: 'include' | 'exclude', kind: 'codex' | 'source'): Set<string> {
  return new Set((overrides?.[choice] ?? []).filter((ref) => ref.kind === kind).map((ref) => ref.id));
}

/** Whether a citation finding is about a source or entry the agent's context does not show, so it must be redacted. */
export function citationFindingIsPrivate(
  finding: CitationFindingRef,
  state: ProjectState,
  hidden: ReadonlySet<string> | undefined,
  overrides: ContextOverrides | undefined,
): boolean {
  if (!finding.checkId.startsWith('citation.') || finding.checkId === 'citation.unregistered') return false;
  const withheld = hidden ?? new Set<string>();
  if (finding.checkId === 'citation.uncited') {
    const id = entityOf(finding.factGroup);
    const entry = (state.manifest.codex ?? []).find((candidate) => candidate.id.toLowerCase() === id);
    if (entry !== undefined) {
      if (entryWithheld(entry, withheld)) return true;
      if (entry.includePolicy === 'never') return true;
      if (chosenIds(overrides, 'exclude', 'codex').has(entry.id)) return true;
      if (entry.includePolicy === 'manual') {
        // No focus scopes are available here, so an attached manual entry is not authorized by a readable document: only a pin is.
        return !chosenIds(overrides, 'include', 'codex').has(entry.id);
      }
      return false;
    }
    const source = state.sources?.sources.find((candidate) => candidate.id.toLowerCase() === id);
    if (source === undefined) return true;
    return !pinnedSourceIds(overrides, state).has(source.id);
  }
  if (finding.checkId === 'citation.quote-mismatch' || finding.checkId === 'citation.pinpoint-missing') {
    const annotation = state.sources?.annotations.find((candidate) => candidate.id.toLowerCase() === entityOf(finding.factGroup));
    if (annotation === undefined) return true;
    return !pinnedSourceIds(overrides, state).has(annotation.sourceId);
  }
  return false;
}

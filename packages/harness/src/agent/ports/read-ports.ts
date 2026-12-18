/**
 * The agent ports that read: codex.read over the manifest's codex, continuity.scan over the staged findings, and
 * prompt.variant's staged alternatives returned as data. None of them writes to the project.
 */

import { ok, readCodexReference, readCodexRelation } from '@caotang/bus';
import { entryWithheld } from '@caotang/context';
import { codexRead, type CodexEntryLinks, type CodexReadQuery } from '@caotang/codex';
import type { CodexEntry } from '@caotang/store';
import type { VariantProposal } from '@caotang/video-prompt-pack';

import { failure } from '../../errors.js';
import { DOCUMENT, descendantsOf } from '../../resolve.js';
import type { ToolPort } from '../../types.js';
import { batchRefusal } from '../../tools/common.js';
import { asFindingsProposal } from '../drafting.js';
import { nothingStaged, resolveDocuments, type ResolvedDocuments } from './common.js';

/** `codex.read` — codex.md §7, over the manifest's codex. Read-only; an empty result is a result, not a refusal. */
export const codexReadPort: ToolPort = (params, context) => {
  const all = (context.state.manifest.codex ?? []) as readonly CodexEntry[];
  const hidden = context.withheld ?? new Set<string>();
  const entries = all.filter((entry) => !entryWithheld(entry, hidden));
  const withheld = all.length - entries.length;
  const query: CodexReadQuery = {
    ...(typeof params['query'] === 'string' ? { query: params['query'] } : {}),
    ...(typeof params['type'] === 'string' ? { type: params['type'] } : {}),
    ...(typeof params['includePolicy'] === 'string' ? { includePolicy: params['includePolicy'] as CodexReadQuery['includePolicy'] } : {}),
    ...(typeof params['id'] === 'string' ? { id: params['id'] } : {}),
    ...(typeof params['limit'] === 'number' ? { limit: params['limit'] } : {}),
  };
  const result = codexRead(query, { entries, links: linksOf(entries) });
  const count = result.entries.length;
  return ok({
    data: {
      entries: result.entries,
      total: result.total,
      truncated: result.truncated,
      ...(withheld === 0 ? {} : { withheld }),
      ...(result.note === undefined ? {} : { note: result.note }),
    },
    summary: `read ${count} of ${result.total} codex ${result.total === 1 ? 'entry' : 'entries'}`,
    affected: [],
    ...(result.note === undefined && withheld === 0
      ? {}
      : {
          notes: [
            ...(withheld === 0 ? [] : [`${withheld} codex ${withheld === 1 ? 'entry is' : 'entries are'} withheld from the agent by a rule and left out of this answer.`]),
            ...(result.note === undefined ? [] : [result.note]),
          ],
        }),
  });
};

/**
 * Every entry's stored references and relations, read with the bus's own readers so the ids are the
 * ones `codex.write` documents, and named with the target's name where the target is still there.
 * `codex.read` carries them because they are the only way an agent learns a `ref_` or `rel_` id it
 * could update or remove; automatic context still carries none of them.
 */
function linksOf(entries: readonly CodexEntry[]): Map<string, CodexEntryLinks> {
  const names = new Map(entries.map((entry) => [entry.id, entry.name] as const));
  const links = new Map<string, CodexEntryLinks>();
  for (const entry of entries) {
    const references = (entry.references ?? []).flatMap((value) => {
      const reference = readCodexReference(value);
      return reference === undefined ? [] : [{ id: reference.id, title: reference.title }];
    });
    const relations = (entry.relations ?? []).flatMap((value) => {
      const relation = readCodexRelation(value);
      if (relation === undefined) return [];
      const target = names.get(relation.targetId) ?? relation.targetId;
      return [relation.label === undefined
        ? { id: relation.id, targetId: relation.targetId, target }
        : { id: relation.id, targetId: relation.targetId, target, label: relation.label }];
    });
    if (references.length === 0 && relations.length === 0) continue;
    links.set(entry.id, {
      ...(references.length === 0 ? {} : { references }),
      ...(relations.length === 0 ? {} : { relations }),
    });
  }
  return links;
}

/** `continuity.scan` — the drafted findings, checked, and returned. Read-only: nothing is written. */
export const continuityScanPort: ToolPort = (params, context) => {
  const { state } = context;
  const refs = Array.isArray(params['scope']) ? (params['scope'] as readonly string[]) : undefined;
  let resolved: ResolvedDocuments;
  if (refs === undefined) {
    // An omitted scope is the manuscript less what a read rule keeps from the agent: a hidden title never reaches the result.
    const hidden = context.withheld ?? new Set<string>();
    resolved = {
      nodes: descendantsOf(state, 'manuscript').filter(DOCUMENT).filter((node) => !hidden.has(node.id)).map((node) => ({ id: node.id, title: node.title })),
      failures: [],
    };
  } else {
    resolved = resolveDocuments(state, refs, 'scope');
  }
  if (resolved.failures.length > 0) return failure(batchRefusal(resolved.failures, refs?.length ?? 0, 'fix every listed document and resend the call'));
  const { nodes: scope } = resolved;

  const proposal = asFindingsProposal(context.proposal);
  if (proposal === undefined) return failure(nothingStaged('continuity.scan', 'findings'));
  const aspects = Array.isArray(params['aspects']) ? (params['aspects'] as readonly string[]) : [];
  return ok({
    data: { scope: scope.map((doc) => doc.title), aspects, findings: proposal.findings, count: proposal.findings.length },
    summary: `${proposal.findings.length} continuity ${proposal.findings.length === 1 ? 'finding' : 'findings'} across ${scope.length} ${scope.length === 1 ? 'document' : 'documents'}`,
    affected: [],
  });
};

/** `prompt.variant` — the staged alternatives, returned as data. A read: nothing is written until the writer picks one (video-prompt-pack.md §6). */
export const promptVariantPort: ToolPort = (_params, context) => {
  if (context.proposal === undefined) return failure(nothingStaged('prompt.variant', 'alternatives'));
  const proposal = context.proposal as VariantProposal;
  return ok({
    data: { ...(proposal as unknown as Record<string, unknown>) },
    summary: `three ${proposal.variation} alternatives for shot ${proposal.shotNumber}. Nothing is written until one is picked.`,
    affected: [],
  });
};

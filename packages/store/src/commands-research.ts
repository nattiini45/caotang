/** The research record's applies — sources-and-evidence.md §6.1. Records live in `research.json`, beside the shelf. */

import {
  ApplyRefusal,
  type ApplyContext,
  type CommandApply,
  type ResearchCitationParams,
  type ResearchGapParams,
  type ResearchSaveParams,
} from '@caotang/bus';
import { researchValidationCommands } from '@caotang/bus/descriptors-sources-validate';
import { newId } from '@caotang/ids';
import type { Citation, ResearchFileData, ResearchGapStatus, ResearchRecord } from '@caotang/sources';
import type { CommandClock } from './commands.js';
import type { ProjectState } from './state.js';

type ResearchApply<P> = CommandApply<P, ProjectState>;
const narrow = <P>(apply: ResearchApply<P>) => apply as CommandApply;

function cloneResearch(research: ResearchFileData | undefined): ResearchFileData | undefined {
  return research === undefined ? undefined : { version: 1, records: [...research.records] };
}

/**
 * An undone first record restores an explicit empty record set rather than leaving `state.research` undefined: otherwise the next save
 * skips the research writer altogether and the record the first save already put on disk stays there.
 */
function restoredResearch(before: ResearchFileData | undefined): ResearchFileData {
  return before ?? { version: 1, records: [] };
}

/**
 * §6.1: an agent's citation is verified against the stored source text by its port, and its status, candidates and timestamps are
 * derived from that check. The command refuses verification metadata an agent supplies instead of trusting it.
 */
function assertDerivedCitations(citations: readonly ResearchCitationParams[] | undefined, context: ApplyContext): void {
  if (context.issuedBy !== 'agent' || citations === undefined) return;
  if (citations.some((citation) => citation.status !== undefined || citation.verifiedAt !== undefined || citation.candidates !== undefined || citation.annotationId !== undefined)) {
    throw new ApplyRefusal({
      code: 'invalid-params',
      message: 'an agent’s citation is verified from the stored source text, so its status, candidates, verifiedAt and annotationId are derived and cannot be supplied',
      correctiveHint: 'pass each citation with its source, address, span, quote and optional stance only',
    });
  }
}

function normalizeCitation(citation: ResearchCitationParams, stamp: string): Citation {
  return {
    id: citation.id,
    sourceId: citation.sourceId,
    ...(citation.annotationId === undefined ? {} : { annotationId: citation.annotationId }),
    address: 'page' in citation.address ? { page: citation.address.page } : { block: citation.address.block },
    start: citation.start,
    end: citation.end,
    quote: citation.quote,
    status: citation.status ?? 'verified',
    ...(citation.candidates === undefined
      ? {}
      : { candidates: citation.candidates.map((candidate) => ({ address: 'page' in candidate.address ? { page: candidate.address.page } : { block: candidate.address.block }, start: candidate.start, end: candidate.end })) }),
    ...(citation.stance === undefined ? {} : { stance: citation.stance }),
    verifiedAt: citation.verifiedAt ?? stamp,
  };
}

function describe(kind: 'answer' | 'finding'): string {
  return kind === 'answer' ? 'answer' : 'finding';
}

export function researchSaveApply(options: { clock: CommandClock }): ResearchApply<ResearchSaveParams> {
  return (state, params, context) => {
    const valid = researchValidationCommands.researchSave.validate(params, state);
    if (!valid.ok) throw new ApplyRefusal(valid.error);
    params = valid.value as ResearchSaveParams;
    assertDerivedCitations(params.citations, context);
    const before = cloneResearch(state.research);
    const stamp = new Date(options.clock.now()).toISOString();
    const current = state.research ?? { version: 1, records: [] };
    const records = [...current.records];
    let recordId: string;
    let created: boolean;
    let citationCount: number;
    if (params.id === undefined) {
      recordId = newId('r', { taken: new Set(records.map((record) => record.id)) });
      const citations = (params.citations ?? []).map((citation) => normalizeCitation(citation, stamp));
      records.push({
        id: recordId,
        kind: params.kind,
        title: params.title,
        body: params.body,
        citations,
        origin: params.origin ?? (context.issuedBy === 'agent' ? 'agent' : 'writer'),
        ...(params.sessionId === undefined ? {} : { sessionId: params.sessionId }),
        ...(params.turnId === undefined ? {} : { turnId: params.turnId }),
        createdAt: stamp,
        updatedAt: stamp,
      });
      citationCount = citations.length;
      created = true;
    } else {
      recordId = params.id;
      const index = records.findIndex((record) => record.id === recordId);
      const existing = records[index]!;
      // An update that leaves `citations` out keeps the record's evidence; only an explicit list replaces it.
      const citations = params.citations === undefined ? existing.citations : params.citations.map((citation) => normalizeCitation(citation, stamp));
      records[index] = {
        ...existing,
        title: params.title,
        body: params.body,
        citations,
        updatedAt: stamp,
      };
      citationCount = citations.length;
      created = false;
    }
    state.research = { version: 1, records };
    context.undo.compensate('restore the research record', () => {
      state.research = restoredResearch(before);
    });
    context.report({
      affected: [],
      summary: context.issuedBy === 'agent'
        ? `the agent’s ${created ? 'new' : 'changed'} research ${describe(params.kind)} “${params.title}”`
        : `${created ? 'saved' : 'updated'} the research ${describe(params.kind)} "${params.title}"`,
    });
    return { recordId, kind: params.kind, title: params.title, citations: citationCount, created };
  };
}

export function researchGapApply(options: { clock: CommandClock }): ResearchApply<ResearchGapParams> {
  return (state, params, context) => {
    const valid = researchValidationCommands.researchGap.validate(params, state);
    if (!valid.ok) throw new ApplyRefusal(valid.error);
    params = valid.value as ResearchGapParams;
    assertDerivedCitations(params.citations, context);
    const before = cloneResearch(state.research);
    const stamp = new Date(options.clock.now()).toISOString();
    const current = state.research ?? { version: 1, records: [] };
    const records = [...current.records];
    let recordId: string;
    let created: boolean;
    let title: string;
    let status: string;
    if (params.id === undefined) {
      recordId = newId('r', { taken: new Set(records.map((record) => record.id)) });
      title = params.title ?? '';
      status = params.status ?? 'open';
      records.push({
        id: recordId,
        kind: 'gap',
        title,
        body: params.body ?? '',
        citations: (params.citations ?? []).map((citation) => normalizeCitation(citation, stamp)),
        origin: params.origin ?? (context.issuedBy === 'agent' ? 'agent' : 'writer'),
        ...(params.sessionId === undefined ? {} : { sessionId: params.sessionId }),
        ...(params.turnId === undefined ? {} : { turnId: params.turnId }),
        status: status as ResearchGapStatus,
        createdAt: stamp,
        updatedAt: stamp,
      });
      created = true;
    } else {
      recordId = params.id;
      const index = records.findIndex((record) => record.id === recordId);
      const existing = records[index]!;
      const next: Record<string, unknown> = { ...existing, updatedAt: stamp };
      if (params.title !== undefined) next['title'] = params.title;
      if (params.body !== undefined) next['body'] = params.body;
      if (params.citations !== undefined) next['citations'] = params.citations.map((citation) => normalizeCitation(citation, stamp));
      if (params.status !== undefined) next['status'] = params.status;
      if (params.supersededBy === null) delete next['supersededBy'];
      else if (params.supersededBy !== undefined) next['supersededBy'] = params.supersededBy;
      records[index] = next as unknown as ResearchRecord;
      title = (next['title'] as string) ?? existing.title;
      status = ((next['status'] as string | undefined) ?? 'open');
      created = false;
    }
    state.research = { version: 1, records };
    context.undo.compensate('restore the research record', () => {
      state.research = restoredResearch(before);
    });
    context.report({
      affected: [],
      summary: context.issuedBy === 'agent'
        ? `the agent’s ${created ? 'new open gap' : 'changed gap'} “${title}”`
        : `${created ? 'opened the gap' : 'changed the gap'} "${title}" (${status})`,
    });
    return { recordId, status, created };
  };
}

/** Apply one research command through the lazy module, keeping the startup registration a single dynamic-import seam. */
export function apply(name: 'research.save' | 'research.gap', clock: CommandClock, state: ProjectState, params: unknown, context: ApplyContext): unknown {
  return researchApplyFactories({ clock })[name](state, params as never, context);
}

/** The lazy applies by command name. */
export function researchApplyFactories(options: { clock: CommandClock }): Record<'research.save' | 'research.gap', CommandApply> {
  return {
    'research.save': narrow(researchSaveApply(options)),
    'research.gap': narrow(researchGapApply(options)),
  };
}

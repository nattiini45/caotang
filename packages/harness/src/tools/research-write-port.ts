/**
 * The host-side `research.save` and `research.gap` ports (sources-and-evidence.md §6.1): write-confirm async ports over
 * the bus's own commands, so the record changes go through the gate, the activity log and the undo group like every other
 * project change. The validators resolve the citation shape; the bus's lazy apply re-runs them before its first write.
 *
 * Every citation an agent supplies is checked against the stored source projection here, before the command is dispatched:
 * its source must be on the shelf with reading text, and the quote must be the stored text at the cited address and span.
 * The record keeps the stored text as the quote and derives its verified status and timestamp; a status, candidates,
 * timestamp or highlight link the model claims is never accepted. Omitting `citations` on an update keeps the record's
 * citations; only an explicit list replaces them.
 */

import { ok, type CommandError, type ResearchCitationParams, type ResearchGapParams, type ResearchSaveParams, type Result } from '@caotang/bus';
import { researchValidationCommands } from '@caotang/bus/descriptors-sources-validate';
import { joined, projectionLines, verifyAnchor, type ReadingProjection } from '@caotang/sources';

import { failure, invalidParams } from '../errors.js';
import type { AsyncToolPort, CallParams, PortContext, ToolValue } from '../types.js';
import { readAnswer } from './result.js';

/** What the port needs from its host to check an agent's citation against the stored source. */
export interface ResearchWriteHost {
  /** The current reading projection of one shelf source, or undefined when it has none in the project. */
  readonly readProjection: (sourceId: string) => Promise<ReadingProjection | undefined>;
}

function saveParams(params: CallParams): Record<string, unknown> {
  return {
    ...(params['id'] === undefined ? {} : { id: params['id'] }),
    kind: params['kind'],
    title: params['title'],
    body: params['body'],
    ...(params['citations'] === undefined ? {} : { citations: params['citations'] }),
    origin: 'agent',
    ...(params['sessionId'] === undefined ? {} : { sessionId: params['sessionId'] }),
    ...(params['turnId'] === undefined ? {} : { turnId: params['turnId'] }),
  };
}

function gapParams(params: CallParams): Record<string, unknown> {
  return {
    ...(params['id'] === undefined ? {} : { id: params['id'] }),
    ...(params['title'] === undefined ? {} : { title: params['title'] }),
    ...(params['body'] === undefined ? {} : { body: params['body'] }),
    ...(params['citations'] === undefined ? {} : { citations: params['citations'] }),
    ...(params['status'] === undefined ? {} : { status: params['status'] }),
    ...(params['supersededBy'] === undefined ? {} : { supersededBy: params['supersededBy'] }),
    origin: 'agent',
    ...(params['sessionId'] === undefined ? {} : { sessionId: params['sessionId'] }),
    ...(params['turnId'] === undefined ? {} : { turnId: params['turnId'] }),
  };
}

/**
 * Checks every agent-supplied citation against the stored projection and returns the citation the record keeps: the stored
 * text at the cited span, with no verification metadata from the model. `undefined` stays `undefined` (an update keeps its
 * citations); an explicit empty list stays empty.
 */
async function verifyCitations(
  citations: readonly ResearchCitationParams[] | undefined,
  context: PortContext,
  host: ResearchWriteHost,
): Promise<Result<readonly ResearchCitationParams[] | undefined, CommandError>> {
  if (citations === undefined) return ok(undefined);
  const verified: ResearchCitationParams[] = [];
  for (const [index, citation] of citations.entries()) {
    const field = `citations[${index}]`;
    const source = context.state.sources?.sources.find((candidate) => candidate.id === citation.sourceId);
    if (source === undefined) {
      return failure(invalidParams(`${field} names source "${citation.sourceId}", which is not on the shelf`, 'cite a passage of a source on the shelf, as source.read returns it', field));
    }
    if (source.text === undefined) {
      return failure(invalidParams(`the source "${source.title}" has no reading text, so ${field} cannot be checked`, 'cite a source with a reading projection', field));
    }
    const projection = await host.readProjection(citation.sourceId);
    if (projection === undefined) {
      return failure(invalidParams(`the reading text of "${source.title}" is not in the project, so ${field} cannot be checked`, 'cite a source the project holds a reading projection for', field));
    }
    const anchor = {
      address: citation.address,
      from: citation.start,
      to: citation.end,
      exact: citation.quote,
      prefix: '',
      suffix: '',
      sourceSha: source.sha256 ?? '',
      textSha: source.text.sha256,
    };
    const check = verifyAnchor(anchor, projection, source.sha256, source.text.sha256);
    if (check.status !== 'verified') {
      return failure(invalidParams(
        `${field} is not the passage "${source.title}" holds at that address and span (${check.status})`,
        'quote the passage exactly as source.read returned it, with its page and span; read the page again if the source changed',
        field,
      ));
    }
    const lines = projectionLines(projection, citation.address);
    const stored = lines === undefined ? citation.quote : joined(lines).slice(citation.start, citation.end);
    verified.push({
      id: citation.id,
      sourceId: citation.sourceId,
      address: citation.address,
      start: citation.start,
      end: citation.end,
      quote: stored,
      ...(citation.stance === undefined ? {} : { stance: citation.stance }),
    });
  }
  return ok(verified);
}

function writePorts(host: ResearchWriteHost): { readonly 'research.save': AsyncToolPort; readonly 'research.gap': AsyncToolPort } {
  const save: AsyncToolPort = async (params: CallParams, context: PortContext): Promise<Result<ToolValue, CommandError>> => {
    const checked = researchValidationCommands.researchSave.validate(saveParams(params), context.state);
    if (!checked.ok) return failure(checked.error);
    const value = checked.value as ResearchSaveParams;
    const citations = await verifyCitations(value.citations, context, host);
    if (!citations.ok) return failure(citations.error);
    const command: ResearchSaveParams = citations.value === undefined ? value : { ...value, citations: citations.value };
    const outcome = await context.dispatchAsync('research.save', command as unknown as CallParams);
    if (!outcome.ok) return outcome;
    const result = outcome.value.result as { recordId: string; kind: 'answer' | 'finding'; title: string; citations: number; created: boolean };
    return ok(readAnswer(result, `${result.created ? 'saved' : 'updated'} the research ${result.kind} “${result.title}”`));
  };

  const gap: AsyncToolPort = async (params: CallParams, context: PortContext): Promise<Result<ToolValue, CommandError>> => {
    const checked = researchValidationCommands.researchGap.validate(gapParams(params), context.state);
    if (!checked.ok) return failure(checked.error);
    const value = checked.value as ResearchGapParams;
    const citations = await verifyCitations(value.citations, context, host);
    if (!citations.ok) return failure(citations.error);
    const command: ResearchGapParams = citations.value === undefined ? value : { ...value, citations: citations.value };
    const outcome = await context.dispatchAsync('research.gap', command as unknown as CallParams);
    if (!outcome.ok) return outcome;
    const result = outcome.value.result as { recordId: string; status: 'open' | 'resolved' | 'dropped'; created: boolean };
    return ok(readAnswer(result, `${result.created ? 'opened' : 'changed'} the research gap (${result.status})`));
  };

  return { 'research.save': save, 'research.gap': gap };
}

/** The two research write ports, wired by a host that has a project (the app, the SDK). */
export function createResearchWritePorts(host: ResearchWriteHost): { readonly 'research.save': AsyncToolPort; readonly 'research.gap': AsyncToolPort } {
  return writePorts(host);
}

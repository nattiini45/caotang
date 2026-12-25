/**
 * The host-side `research.save` and `research.gap` ports (sources-and-evidence.md §6.1): write-confirm async ports over
 * the bus's own commands, so the record changes go through the gate, the activity log and the undo group like every other
 * project change. The validators resolve the citation shape; the bus's lazy apply re-runs them before its first write.
 */

import { ok, type CommandError, type ResearchGapParams, type ResearchSaveParams, type Result } from '@caotang/bus';
import { researchValidationCommands } from '@caotang/bus/descriptors-sources-validate';

import { failure } from '../errors.js';
import type { AsyncToolPort, CallParams, PortContext, ToolValue } from '../types.js';
import { readAnswer } from './result.js';

function saveParams(params: CallParams): Record<string, unknown> {
  return {
    ...(params['id'] === undefined ? {} : { id: params['id'] }),
    kind: params['kind'],
    title: params['title'],
    body: params['body'],
    citations: params['citations'] ?? [],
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

const save: AsyncToolPort = async (params: CallParams, context: PortContext): Promise<Result<ToolValue, CommandError>> => {
  const checked = researchValidationCommands.researchSave.validate(saveParams(params), context.state);
  if (!checked.ok) return failure(checked.error);
  const value = checked.value as ResearchSaveParams;
  const outcome = await context.dispatchAsync('research.save', value as unknown as CallParams);
  if (!outcome.ok) return outcome;
  const result = outcome.value.result as { recordId: string; kind: 'answer' | 'finding'; title: string; citations: number; created: boolean };
  return ok(readAnswer(result, `${result.created ? 'saved' : 'updated'} the research ${result.kind} “${result.title}”`));
};

const gap: AsyncToolPort = async (params: CallParams, context: PortContext): Promise<Result<ToolValue, CommandError>> => {
  const checked = researchValidationCommands.researchGap.validate(gapParams(params), context.state);
  if (!checked.ok) return failure(checked.error);
  const value = checked.value as ResearchGapParams;
  const outcome = await context.dispatchAsync('research.gap', value as unknown as CallParams);
  if (!outcome.ok) return outcome;
  const result = outcome.value.result as { recordId: string; status: 'open' | 'resolved' | 'dropped'; created: boolean };
  return ok(readAnswer(result, `${result.created ? 'opened' : 'changed'} the research gap (${result.status})`));
};

/** The two research write ports, wired by a host that has a project (the app, the SDK). */
export function createResearchWritePorts(): { readonly 'research.save': AsyncToolPort; readonly 'research.gap': AsyncToolPort } {
  return { 'research.save': save, 'research.gap': gap };
}

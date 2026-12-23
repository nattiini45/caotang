/**
 * What a replay's two sides disagree about — agent-harness §8.1: the recorded turn's steps against the replay's, by
 * position, with the params that moved (`stepDiffs`); the texts the snapshot and the scratch copy disagree about, by
 * document body or binder synopsis (`draftDiffs`); and each side's usage summary.
 *
 * `replay/engine.ts` builds the `ReplayResult` from these; `replay.ts` re-exports the two diff functions.
 */

import type { Usage } from '@caotang/gateway';
import { countBody, nodeById, type ProjectState } from '@caotang/store';

import { canonicalJson } from '../../util.js';
import type { TurnReport } from '../events.js';
import type { ToolCallRecord } from '../trace.js';
import type { DraftDiff, RecordedCall, StepDiff, UsageSummary } from './types.js';

/** The recorded turn's steps against the replay's, by position, with the params that moved. */
export function stepDiffs(
  original: readonly ToolCallRecord[],
  replayed: readonly ToolCallRecord[],
): StepDiff[] {
  const count = Math.max(original.length, replayed.length);
  const diffs: StepDiff[] = [];
  for (let index = 0; index < count; index += 1) {
    const was = original[index];
    const now = replayed[index];
    const changed: string[] = [];
    if (was !== undefined && now !== undefined) {
      if (was.tool !== now.tool) changed.push('tool');
      else {
        const names = new Set([...Object.keys(was.params), ...Object.keys(now.params)]);
        for (const name of names) {
          if (canonicalJson(was.params[name]) !== canonicalJson(now.params[name])) changed.push(name);
        }
      }
    }
    diffs.push({
      index,
      ...(was === undefined ? {} : { original: { tool: was.tool, params: was.params } }),
      ...(now === undefined ? {} : { replay: { tool: now.tool, params: now.params } }),
      changedParams: changed.sort(),
    });
  }
  return diffs.filter((diff) => diff.original !== undefined || diff.replay !== undefined);
}

/**
 * The texts the two projects disagree about, so a writer can read what the other model would have written (§8.1). A turn's drafts are
 * its writes, and a write is only visible as the text it left: a document's body, or the synopsis the binder now holds. The comparison
 * is between the snapshot the turn started on and the scratch copy the replay changed, and a node either side has and the other does
 * not is reported too, with an empty text on the side that lacks it.
 */
export function draftDiffs(before: ProjectState, after: ProjectState): DraftDiff[] {
  const diffs: DraftDiff[] = [];
  const ids = new Set([...before.documents.keys(), ...after.documents.keys()]);
  for (const id of [...ids].sort()) {
    const original = before.documents.get(id)?.body ?? '';
    const replay = after.documents.get(id)?.body ?? '';
    if (original === replay) continue;
    const title = nodeById(after, id)?.title ?? nodeById(before, id)?.title ?? id;
    diffs.push({ docId: id, title, field: 'body', original, replay, words: { original: countBody(original).words, replay: countBody(replay).words } });
  }
  for (const node of after.manifest.tree) {
    if (!('synopsis' in node)) continue;
    const original = synopsisOf(before, node.id);
    if (original === node.synopsis) continue;
    diffs.push({ docId: node.id, title: node.title, field: 'synopsis', original, replay: node.synopsis, words: { original: countBody(original).words, replay: countBody(node.synopsis).words } });
  }
  return diffs;
}

/** A node's synopsis in a state, or `''` when the node or its synopsis is not there. */
function synopsisOf(state: ProjectState, id: string): string {
  const node = state.manifest.tree.find((candidate) => candidate.id === id);
  return node !== undefined && 'synopsis' in node ? node.synopsis : '';
}

export function usageSummary(usage: Usage, modelCalls: number, costUsd?: number): UsageSummary {
  return {
    promptTokens: usage.promptTokens,
    completionTokens: usage.completionTokens,
    modelCalls,
    ...(costUsd === undefined ? {} : { costUsd }),
  };
}

export function recordedUsage(calls: readonly RecordedCall[], report?: TurnReport): UsageSummary {
  if (report !== undefined) {
    return {
      promptTokens: report.tokens.promptTokens,
      completionTokens: report.tokens.completionTokens,
      modelCalls: report.modelCalls,
      ...(report.costUsd === undefined ? {} : { costUsd: report.costUsd }),
    };
  }
  let promptTokens = 0;
  let completionTokens = 0;
  let modelCalls = 0;
  for (const call of calls) {
    if (call.response === undefined) continue;
    promptTokens += call.response['gen_ai.usage.input_tokens'];
    completionTokens += call.response['gen_ai.usage.output_tokens'];
    modelCalls += 1;
  }
  return { promptTokens, completionTokens, modelCalls };
}

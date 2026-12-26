/**
 * The coherence review's scope: how a scope param is checked and normalized, how the review input (its plan,
 * context, extraction prompts, digest and revisions) is built from the project as it stands, and the targets
 * the pair reads or writes. Pure and synchronous: no model is called and nothing is written.
 */

import { ok, textDigest, type CommandError, type Result } from '@caotang/bus';
import { withheldState } from '@caotang/context';
import {
  SCAN_DOC_GUARD,
  planReview,
  resolveScope,
  reviewExtractionPrompt,
  snapshotManuscript,
  threadsByPayoff,
  type LlmCategory,
  type ReviewContext,
  type ReviewPlan,
  type ScopeSpec,
} from '@caotang/coherence';
import { messageOf } from '@caotang/ids';
import { getRevision, type ProjectState } from '@caotang/store';

import { reviewContextOf } from '../../coherence-review-context.js';
import { failure, invalidParams } from '../../errors.js';
import type { ToolTargets } from '../../targets.js';
import type { CallParams } from '../../types.js';
import { isRecord } from '../../util.js';
import { NO_NAMES } from '../briefs.js';
import { excludedBy, heldFile } from '../coherence.js';

export type ScopeInput = { readonly mode: 'doc' | 'changed' | 'full'; readonly docIds?: readonly string[] };
export type PromptText = { readonly system: string; readonly user: string; readonly jsonSchemaHint: Readonly<Record<string, unknown>> };
export type ReviewContextInput = { readonly plan: ReviewPlan; readonly context: ReviewContext; readonly prompts: ExtractionPrompt[]; readonly digest: string; readonly variant: string; readonly revisions: Record<string, number> };

export type ExtractionPrompt = {
  readonly docId: string;
  readonly title: string;
  readonly body: string;
  readonly revision: number;
  readonly truncated: boolean;
  readonly codexDropped: readonly string[];
  readonly storyDropped: readonly string[];
  readonly prompt: PromptText;
};

export function coherenceScopeRefine(params: CallParams): CommandError | undefined {
  const scope = params['scope'];
  if (!isRecord(scope)) return undefined;
  if (scope['mode'] === 'doc') {
    if (!Array.isArray(scope['docIds']) || scope['docIds'].length !== 1) {
      return invalidParams('scope mode "doc" names exactly one document in docIds', 'name one document id in scope.docIds, or use mode "changed" or "full"', 'params.scope');
    }
    return undefined;
  }
  if (scope['docIds'] !== undefined) {
    return invalidParams(`scope mode "${String(scope['mode'])}" takes no docIds; use mode "doc" for one document`, 'remove scope.docIds, or use mode "doc"', 'params.scope');
  }
  return undefined;
}

function normalized(params: CallParams): { readonly scope: ScopeInput; readonly categories?: readonly LlmCategory[]; readonly maxFindings?: number } {
  const scope = params['scope'] as ScopeInput;
  return {
    scope: { mode: scope.mode, ...(scope.docIds === undefined ? {} : { docIds: [...scope.docIds] }) },
    ...(Array.isArray(params['categories']) ? { categories: params['categories'] as readonly LlmCategory[] } : {}),
    ...(typeof params['maxFindings'] === 'number' ? { maxFindings: params['maxFindings'] } : {}),
  };
}

export function buildReviewInput(state: ProjectState, params: CallParams, withheld: ReadonlySet<string>): Result<ReviewContextInput, CommandError> {
  if (!isRecord(params['scope']) || !['doc', 'changed', 'full'].includes(String(params['scope']['mode']))) {
    return failure(invalidParams('coherence.review needs a scope object whose mode is "doc", "changed" or "full"', undefined, 'params.scope'));
  }
  const input = normalized(params);
  const file = heldFile(state);
  const context = reviewContextOf(withheld.size === 0 ? state : withheldState(state, withheld));
  const excluded = excludedBy(withheld);
  let plan: ReviewPlan;
  try {
    plan = planReview(state, file, {
      scope: input.scope as ScopeSpec,
      ...(input.categories === undefined ? {} : { categories: input.categories }),
      ...(input.maxFindings === undefined ? {} : { maxFindings: input.maxFindings }),
      ...(excluded === undefined ? {} : { isExcluded: excluded }),
    }, context);
  } catch (error) {
    return failure(invalidParams(messageOf(error), undefined, 'coherence.brief'));
  }
  if (plan.overGuard) {
    return failure(
      invalidParams(`This scope is over the ${SCAN_DOC_GUARD}-document guard, and an external coherence review has no writer confirmation step, so it cannot run the whole scope in one call`, 'review one document at a time with scope mode doc', 'params.scope'),
    );
  }
  const snapshot = snapshotManuscript(state, file, {
    includeDocIds: new Set(plan.scopeDocIds),
    ...(excluded === undefined ? {} : { isExcluded: excluded }),
  });
  const scenes = new Map(snapshot.scanned.map((scene) => [scene.docId, scene] as const));
  const threads = plan.categories.includes('timeline-plot') ? threadsByPayoff(state, file, excluded) : undefined;
  const prompts: ExtractionPrompt[] = [];
  for (const docId of plan.scopeDocIds) {
    const scene = scenes.get(docId);
    if (scene === undefined) return failure(invalidParams('a document in the review scope is no longer readable, so no brief was made', undefined, 'params.scope'));
    const prompt = reviewExtractionPrompt(scene, plan.categories, context, threads?.get(docId) ?? []);
    prompts.push({
      docId,
      title: scene.title,
      body: prompt.body,
      revision: getRevision(state, docId),
      truncated: prompt.truncated,
      codexDropped: prompt.codexDropped,
      storyDropped: prompt.storyDropped,
      prompt: { system: prompt.system, user: prompt.user, jsonSchemaHint: prompt.schema },
    });
  }
  const digest = textDigest(JSON.stringify({ plan, prompts: prompts.map((prompt) => prompt.prompt) }));
  const revisions = Object.fromEntries(prompts.map((prompt) => [prompt.docId, prompt.revision]));
  return ok({ plan, context, prompts, digest, variant: JSON.stringify(input), revisions });
}

export function coherenceScopeTarget(access: 'reads' | 'both'): ToolTargets {
  return (params, state, withheld = NO_NAMES) => {
    const scope = params['scope'];
    const touched = (ids: string[]) => ok({ reads: ids, writes: access === 'both' && params['verification'] !== undefined ? ids : [] });
    if (!isRecord(scope)) return touched([]);
    if (scope['mode'] === 'doc') return touched(Array.isArray(scope['docIds']) ? (scope['docIds'] as string[]) : []);
    if (scope['mode'] !== 'changed' && scope['mode'] !== 'full') return touched([]);
    try {
      const file = heldFile(state);
      const excluded = excludedBy(withheld);
      const snapshot = snapshotManuscript(state, file, {
        ...(excluded === undefined ? {} : { isExcluded: excluded }),
      });
      return touched(resolveScope(snapshot, file, { mode: scope['mode'] }).map((scene) => scene.docId));
    } catch {
      return touched([]);
    }
  };
}

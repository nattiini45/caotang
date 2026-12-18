/**
 * The model-backed tools (agent-harness §2, §8): the steps the loop drafts or stages before their card is shown. One row per tool
 * says what the step costs in model calls, which documents it reads when it is staged, which proposal shape its port accepts, and,
 * for the two tools that draft text for named documents, how far its draft reaches.
 */

import { resolveContainer } from '@caotang/dialogue';
import type { ProjectState } from '@caotang/store';

import type { PlanStep } from '../plan.js';
import { DOCUMENT, descendantsOf, resolveNode } from '../resolve.js';
import { asTimelineProposal } from '../tools/timeline-edit.js';
import { isRecord } from '../util.js';
import { asFindingsProposal, asSceneProposal, asSynopsisProposal, wordsOf } from './drafting.js';

/** The model calls a coherence review may make, as the host bounded and costed them. */
export interface ReviewCallBound {
  readonly extractCalls: number;
  readonly verifyCallsAtMost: number;
}

export function reviewCallBoundOk(value: unknown): value is ReviewCallBound {
  if (!isRecord(value)) return false;
  const extract = value['extractCalls'];
  const verify = value['verifyCallsAtMost'];
  return typeof extract === 'number' && Number.isInteger(extract) && extract >= 1 && typeof verify === 'number' && Number.isInteger(verify) && verify >= 0;
}

/** The documents and words a draft will change. */
export interface DraftReach {
  readonly docs: readonly string[];
  readonly words: number;
}

export interface ModelBacked {
  /** The model calls the step needs before its card is shown. */
  readonly calls: (step: PlanStep, review?: ReviewCallBound) => number;
  /** The ids of the documents the step reads when it is staged. A reference that does not resolve is left out: staging refuses it. */
  readonly reads: (state: ProjectState, step: PlanStep) => string[];
  /** Whether a staged proposal has the shape its tool's port reads. Stored data is untrusted, so a tampered or damaged one is refused. */
  readonly shapeOk: (proposal: unknown) => boolean;
  /** Read from the draft before it applies; a tool without it is counted after it has run, from the activity log. */
  readonly reach?: (state: ProjectState, step: PlanStep, proposal: unknown) => DraftReach;
}

export type ModelBackedTool =
  | 'scene.draft'
  | 'synopsis.fill'
  | 'continuity.scan'
  | 'shots.derive'
  | 'prompt.draft'
  | 'prompt.variant'
  | 'coherence.review'
  | 'pictures.transcribe'
  | 'dialogue.draft'
  | 'timeline.edit';

const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const strings = (value: unknown): string[] => listOf(value).filter((entry): entry is string => typeof entry === 'string');

/** The documents `refs` name, resolved as staging resolves them. */
const docIds = (state: ProjectState, refs: readonly unknown[], path: string): string[] =>
  strings(refs).flatMap((ref) => {
    const node = resolveNode(state, ref, DOCUMENT, 'document', path);
    return node.ok ? [node.value.id] : [];
  });

const oneCall = (): number => 1;
const noCall = (): number => 0;
const readsNothing = (): string[] => [];
const neverStaged = (): boolean => false;
const readsDoc = (state: ProjectState, step: PlanStep): string[] => docIds(state, [step.params['doc']], 'params.doc');

export const MODEL_BACKED: Readonly<Record<ModelBackedTool, ModelBacked>> = {
  'scene.draft': {
    calls: oneCall,
    reads: readsDoc,
    shapeOk: (proposal) => asSceneProposal(proposal) !== undefined,
    reach: (state, step, proposal) => {
      const node = resolveNode(state, String(step.params['doc']), DOCUMENT, 'document', 'params.doc');
      return { docs: node.ok ? [node.value.id] : [], words: asSceneProposal(proposal)?.words ?? 0 };
    },
  },
  'synopsis.fill': {
    calls: (step) => listOf(step.params['docs']).length,
    reads: (state, step) => docIds(state, listOf(step.params['docs']), 'params.docs'),
    shapeOk: (proposal) => asSynopsisProposal(proposal) !== undefined,
    reach: (_state, _step, proposal) => {
      const items = asSynopsisProposal(proposal)?.items ?? [];
      return { docs: items.map((item) => item.docId), words: items.reduce((sum, item) => sum + wordsOf(item.synopsis), 0) };
    },
  },
  'continuity.scan': {
    calls: oneCall,
    reads: (state, step) => {
      const scope = step.params['scope'];
      return Array.isArray(scope) ? docIds(state, scope, 'params.scope') : descendantsOf(state, 'manuscript').filter(DOCUMENT).map((node) => node.id);
    },
    shapeOk: (proposal) => asFindingsProposal(proposal) !== undefined,
  },
  'shots.derive': {
    calls: oneCall,
    reads: readsDoc,
    shapeOk: (proposal) => isRecord(proposal) && Array.isArray(proposal['shots']),
  },
  'prompt.draft': {
    calls: (step) => listOf(step.params['shots']).length,
    reads: (_state, step) => strings(step.params['shots']),
    shapeOk: (proposal) => isRecord(proposal) && typeof proposal['vendor'] === 'string' && Array.isArray(proposal['items']) && Array.isArray(proposal['refusals']),
  },
  'prompt.variant': {
    calls: oneCall,
    reads: (_state, step) => strings([step.params['shot']]),
    shapeOk: (proposal) => isRecord(proposal) && typeof proposal['shotId'] === 'string' && typeof proposal['base'] === 'string' && Array.isArray(proposal['alternatives']),
  },
  // The review's plan is staged before its card with no model call (coherence.md §7 tool 16); its calls are the bound the host gave it.
  'coherence.review': {
    calls: (_step, review) => (reviewCallBoundOk(review) ? review.extractCalls + review.verifyCallsAtMost : 0),
    reads: readsNothing,
    shapeOk: neverStaged,
  },
  // The schedule and route costs are staged before the card; generation and page review follow approval (pictures.md §8.4).
  'pictures.transcribe': { calls: noCall, reads: readsNothing, shapeOk: neverStaged },
  'dialogue.draft': {
    calls: oneCall,
    reads: (state, step) => {
      const container = typeof step.params['doc'] === 'string' ? resolveContainer(state, step.params['doc']) : undefined;
      return container?.ok === true ? [container.node.id] : [];
    },
    shapeOk: (proposal) => isRecord(proposal) && typeof proposal['ink'] === 'string' && typeof proposal['revision'] === 'number',
  },
  // The batch's ops and the values they are checked against are staged with no model call (timeline.md §5.1).
  'timeline.edit': { calls: noCall, reads: readsNothing, shapeOk: (proposal) => asTimelineProposal(proposal) !== undefined },
};

/** The row of a model-backed tool, or undefined for any other name. */
export function modelBackedOf(tool: string): ModelBacked | undefined {
  return Object.hasOwn(MODEL_BACKED, tool) ? MODEL_BACKED[tool as ModelBackedTool] : undefined;
}

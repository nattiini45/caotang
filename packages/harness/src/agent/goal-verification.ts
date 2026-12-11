import { assertNever, canMove, type MachineTable } from '@caotang/machine';
import { checkpointReadable, getBody, type GOAL_VERIFIER_UNAVAILABLE_CODES, type ProjectState } from '@caotang/store';

import { canonicalJson } from '../util.js';
import type { Reservation } from './budget.js';
import { documentsInScope } from './checks.js';
import type { GoalVerifierAdmission, GoalVerifierCallResult } from './goal-verifier-call.js';
import type { GoalVerifierInput, GoalVerifierSpec, GoalVerifierVerdict } from './goal-verifier.js';
import type { GoalCheckpoint } from './goal.js';

export type GoalVerifierCheck = GoalVerifierSpec & { readonly kind: 'verifier' };
export type GoalVerifierUnavailableCode = (typeof GOAL_VERIFIER_UNAVAILABLE_CODES)[number];

export interface GoalVerifierSource {
  readonly docId: string;
  readonly hash: string;
}

export interface GoalVerificationResult {
  readonly key: string;
  readonly iteration: number;
  readonly status: 'complete' | 'unavailable';
  readonly verdict?: GoalVerifierVerdict;
  readonly reason?: string;
  readonly code?: GoalVerifierUnavailableCode;
  readonly omitted: number;
  readonly truncated: boolean;
  readonly sources: readonly GoalVerifierSource[];
  readonly uncertainUsage?: true;
}

export interface PendingGoalVerification {
  readonly key: string;
  readonly iteration: number;
  readonly phase: 'prepared' | 'reserved' | 'settled';
  readonly input: GoalVerifierInput;
  readonly sources: readonly GoalVerifierSource[];
  readonly reservation?: Reservation;
  readonly uncertainUsage?: true;
}

/**
 * Where a goal's independent verification stands (agent-harness §7.2): not asked yet, a call in one of its saved phases, or a result.
 * A checkpoint holds the pending call or the result, never both, so the union is the checkpoint's own shape.
 */
export type GoalVerifierState =
  | { readonly kind: 'idle' }
  | { readonly kind: PendingGoalVerification['phase']; readonly pending: PendingGoalVerification }
  | { readonly kind: GoalVerificationResult['status']; readonly result: GoalVerificationResult };

export type GoalVerifierEvent =
  | { readonly type: 'prepare'; readonly pending: PendingGoalVerification }
  /** The call's admission, saved before and after it is sent: the phase it names becomes the pending phase. */
  | { readonly type: GoalVerifierAdmission['phase']; readonly reservation?: Reservation }
  /** A reservation left by an interruption is settled conservatively, its usage uncertain. */
  | { readonly type: 'recover' }
  | { readonly type: 'verdict'; readonly verdict: GoalVerifierVerdict }
  /** `iteration` is the one a state with no call or result is about. */
  | { readonly type: 'unavailable'; readonly key: string; readonly iteration: number; readonly reason: string; readonly code: GoalVerifierUnavailableCode };

const ADMITTED = { reserved: ['reserved'], released: ['prepared'], settled: ['settled'] } as const;

export const goalVerifierTable: MachineTable<GoalVerifierState, GoalVerifierEvent> = {
  id: 'goal.verifier',
  initial: 'idle',
  final: [],
  on: {
    idle: { prepare: ['prepared'], unavailable: ['unavailable'] },
    prepared: { ...ADMITTED, verdict: ['complete'], unavailable: ['unavailable'] },
    reserved: { ...ADMITTED, recover: ['settled'], verdict: ['complete'], unavailable: ['unavailable'] },
    settled: { ...ADMITTED, verdict: ['complete'], unavailable: ['unavailable'] },
    complete: { prepare: ['prepared'], unavailable: ['unavailable'] },
    unavailable: { prepare: ['prepared'], unavailable: ['unavailable'] },
  },
};

/** The next state; an event the table does not allow from this state leaves it as it is. */
export function stepGoalVerifier(state: GoalVerifierState, event: GoalVerifierEvent): GoalVerifierState {
  if (!canMove(goalVerifierTable, state.kind, event.type)) return state;
  switch (event.type) {
    case 'prepare':
      return { kind: 'prepared', pending: event.pending };
    case 'reserved':
    case 'released':
    case 'settled': {
      if (!('pending' in state)) return state;
      // Only a reserved call holds its reservation.
      const { reservation: _held, ...pending } = state.pending;
      const phase = ADMITTED[event.type][0];
      return { kind: phase, pending: { ...pending, phase, ...(event.reservation === undefined ? {} : { reservation: event.reservation }) } };
    }
    case 'recover': {
      if (state.kind !== 'reserved') return state;
      const { reservation: _settled, ...pending } = state.pending;
      return { kind: 'settled', pending: { ...pending, phase: 'settled', uncertainUsage: true } };
    }
    case 'verdict': {
      if (!('pending' in state)) return state;
      const { key, iteration, input, sources } = state.pending;
      return { kind: 'complete', result: { key, iteration, status: 'complete', verdict: event.verdict, omitted: input.omitted, truncated: input.truncated, sources } };
    }
    case 'unavailable': {
      const from = 'pending' in state
        ? { iteration: state.pending.iteration, omitted: state.pending.input.omitted, truncated: state.pending.input.truncated, uncertain: state.pending.uncertainUsage }
        : 'result' in state ? { iteration: state.result.iteration, omitted: state.result.omitted, truncated: state.result.truncated, uncertain: state.result.uncertainUsage } : undefined;
      return {
        kind: 'unavailable',
        result: {
          key: event.key, iteration: from?.iteration ?? event.iteration, status: 'unavailable', reason: event.reason, code: event.code,
          omitted: from?.omitted ?? 0, truncated: from?.truncated ?? false, sources: [], ...(from?.uncertain === true ? { uncertainUsage: true as const } : {}),
        },
      };
    }
    default:
      return assertNever(event);
  }
}

/** The state a checkpoint's verifier fields describe. */
export function goalVerifierStateOf(saved: Pick<GoalCheckpoint, 'verification' | 'pendingVerification'> | undefined): GoalVerifierState {
  if (saved?.pendingVerification !== undefined) return { kind: saved.pendingVerification.phase, pending: saved.pendingVerification };
  if (saved?.verification !== undefined) return { kind: saved.verification.status, result: saved.verification };
  return { kind: 'idle' };
}

/** The checkpoint's verifier fields for a state: the pending call or the result, or neither. */
export function goalVerifierFields(state: GoalVerifierState): Pick<GoalCheckpoint, 'verification' | 'pendingVerification'> {
  return 'pending' in state ? { pendingVerification: state.pending } : 'result' in state ? { verification: state.result } : {};
}

export type GoalVerifierPort = (
  input: GoalVerifierInput,
  save: (admission: GoalVerifierAdmission) => Promise<void>,
  fence: () => void,
) => Promise<GoalVerifierCallResult>;

export { goalVerifierDefinitionProblem as goalVerifierSpecProblem } from '@caotang/store';

export function recoverGoalVerifierCheckpoint(saved: GoalCheckpoint): { readonly checkpoint: GoalCheckpoint; readonly uncertainUsage: boolean } {
  if (!checkpointReadable(saved)) throw new Error('The saved goal checkpoint cannot be read safely.');
  const pending = saved.pendingVerification;
  if (pending?.phase !== 'reserved' || pending.reservation === undefined) {
    return { checkpoint: saved, uncertainUsage: pending?.uncertainUsage === true || saved.verification?.uncertainUsage === true };
  }
  const reservation = pending.reservation;
  const spend = { ...saved.spend };
  spend.promptTokens += reservation.promptTokens;
  spend.completionTokens += reservation.maxOutputTokens;
  spend.estimatedTokens += reservation.promptTokens + reservation.maxOutputTokens;
  if (reservation.price !== undefined) spend.costUsd = (spend.costUsd ?? 0) + (reservation.promptTokens * reservation.price.prompt + reservation.maxOutputTokens * reservation.price.completion) / 1000;
  const limits = saved.goal.limits;
  if (limits.maxTokens !== undefined) {
    const prompt = Math.max(spend.promptTokens, limits.maxTokens - spend.completionTokens);
    spend.estimatedTokens += prompt - spend.promptTokens;
    spend.promptTokens = prompt;
  }
  if (limits.maxCostUsd !== undefined) spend.costUsd = Math.max(spend.costUsd ?? 0, limits.maxCostUsd);
  if (limits.maxActiveMs !== undefined) spend.activeMs = Math.max(spend.activeMs, limits.maxActiveMs);
  const checkpoint: GoalCheckpoint = { ...saved, spend, ...goalVerifierFields(stepGoalVerifier(goalVerifierStateOf(saved), { type: 'recover' })) };
  if (!checkpointReadable(checkpoint)) throw new Error('The verifier reservation cannot be recovered safely.');
  return { checkpoint, uncertainUsage: true };
}

export function snapshotGoalVerifierState(state: ProjectState): ProjectState {
  return {
    ...state,
    manifest: { ...state.manifest, tree: state.manifest.tree.map(node => ({ ...node })) },
    documents: new Map([...state.documents].map(([id, record]) => [id, { ...record }])),
    ...(state.coherence === undefined ? {} : { coherence: { ...state.coherence, reviewState: structuredClone(state.coherence.reviewState) } }),
  };
}

export async function goalVerifierSources(
  spec: GoalVerifierSpec,
  ids: readonly string[],
  state: ProjectState,
  withheld: () => ReadonlySet<string>,
): Promise<{ readonly sources: readonly GoalVerifierSource[]; readonly fence: () => void }> {
  const scope = spec.scope.mode === 'changed' ? { mode: 'full' } as const : spec.scope;
  const nodes = documentsInScope(state, scope, withheld()).nodes;
  const captured = [...new Set(ids)].map(docId => {
    const node = nodes.find(candidate => candidate.id === docId);
    if (node === undefined || !state.documents.has(docId)) throw new Error('The verifier passages are no longer readable in their scope.');
    return { docId, title: node.title, synopsis: node.synopsis, status: node.status, body: getBody(state, docId) };
  });
  const sources = await Promise.all(captured.map(async value => {
    const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalJson(value))));
    return { docId: value.docId, hash: [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('') };
  }));
  const fence = (): void => {
    const current = documentsInScope(state, scope, withheld()).nodes;
    for (const value of captured) {
      const node = current.find(candidate => candidate.id === value.docId);
      if (node === undefined || !state.documents.has(value.docId) || node.title !== value.title || node.synopsis !== value.synopsis || node.status !== value.status || getBody(state, value.docId) !== value.body) {
        throw new Error('The verifier passages changed or are no longer readable in their scope.');
      }
    }
  };
  fence();
  return { sources, fence };
}

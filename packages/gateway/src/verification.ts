import { assertNever, canMove, defineMachine, type MachineTable } from '@caotang/machine';
import { isRecord } from './guards.js';
import type { ProfileVerification } from './types.js';

export type VerificationEvent =
  | { readonly type: 'check'; readonly attempt: number }
  | { readonly type: 'passed'; readonly attempt: number; readonly checkedAt: number }
  | { readonly type: 'failed'; readonly attempt: number; readonly checkedAt: number }
  | { readonly type: 'invalidate' };

export const providerVerificationTable: MachineTable<ProfileVerification, VerificationEvent> = {
  id: 'provider.verification', initial: 'unknown', final: [],
  on: {
    unknown: { check: ['checking'], invalidate: ['unknown'] },
    checking: { check: ['checking'], passed: ['checking', 'verified'], failed: ['checking', 'failed'], invalidate: ['unknown'] },
    verified: { check: ['checking'], invalidate: ['unknown'] },
    failed: { check: ['checking'], invalidate: ['unknown'] },
  },
};

export const providerVerificationMachine = defineMachine(providerVerificationTable, (state, event): ProfileVerification => {
  if (!canMove(providerVerificationTable, state.kind, event.type)) return state;
  switch (event.type) {
    case 'check': return { kind: 'checking', attempt: event.attempt };
    case 'invalidate': return { kind: 'unknown' };
    case 'passed':
    case 'failed':
      if (state.kind !== 'checking' || state.attempt !== event.attempt) return state;
      return { kind: event.type === 'passed' ? 'verified' : 'failed', checkedAt: event.checkedAt };
    default: return assertNever(event);
  }
});

export function readVerification(value: unknown): ProfileVerification {
  const { kind, checkedAt } = isRecord(value) ? value : {};
  const known = (kind === 'verified' || kind === 'failed') && typeof checkedAt === 'number' && Number.isFinite(checkedAt) && checkedAt >= 0;
  return known ? { kind, checkedAt } : { kind: 'unknown' };
}

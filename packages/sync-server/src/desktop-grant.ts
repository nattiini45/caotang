import type { Machine, MachineTable } from '@caotang/machine';

export interface DesktopGrantAccount {
  readonly id: string;
  readonly githubId: string;
  readonly revision: number;
}

/** One desktop connection's grant, as its hub keeps it: nothing yet, approved by a browser, or spent. */
export type DesktopGrantState =
  | { readonly kind: 'waiting' }
  | { readonly kind: 'approved'; readonly account: DesktopGrantAccount }
  | { readonly kind: 'closed' };
export type DesktopGrantAction =
  | { readonly type: 'approve'; readonly account: DesktopGrantAccount }
  | { readonly type: 'redeem' | 'cancel' };
export type DesktopGrantResult =
  | { readonly kind: 'closed' | 'pending' | 'approved' }
  | { readonly kind: 'redeemed'; readonly account: DesktopGrantAccount };

/** A second approval leaves the first standing, and a redeem before approval waits: neither is listed, so neither moves. */
export const desktopGrantTable = {
  id: 'sync-server.desktop-grant',
  initial: 'waiting',
  final: ['closed'],
  on: {
    waiting: { approve: ['approved'], cancel: ['closed'] },
    approved: { redeem: ['closed'], cancel: ['closed'] },
    closed: {},
  },
} as const satisfies MachineTable<DesktopGrantState, DesktopGrantAction>;

export const desktopGrantMachine: Machine<DesktopGrantState, DesktopGrantAction> = {
  table: desktopGrantTable,
  step(state, action) {
    const row: Partial<Record<DesktopGrantAction['type'], readonly DesktopGrantState['kind'][]>> = desktopGrantTable.on[state.kind];
    const target = row[action.type]?.[0];
    if (target === undefined) return state;
    return target === 'approved' && action.type === 'approve' ? { kind: 'approved', account: action.account } : { kind: 'closed' };
  },
};

/** What the caller is told about a step from `before` to `after`. */
function resultOf(before: DesktopGrantState, after: DesktopGrantState, action: DesktopGrantAction): DesktopGrantResult {
  if (after.kind === 'approved' && before.kind === 'waiting') return { kind: 'approved' };
  if (action.type === 'redeem' && before.kind === 'waiting') return { kind: 'pending' };
  if (action.type === 'redeem' && before.kind === 'approved') return { kind: 'redeemed', account: before.account };
  return { kind: 'closed' };
}

const KEY = 'desktop-grant';
/** The grant as storage holds it; a waiting grant is no row at all. */
type StoredGrant = { readonly state: 'approved'; readonly account: DesktopGrantAccount } | { readonly state: 'closed' };

/** Steps the stored grant in one transaction; a grant that moved is written back with an alarm that forgets it at expiry. */
export function settleDesktopGrant(storage: DurableObjectStorage, action: DesktopGrantAction, expires: number): Promise<DesktopGrantResult> {
  return storage.transaction(async (txn): Promise<DesktopGrantResult> => {
    if (Date.now() >= expires) return { kind: 'closed' };
    const saved = await txn.get<StoredGrant>(KEY);
    const before: DesktopGrantState = saved === undefined ? { kind: 'waiting' }
      : saved.state === 'approved' ? { kind: 'approved', account: saved.account } : { kind: 'closed' };
    const after = desktopGrantMachine.step(before, action);
    if (after !== before) {
      await txn.put<StoredGrant>(KEY, after.kind === 'approved' ? { state: 'approved', account: after.account } : { state: 'closed' });
      await txn.setAlarm(expires);
    }
    return resultOf(before, after, action);
  });
}

export async function forgetDesktopGrant(storage: DurableObjectStorage): Promise<boolean> {
  return storage.delete(KEY);
}

import { checkMachine } from '@caotang/machine/testing';
import { describe, expect, it } from 'vitest';
import { desktopGrantMachine, settleDesktopGrant, type DesktopGrantAction, type DesktopGrantState } from '../src/desktop-grant.js';

const account = { id: 'account-1', githubId: 'github:1', revision: 1 };

/** The slice of Durable Object storage a grant uses: one key, one alarm, and a transaction over both. */
function storage(saved?: unknown) {
  const values = new Map<string, unknown>(saved === undefined ? [] : [['desktop-grant', saved]]);
  const writes: unknown[] = [];
  let alarm: number | null = null;
  const txn = {
    async get(key: string) { return values.get(key); },
    async put(key: string, value: unknown) { values.set(key, value); writes.push(value); },
    async setAlarm(at: number) { alarm = at; },
  };
  const fake = { transaction: async <T>(body: (transaction: typeof txn) => Promise<T>) => body(txn) };
  return { fake: fake as unknown as DurableObjectStorage, writes, alarm: () => alarm };
}

describe('the desktop grant', () => {
  it('has an exhaustive lifecycle whose closed grant cannot move again', () => {
    const states: DesktopGrantState[] = [{ kind: 'waiting' }, { kind: 'approved', account }, { kind: 'closed' }];
    const events: DesktopGrantAction[] = [{ type: 'approve', account }, { type: 'redeem' }, { type: 'cancel' }];
    expect(checkMachine(desktopGrantMachine, { states, events })).toEqual([]);
  });

  const approved = { state: 'approved', account };
  it.each([
    ['approves a waiting grant', undefined, { type: 'approve', account }, { kind: 'approved' }, [approved]],
    ['keeps a redeem waiting until a browser approves', undefined, { type: 'redeem' }, { kind: 'pending' }, []],
    ['closes a waiting grant on cancel', undefined, { type: 'cancel' }, { kind: 'closed' }, [{ state: 'closed' }]],
    ['refuses a second approval and leaves the first standing', approved, { type: 'approve', account }, { kind: 'closed' }, []],
    ['redeems an approved grant once', approved, { type: 'redeem' }, { kind: 'redeemed', account }, [{ state: 'closed' }]],
    ['closes an approved grant on cancel', approved, { type: 'cancel' }, { kind: 'closed' }, [{ state: 'closed' }]],
    ['answers closed for a spent grant', { state: 'closed' }, { type: 'redeem' }, { kind: 'closed' }, []],
  ] as const)('%s', async (_name, saved, action, result, writes) => {
    const store = storage(saved);
    const expires = Date.now() + 60_000;
    expect(await settleDesktopGrant(store.fake, action as DesktopGrantAction, expires)).toEqual(result);
    expect(store.writes).toEqual(writes);
    expect(store.alarm()).toBe(writes.length ? expires : null);
  });

  it('closes an expired grant without writing it', async () => {
    const store = storage();
    expect(await settleDesktopGrant(store.fake, { type: 'approve', account }, Date.now())).toEqual({ kind: 'closed' });
    expect(store.writes).toEqual([]);
  });
});

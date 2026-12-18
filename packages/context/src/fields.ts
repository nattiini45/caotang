/** Field copying for the projections and scrubs: an optional field is copied only when it is set, so no key holds `undefined`. */

import type { ActivityEntry } from '@caotang/bus';

import type { RecentTurn } from './types.js';

/** The fields of `source` named in `keys` that are set, in the order named. */
export function definedOf<T extends object, K extends keyof T>(source: T, keys: readonly K[]): Partial<Pick<T, K>> {
  const out: Partial<Pick<T, K>> = {};
  for (const key of keys) if (source[key] !== undefined) out[key] = source[key];
  return out;
}

/** A recent turn's optional fields after its outcome, as a projected or scrubbed turn carries them. */
export const TURN_FIELDS = ['undoGroupId', 'restoredAt', 'restoredFromStep', 'rewound', 'hidden', 'external', 'readPolicy'] as const satisfies readonly (keyof RecentTurn)[];

/** An activity row's optional ids, as a projected or scrubbed row carries them. */
export const ROW_ID_FIELDS = ['turnId', 'callId', 'undoGroupId'] as const satisfies readonly (keyof ActivityEntry)[];

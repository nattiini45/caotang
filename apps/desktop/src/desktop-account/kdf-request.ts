import type { KdfDescriptor } from '@caotang/crypto';
import { isRecord } from '@caotang/ids';

export interface DeriveRequest {
  readonly id: number;
  readonly descriptor: KdfDescriptor;
  readonly passphrase: Uint8Array;
  readonly salt: Uint8Array;
}

/** The request id, when a message carries one the main thread could be waiting on. */
export function requestId(data: unknown): number | undefined {
  const id = isRecord(data) ? data['id'] : undefined;
  return Number.isSafeInteger(id) ? (id as number) : undefined;
}

/** True when a message is the one shape the unlock sends: an id, a descriptor object and two byte arrays. */
export function isDeriveRequest(data: unknown): data is DeriveRequest {
  if (requestId(data) === undefined) return false;
  const { descriptor, passphrase, salt } = data as Record<string, unknown>;
  return typeof descriptor === 'object' && descriptor !== null && passphrase instanceof Uint8Array && salt instanceof Uint8Array;
}

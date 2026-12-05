import type { KdfDescriptor } from '@caotang/crypto';

export interface DeriveRequest {
  readonly id: number;
  readonly descriptor: KdfDescriptor;
  readonly passphrase: Uint8Array;
  readonly salt: Uint8Array;
}

/** The request id, when a message carries one the main thread could be waiting on. */
export function requestId(data: unknown): number | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const id = (data as { id?: unknown }).id;
  return Number.isSafeInteger(id) ? (id as number) : undefined;
}

/** True when a message is the one shape the unlock sends: an id, a descriptor object and two byte arrays. */
export function isDeriveRequest(data: unknown): data is DeriveRequest {
  if (requestId(data) === undefined) return false;
  const { descriptor, passphrase, salt } = data as Record<string, unknown>;
  return typeof descriptor === 'object' && descriptor !== null && passphrase instanceof Uint8Array && salt instanceof Uint8Array;
}

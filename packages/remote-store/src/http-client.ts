/**
 * What the three HTTP clients share: their option checks, the retry loop, and the session refusal. Every call sends the
 * same-origin session cookie; a 503 or a network failure is retried with a growing pause, and the last failure is
 * {@link RemoteUnavailableError}.
 */
import { RemoteUnavailableError } from './blob-store.js';

/** A project id or a device label: at most 64 letters, digits, - and _. */
export const LABEL = /^[A-Za-z0-9_-]{1,64}$/;

/** The session is not the one the caller thinks it is: sign in again, or load the account again. */
export class RemoteSessionError extends Error {
  constructor(readonly status: number) {
    super('this browser is no longer signed in to that account. Sign in again.');
    this.name = 'RemoteSessionError';
  }
}

export function checkOrigin(value: string): void {
  let origin: URL;
  try {
    origin = new URL(value);
  } catch {
    throw new RangeError('Use the server’s HTTPS origin without a path.');
  }
  if (origin.protocol !== 'https:' || origin.origin !== value) throw new RangeError('Use the server’s HTTPS origin without a path.');
}

export function checkProjectId(value: string): void {
  if (!LABEL.test(value)) throw new RangeError('Use a project id of at most 64 letters, digits, - and _.');
}

export function checkDevice(value: string): void {
  if (!LABEL.test(value)) throw new RangeError('Use a device label of at most 64 letters, digits, - and _.');
}

export function checkAccountId(value: string): void {
  if (value === '') throw new RangeError('Use the account id this browser is signed in as.');
}

/** Total attempts per call, including the first; 3 unless the caller says otherwise. */
export function attemptsOf(value: number | undefined): number {
  const attempts = value ?? 3;
  if (!Number.isSafeInteger(attempts) || attempts < 1) throw new RangeError('Use at least one attempt.');
  return attempts;
}

/**
 * Sends until the answer is neither a 503 nor one `again` asks to retry, pausing 200 ms longer before each retry. A
 * discarded answer's body is cancelled.
 */
export async function withRetries(attempts: number, send: () => Promise<Response>, again: (response: Response) => boolean = () => false): Promise<Response> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
    let response: Response;
    try {
      response = await send();
    } catch {
      continue;
    }
    if (response.status === 503 || again(response)) {
      await response.body?.cancel();
      continue;
    }
    return response;
  }
  throw new RemoteUnavailableError();
}

/** A 401 or 412: the session ended or now names another account. */
export function refuseSession(response: Response): void {
  if (response.status === 401 || response.status === 412) throw new RemoteSessionError(response.status);
}

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

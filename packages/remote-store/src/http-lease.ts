/**
 * The per-device project lease — [hosted.md §7](docs/architecture/hosted.md), [sync-server.md](../../../docs/architecture/sync-server.md).
 * One device edits a project at a time and the others read it. The lease is soft: a heartbeat renews it, it expires on
 * its own when this device stops sending one (a closed tab, a lost network), and any device may take it over once the
 * writer says so. A write from another device is refused while it is live, so the second device is read-only in fact
 * as well as in the interface.
 *
 * The device names itself with a label it draws once per session and keeps. It authorizes nothing — the account still
 * comes from the session cookie — and it is never shown to another device. Every call also names the signed-in account
 * (`X-Caotang-Account`), which the server checks as a precondition beside the cookie: a browser whose cookie moved to
 * another account gets a refusal to read again rather than another project's lease.
 */
import { attemptsOf, checkAccountId, checkDevice, checkOrigin, checkProjectId, refuseSession, withRetries } from './http-client.js';

export interface LeaseState {
  /** Whether this device holds the lease now. A refusal to take it is an answer, not an error. */
  readonly leased: boolean;
  /** When the lease ends, as epoch milliseconds. With `leased: false`, when the other device's lease lapses. */
  readonly until: number;
}

export interface TakeOptions {
  /**
   * `true` takes the lease from another device whatever it is doing (the writer's "edit here instead"); `'idle'` takes it only when
   * the holder has not typed for the server's idle threshold or its lease lapsed, which the server decides (hosted.md §7).
   */
  readonly takeover?: boolean | 'idle';
  /** Milliseconds since this device's last keystroke in the project, so the server can tell an idle holder from an active one. */
  readonly active?: number;
}

/** The server does not know `takeover: 'idle'`: an older server, so the caller asks the writer as before. */
export class LeaseModeUnsupported extends Error {
  constructor() {
    super('the server does not offer idle lease handover');
    this.name = 'LeaseModeUnsupported';
  }
}

export interface ProjectLease {
  /** Takes the lease, or renews this device's own; with `takeover`, takes it from another device. */
  take(options?: TakeOptions): Promise<LeaseState>;
  /** Hands it back, so another device need not wait for it to lapse. */
  release(): Promise<void>;
}

export interface HttpLeaseOptions {
  /** The server's HTTPS origin, without a path. */
  readonly origin: string;
  readonly projectId: string;
  /** The account this browser is signed in as, as the shell read it. The server refuses a lease call without it. */
  readonly accountId: string;
  /** This session's label: at most 64 letters, digits, - and _. The same label goes on every blob write. */
  readonly device: string;
  readonly fetch?: typeof fetch;
  /** Total attempts per call, including the first. Defaults to 3. */
  readonly attempts?: number;
}

export function createHttpLease(options: HttpLeaseOptions): ProjectLease {
  checkOrigin(options.origin);
  checkProjectId(options.projectId);
  checkAccountId(options.accountId);
  checkDevice(options.device);
  const attempts = attemptsOf(options.attempts);
  const call = options.fetch ?? fetch;
  const url = `${options.origin}/v1/projects/${options.projectId}/lease`;
  const headers = { 'X-Caotang-Account': options.accountId, 'X-Caotang-Device': options.device };

  const request = (method: string, extra: Record<string, string> = {}): Promise<Response> =>
    withRetries(attempts, () => call(url, { method, credentials: 'include', cache: 'no-store', headers: { ...headers, ...extra } }));

  return {
    take: async (takeOptions): Promise<LeaseState> => {
      const extra: Record<string, string> = {};
      if (takeOptions?.takeover === true) extra['X-Caotang-Takeover'] = '1';
      if (takeOptions?.takeover === 'idle') extra['X-Caotang-Takeover'] = 'idle';
      if (takeOptions?.active !== undefined && Number.isFinite(takeOptions.active)) {
        extra['X-Caotang-Active'] = String(Math.min(Math.max(0, Math.round(takeOptions.active)), 86_400_000));
      }
      const response = await request('POST', extra);
      refuseSession(response);
      if (response.status === 400 && takeOptions?.takeover === 'idle') {
        await response.body?.cancel();
        throw new LeaseModeUnsupported();
      }
      if (response.status !== 200) {
        await response.body?.cancel();
        throw new Error(`the server refused the project lease (HTTP ${response.status})`);
      }
      const body: unknown = await response.json();
      if (body === null || typeof body !== 'object' || typeof (body as { leased?: unknown }).leased !== 'boolean' || !Number.isSafeInteger((body as { until?: unknown }).until)) {
        throw new Error('the server returned a malformed lease answer');
      }
      const { leased, until } = body as { leased: boolean; until: number };
      return { leased, until };
    },
    release: async (): Promise<void> => {
      const response = await request('DELETE');
      refuseSession(response);
      await response.body?.cancel();
      if (response.status === 204 || response.status === 409) return;
      throw new Error(`the server refused to release the project lease (HTTP ${response.status})`);
    },
  };
}

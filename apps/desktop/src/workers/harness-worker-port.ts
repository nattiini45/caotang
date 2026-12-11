
import { t } from '@lingui/core/macro';

import type { ScanComputeOutcome } from '@caotang/coherence';
import type { AssembledCall, LanguagePolicy, ProjectedContextInput, ScanWorkerInput } from '@caotang/harness';

import type { HarnessWorkerReply, HarnessWorkerRequest } from './harness-protocol.js';
import { harnessWorkerUrl } from './harness-worker-url.js';
import { WorkerRpc } from './worker-rpc.js';

export interface HarnessWorkerHandle {
  assemble(input: ProjectedContextInput, role: string, languages: LanguagePolicy | undefined, signal?: AbortSignal): Promise<AssembledCall>;
  scan(input: ScanWorkerInput, signal?: AbortSignal): Promise<ScanComputeOutcome>;
  dispose(): void;
}

const unavailable = (): Error => new Error(t`Background preparation is unavailable. Nothing was written. Try again, or reopen the project in a browser with worker support.`);
const cancelled = (): Error => new Error(t`The background preparation was cancelled.`);

/** A failed reply settles its own call; any other reply is checked against its operation's shape before it can settle one. */
async function wellFormed(reply: Record<string, unknown>): Promise<boolean> {
  const { callOk, outcomeOk } = await import('./harness-worker-validation.js');
  return reply['ok'] === true && (reply['op'] === 'assemble' ? callOk(reply['call']) : reply['op'] === 'scan' && outcomeOk(reply['outcome']));
}

export function createHarnessWorker(): HarnessWorkerHandle {
  let closed = false;
  const rpc = new WorkerRpc<HarnessWorkerRequest, HarnessWorkerReply>({
    start: () => new Worker(new URL(harnessWorkerUrl, import.meta.url), { type: 'module' }),
    broken: unavailable,
    strict: true,
    cancelled,
    unsendable: unavailable,
    abandon: 'drop',
    accept: (reply) => (reply['ok'] === false && typeof reply['error'] === 'string') || wellFormed(reply),
  });

  const send = (build: (id: number) => HarnessWorkerRequest, signal: AbortSignal | undefined): Promise<HarnessWorkerReply> => {
    if (signal?.aborted === true) return Promise.reject(cancelled());
    if (closed) return Promise.reject(unavailable());
    return rpc.call(build, [], signal);
  };

  return {
    assemble: (input, role, languages, signal) =>
      send((id) => ({ id, op: 'assemble', input, role, ...(languages === undefined ? {} : { languages }) }), signal).then((reply) => {
        if (!reply.ok || reply.op !== 'assemble') throw unavailable();
        return reply.call;
      }),
    scan: (input, signal) =>
      send((id) => ({ id, op: 'scan', input }), signal).then((reply) => {
        if (!reply.ok || reply.op !== 'scan') throw unavailable();
        return reply.outcome;
      }),
    dispose: (): void => {
      closed = true;
      rpc.failAll(unavailable());
    },
  };
}

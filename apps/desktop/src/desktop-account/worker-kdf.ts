/**
 * The main thread's side of {@link kdf-worker}: a {@link Kdf} the crypto package derives through, so an unlock builds
 * the same KEK it would build inline while the work happens off the thread. The worker starts on the first derivation
 * and is reused; the hash-wasm WASM therefore still enters only on setup, unlock and recovery.
 */
import { CryptoError, type Kdf, type KdfDescriptor } from '@caotang/crypto';
import { WorkerRpc } from '../workers/worker-rpc.js';
import type { DeriveReply, DeriveRequest } from './kdf-worker.js';

export interface WorkerKdf {
  /** The Kdf that derives this record's descriptor in the worker. */
  resolve(descriptor: KdfDescriptor): Kdf;
  /** Terminates the worker; the next derivation starts a fresh one. */
  close(): void;
}

const cancelled = (): Error => new Error('The derivation was cancelled.');

export function workerKdf(): WorkerKdf {
  const rpc = new WorkerRpc<DeriveRequest, DeriveReply>({
    start: () => new Worker(new URL('./kdf-worker.ts', import.meta.url), { type: 'module', name: 'caotang-unlock' }),
    broken: () => new Error('The derivation worker stopped.'),
    cancelled,
    unsendable: (error) => (error instanceof Error ? error : new Error('The derivation could not start.')),
  });

  return {
    resolve(descriptor: KdfDescriptor): Kdf {
      return {
        id: descriptor.id,
        async derive(passphrase: Uint8Array, salt: Uint8Array): Promise<Uint8Array> {
          // Copies, because a transferred buffer is detached in the sender: the crypto package reads the salt again
          // after deriving (it lands in the record the server stores), so handing the caller's own buffers to the
          // worker would leave that record with an empty salt.
          const copies = { passphrase: passphrase.slice(), salt: salt.slice() };
          const reply = await rpc.call((id) => ({ id, descriptor, ...copies }), [copies.passphrase.buffer, copies.salt.buffer]);
          if (!reply.ok) throw new CryptoError('invalid-argument', reply.failure);
          return reply.bytes;
        },
      };
    },
    close(): void {
      rpc.failAll(cancelled());
    },
  };
}

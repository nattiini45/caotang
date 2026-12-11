import type { HighWaterMarks, ProjectKeySource } from '@caotang/crypto';
import { EncryptedRemoteArtifactFs, type RemoteBlobStore } from '../src/index.js';
import type { FakeBlobServer } from './fake-blob-server.js';

export const PROJECT_ID = 'p_LIGHTHOUSE';

/** A device that opens the project over `store`, with the marks it remembers when given. */
export function openOver(store: RemoteBlobStore, key: ProjectKeySource, highWater?: HighWaterMarks): Promise<EncryptedRemoteArtifactFs> {
  return EncryptedRemoteArtifactFs.open({ store, projectId: PROJECT_ID, projectKey: key, ...(highWater ? { highWater } : {}) });
}

/** A device that opens the project from the fake server. */
export function device(server: FakeBlobServer, key: ProjectKeySource, highWater?: HighWaterMarks): Promise<EncryptedRemoteArtifactFs> {
  return openOver(server.client(), key, highWater);
}

/** The server as this device sees it, with every successful write name kept so a test can count the index swaps. */
export function watched(server: FakeBlobServer): { store: RemoteBlobStore; writes: string[] } {
  const client = server.client();
  const writes: string[] = [];
  return {
    writes,
    store: {
      get: (name) => client.get(name),
      delete: (name) => client.delete(name),
      list: () => client.list(),
      put: async (name, bytes, precondition) => {
        const result = await client.put(name, bytes, precondition);
        writes.push(name);
        return result;
      },
    },
  };
}

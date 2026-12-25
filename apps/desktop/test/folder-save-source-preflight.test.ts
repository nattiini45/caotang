import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  SESSIONS_FILE,
  appendSession,
  createEmptyManifest,
  createProjectState,
  writeProjectState,
  writeSourceFile,
} from '@caotang/store';
import { closeOpenedStores, openTestStore } from '@caotang/store/testing';

import { memoryFolder } from '../../../e2e/unit/memory-folder.js';
import { saveFolder } from '../src/app/folder-save.js';
import { folderArtifactFs } from '../src/app/fs-access.js';
import { ProjectSession } from '../src/app/session.js';

const SOURCE = 'sources/s_0123456789.pdf';
const PICTURE = 'assets/a_0123456789.png';

beforeEach(() => {
  vi.stubGlobal('document', new EventTarget());
  vi.stubGlobal('window', new EventTarget());
  const held = new Set<string>();
  vi.stubGlobal('navigator', {
    locks: {
      request: (name: string, _options: unknown, callback: () => Promise<void>) => {
        if (held.has(name)) return Promise.reject(new Error('The lease is still held.'));
        held.add(name);
        return callback().finally(() => held.delete(name));
      },
    },
  });
});

afterEach(() => {
  closeOpenedStores();
  vi.unstubAllGlobals();
});

it('refuses a stored source artifact collision before writing the session log or a picture', async () => {
  const store = await openTestStore();
  const state = createProjectState(createEmptyManifest('Project', new Date('2026-12-25T00:00:00.000Z')));
  const projectId = state.manifest.project.id;
  await writeProjectState(store, state);
  const { handle: root } = memoryFolder();
  const fs = folderArtifactFs(root);
  await fs.writeBytesAtomic(SOURCE, new Uint8Array([9]));
  await writeSourceFile(store, projectId, SOURCE, new Uint8Array([1, 2, 3]));
  await appendSession(store, {
    projectId,
    record: { startedAt: '2026-12-25T09:00:00.000Z', endedAt: '2026-12-25T09:05:00.000Z', wordsWritten: 12, docIds: [] },
  });
  const session = new ProjectSession({ store, projectId, state, shadow: null });
  try {
    await session.assets.writeBytes(PICTURE, new Uint8Array([137, 80, 78, 71]));
    await expect(saveFolder(session, root)).rejects.toThrow('already in the folder with other contents');
    expect(await fs.exists(SESSIONS_FILE)).toBe(false);
    expect(await fs.exists(PICTURE)).toBe(false);
    expect(Array.from(await fs.readBytes(SOURCE))).toEqual([9]);
  } finally {
    await session.close();
  }
});

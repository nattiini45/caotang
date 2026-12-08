/** The home conversation's app-database upgrade and reserved rows. */

import { describe, expect, it } from 'vitest';
import { HOME_AGENT_SESSION_PROJECT_ID, MemoryIndexedDb, readAgentSessions, saveAgentSession } from '@caotang/store';

import { openAppDb } from '../src/app/app-db.js';

describe('the app database home-agent stores', () => {
  it('upgrades an existing database and keeps home conversation rows without a project row', async () => {
    const factory = new MemoryIndexedDb();
    await new Promise<void>((resolve, reject) => {
      const request = factory.open('caotang-app', 5);
      request.onupgradeneeded = () => {
        for (const name of ['kv', 'editor-history', 'editor-history-meta']) request.result.createObjectStore(name, { keyPath: 'key' });
        for (const name of ['skill-reviews', 'task-runs', 'task-consents']) request.result.createObjectStore(name, { keyPath: 'key' }).createIndex('byProject', 'projectId');
      };
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
      request.onerror = () => reject(request.error);
    });

    const db = await openAppDb(factory);
    try {
      expect(db.runtime?.db.version).toBe(9);
      for (const name of ['projects', 'documents', 'sessions', 'snapshots', 'runs', 'runEvents', 'agentSessions', 'goalRuns', 'scoped-rules']) {
        expect(db.runtime?.db.objectStoreNames.contains(name)).toBe(true);
      }
      const row = {
        projectId: HOME_AGENT_SESSION_PROJECT_ID,
        sessionId: 'home',
        formatVersion: 1,
        title: 'Home',
        createdAt: 1,
        updatedAt: 2,
        active: false,
        turns: [],
      };
      await saveAgentSession(db.runtime!, row);
      expect(await readAgentSessions(db.runtime!, HOME_AGENT_SESSION_PROJECT_ID)).toEqual([row]);
    } finally {
      db.close();
    }
  });
});

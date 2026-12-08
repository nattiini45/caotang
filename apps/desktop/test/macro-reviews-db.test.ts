/** The app database's macro-review store: the upgrade adds it, and a review is kept by project and macro. */

import { describe, expect, it } from 'vitest';
import { MemoryIndexedDb } from '@caotang/store';

import { openAppDb } from '../src/app/app-db.js';
import { MacroReviews } from '../src/app/macro-reviews.js';

describe('the app database macro-review store', () => {
  it('upgrades an existing database and keeps a review by project and macro slug', async () => {
    const factory = new MemoryIndexedDb();
    await new Promise<void>((resolve, reject) => {
      const request = factory.open('caotang-app', 6);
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
      expect(db.runtime?.db.version).toBe(8);
      expect(db.macroReviews).toBeDefined();
      const reviews = await MacroReviews.open('project-one', db);
      expect(reviews.pinOf('fill-synopses')).toBeUndefined();
      await reviews.approve('fill-synopses', 'a'.repeat(64), new Date('2026-12-08T00:00:00Z'));
      expect(reviews.pinOf('fill-synopses')).toBe('a'.repeat(64));

      const again = await MacroReviews.open('project-one', db);
      expect(again.pinOf('fill-synopses')).toBe('a'.repeat(64));
      const other = await MacroReviews.open('project-two', db);
      expect(other.pinOf('fill-synopses')).toBeUndefined();

      await again.forget('fill-synopses');
      expect((await MacroReviews.open('project-one', db)).pinOf('fill-synopses')).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it('keeps reviews for the session only when there is no database, and never fails closed', async () => {
    const reviews = MacroReviews.none('project-one');
    expect(reviews.pinOf('fill-synopses')).toBeUndefined();
    await reviews.approve('fill-synopses', 'b'.repeat(64));
    expect(reviews.pinOf('fill-synopses')).toBe('b'.repeat(64));
    expect(reviews.failure).toBeNull();
  });
});

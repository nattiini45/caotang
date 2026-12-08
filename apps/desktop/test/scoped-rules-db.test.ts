/** The app database's scoped-rules store (#520): the upgrade adds it, a project's rules are kept whole under its id, and nothing but a scoped allow survives the read. */

import { describe, expect, it } from 'vitest';
import { MemoryIndexedDb, type PermissionRule } from '@caotang/store';

import { openAppDb } from '../src/app/app-db.js';
import { ScopedRules, dropScopedRulesOf, hasScopedRules } from '../src/app/scoped-rules.js';

const RULE: PermissionRule = { effect: 'allow', tool: 'notes.replace', scope: { subtree: 'n_FOLDER0001' }, note: 'Chapter 1 notes' };

describe('the app database scoped-rules store', () => {
  it('keeps a project’s scoped allows whole, keyed by the project, and answers the re-keying check', async () => {
    const factory = new MemoryIndexedDb();
    const db = await openAppDb(factory);
    try {
      expect(db.runtime?.db.version).toBe(8);
      expect(db.scopedRules).toBeDefined();
      expect(await hasScopedRules('project-one', db)).toBe(false);

      const scoped = await ScopedRules.open('project-one', db);
      expect(scoped.list()).toEqual([]);
      await scoped.replace([RULE]);
      expect(scoped.failure).toBeNull();

      const again = await ScopedRules.open('project-one', db);
      expect(again.list()).toEqual([RULE]);
      expect(await hasScopedRules('project-one', db)).toBe(true);
      // Another project has none of it: a copy keyed fresh inherits nothing.
      expect((await ScopedRules.open('project-two', db)).list()).toEqual([]);
      expect(await hasScopedRules('project-two', db)).toBe(false);

      // Emptying the list removes the record, so the re-keying check answers false again.
      await again.replace([]);
      expect(await hasScopedRules('project-one', db)).toBe(false);
    } finally {
      db.close();
    }
  });

  it('drops anything but a scoped allow at the boundary: a deny, an unscoped allow and a path scope never reach the list', async () => {
    const scoped = ScopedRules.none('project-one');
    await scoped.replace([
      RULE,
      { effect: 'deny', tool: '*', scope: { subtree: 'n_FOLDER0001' } },
      { effect: 'allow', tool: '*' },
      { effect: 'allow', tool: '*', scope: { path: 'Manuscript/**' } },
    ]);
    expect(scoped.list()).toEqual([RULE]);
  });

  it('drops a stored record’s non-scoped-allow entries on read, so a hand-edited or older record cannot approve outside a folder', async () => {
    const factory = new MemoryIndexedDb();
    const db = await openAppDb(factory);
    try {
      await db.scopedRules!.put({
        key: 'project-one',
        projectId: 'project-one',
        rules: [RULE, { effect: 'allow', tool: '*' }, { effect: 'deny', tool: '*', scope: { subtree: 'n_FOLDER0001' } }],
      });
      expect((await ScopedRules.open('project-one', db)).list()).toEqual([RULE]);
    } finally {
      db.close();
    }
  });

  it('keeps rules for the session only when there is no database, and removal drops the record', async () => {
    const sessionOnly = ScopedRules.none('project-one');
    await sessionOnly.replace([RULE]);
    expect(sessionOnly.list()).toEqual([RULE]);

    const factory = new MemoryIndexedDb();
    const db = await openAppDb(factory);
    try {
      await (await ScopedRules.open('project-one', db)).replace([RULE]);
      expect(await hasScopedRules('project-one', db)).toBe(true);
      await dropScopedRulesOf('project-one', db);
      expect(await hasScopedRules('project-one', db)).toBe(false);
    } finally {
      db.close();
    }
  });
});

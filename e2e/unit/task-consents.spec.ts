import { olderAppDb, PLAIN_APP_STORES } from './agent-rig.js';
import { expect, test } from './fixtures.js';
import { seededId } from '../../packages/ids/src/index.js';
import { MemoryIndexedDb } from '../../packages/store/src/index.js';
import { openAppDb } from '../../apps/desktop/src/app/app-db.js';
import { TaskConsents } from '../../apps/desktop/src/app/task-consents.js';

test('adding local task allowances preserves version-4 settings and task histories', async () => {
  const factory = new MemoryIndexedDb();
  const projectId = seededId('p', 1);
  const taskId = seededId('t', 1);
  const history = { key: `${projectId}:${taskId}`, projectId, taskId, history: [{ taskId, at: '2026-11-16T08:00:00.000Z', status: 'done', trigger: 'due', summary: 'A scan finished.' }] };
  await olderAppDb(factory, 4, { plain: PLAIN_APP_STORES, byProject: ['skill-reviews', 'task-runs'] }, { kv: [{ key: 'settings', value: { theme: 'dark' } }], 'task-runs': [history] });
  const upgraded = await openAppDb(factory);
  expect(await upgraded.get('settings')).toEqual({ theme: 'dark' });
  expect(await upgraded.taskRuns?.list(projectId)).toEqual([history]);
  expect(await upgraded.taskConsents?.list(projectId)).toEqual([]);
  const consents = await TaskConsents.open(projectId, upgraded);
  expect(await consents.grant(taskId, 'a'.repeat(64), '2026-11-16T09:00:00.000Z')).toBeNull();
  upgraded.close();
  const reopened = await openAppDb(factory);
  expect((await TaskConsents.open(projectId, reopened)).get(taskId)).toEqual({ hash: 'a'.repeat(64) });
  expect(await reopened.get('settings')).toEqual({ theme: 'dark' });
  expect(await reopened.taskRuns?.list(projectId)).toEqual([history]);
  reopened.close();
});

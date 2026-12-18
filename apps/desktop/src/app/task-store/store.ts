/**
 * The task store over the app database: the tasks of a project, their saves, removals and pruning, and the sweep when a project
 * is removed. Part of the task store (task-store.ts); the record and its validation live in model.ts and the staged items and
 * review in items.ts.
 */
import { activeAppDb, type AppDb } from '../app-db.js';
import { FINISHED_STATUSES, TASK_KEEP_FINISHED, TASK_KEEP_MS, asTaskRecord, taskKey, taskPrefix, type TaskRecord } from './model.js';

/** The tasks of the app database. A store with no database keeps none, and the queue is then unavailable. */
export class TaskStore {
  constructor(private readonly db: AppDb | null = activeAppDb()) {}

  get available(): boolean {
    return this.db !== null;
  }

  /** The project's tasks, oldest first. A record that is not shaped like a task is skipped. */
  async list(projectId: string): Promise<TaskRecord[]> {
    if (this.db === null) return [];
    const rows = await this.db.list<unknown>(taskPrefix(projectId));
    return rows.flatMap((row) => asTaskRecord(row.value, projectId) ?? []).sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
  }

  async save(task: TaskRecord): Promise<void> {
    await this.db?.put(taskKey(task.projectId, task.id), task);
  }

  async remove(projectId: string, id: string): Promise<void> {
    await this.db?.delete(taskKey(projectId, id));
  }

  /**
   * Removes the tasks no one will open: any not touched for 14 days, and the finished ones past the newest 50. A task that is
   * running or waiting is never pruned by count. Returns the ids removed.
   */
  async prune(projectId: string, now: number): Promise<string[]> {
    const tasks = await this.list(projectId);
    const stale = tasks.filter((task) => now - task.updatedAt > TASK_KEEP_MS);
    const left = tasks.filter((task) => !stale.includes(task));
    const finished = left.filter((task) => FINISHED_STATUSES.has(task.status)).sort((a, b) => b.updatedAt - a.updatedAt);
    const over = finished.slice(TASK_KEEP_FINISHED);
    const doomed = [...stale, ...over];
    for (const task of doomed) await this.remove(projectId, task.id);
    return doomed.map((task) => task.id);
  }
}

/** Removes every task kept for a project, when the project is removed. A database that cannot be reached leaves them: they name no project that exists. */
export async function dropTasksOf(projectId: string, db: AppDb | null = activeAppDb()): Promise<void> {
  if (db === null) return;
  try {
    for (const row of await db.list(taskPrefix(projectId))) await db.delete(row.key);
  } catch {
    // A task of a project that is gone is never read, so a failed sweep costs a few bytes and nothing else.
  }
}

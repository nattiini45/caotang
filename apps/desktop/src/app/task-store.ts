/**
 * Background tasks as the app database keeps them (agent-harness §2, "Background runs"; project-format §1).
 *
 * A task is a plan the writer sent to the background, the drafts staged for it so far, and what it cost. It is one record under
 * `task:<projectId>:<id>` in the `kv` store of `caotang-app`, so it needs no new store and no version bump. It holds text drawn from
 * the manuscript and never a credential. It is not part of the project: a folder, a bundle and an export carry none of it, and
 * removing the project removes its tasks.
 *
 * What is read back is untrusted: a record that is not shaped like a task is skipped, and the harness checks every stored draft again
 * before it reaches a card (`submitStaged`).
 *
 * The parts live in `task-store/`: `model` (the record, its status table and its validation), `items` (the staged items and
 * review) and `store` (the database store and the project-removal sweep). This module re-exports them as one task store.
 */

export { FINISHED_STATUSES, TASK_KEEP_FINISHED, TASK_KEEP_MS, asTaskRecord, newTaskId, taskKey, taskPrefix, taskStatusTable } from './task-store/model.js';
export type { TaskItem, TaskKind, TaskQueueStatus, TaskRecord, TaskReviewPhase, TaskReviewReport, TaskStatus, TaskStatusEvent, TaskUsageSource } from './task-store/model.js';
export { callsOfItem, itemsOf, reviewOf, stepOfItem } from './task-store/items.js';
export type { TaskReview } from './task-store/items.js';
export { TaskStore, dropTasksOf } from './task-store/store.js';

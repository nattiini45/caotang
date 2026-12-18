/**
 * The task list of a turn (agent-harness §8): what the writer asks while waiting, answered from the events the loop already
 * emits. `reduceTaskList` folds one turn's events into a short checklist, with one item in progress at a time, and
 * `headerLineOf` words the item the agent header shows.
 *
 * The list is derived, not declared: it comes from the plan cards and the status cards, so it costs no model tokens, is a
 * pure function of the event stream (an eval can assert it), and cannot claim work that did not run. It is never sent to the
 * model. Nothing here touches the DOM.
 */

export { emptyTaskList, firstSentence, planCallRoot } from './progress/model.js';
export type { TaskItem, TaskList, TaskState } from './progress/model.js';
export { TASK_PHRASES, phraseFor } from './progress/phrases.js';
export type { NameOf, TaskPhrase, TaskPhraseFn } from './progress/phrases.js';
export { reduceTaskList } from './progress/fold.js';
export { budgetLevelOf, headerLineOf, headerRefOf } from './progress/header.js';

/**
 * A recurring task as the panel's editor holds it (agent-harness.md §12): the draft every control fills in, the task a draft
 * describes, and the notes a task saved as `run` is given.
 */

import { t } from '@lingui/core/macro';
import type { PlanStep } from '@caotang/harness';
import { planText, type AgentTask, type TaskBody, type TaskPermission, type TaskSchedule, type Weekday, type WhenDue } from '@caotang/tasks';

/** The sentence an instruction saved as `run` gets in the panel: planning it unattended is not built yet. */
export function selfStartNote(): string {
  return t`An instruction needs a plan before it can start by itself. Give this task a plan, or run it when it is offered.`;
}

/** A valid first plan for the editor: a scan step, so a writer who chooses Run a plan starts from steps that parse and can edit them. */
export function planStarter(): string {
  return planText([{ tool: 'coherence.scan', params: { scope: { mode: 'changed' } }, expect: t`A scan is recorded` }]);
}

/** What a plan saved as `run` is told about its allowance: none yet, or voided by an edit. */
export function planSelfStartNote(consent: 'none' | 'stale' = 'none'): string {
  return consent === 'none'
    ? t`This plan is offered when it is due. Allow it to start by itself to stage its drafts in the Inbox for your review.`
    : t`This task changed since you allowed it to start by itself, so it is offered until you allow it again.`;
}

/** What the writer fills in to make or change a task. Every field is the text of a control. */
export interface TaskDraft {
  readonly name: string;
  readonly body: TaskBody['kind'];
  /** The instruction of an `intent` task. */
  readonly text: string;
  /** The steps of a `plan` task, as the JSON the writer edits (`planText`). */
  readonly steps: string;
  /** What a `scan` task looks at. */
  readonly scope: 'full' | 'changed';
  readonly schedule: TaskSchedule['kind'];
  readonly at: string;
  readonly day: Weekday;
  readonly whenDue: WhenDue;
  readonly permission: TaskPermission;
  /** The cap on model calls, as typed; empty means none. */
  readonly maxModelCalls: string;
}

export const EMPTY_DRAFT: TaskDraft = {
  name: '',
  body: 'intent',
  text: '',
  steps: '',
  scope: 'changed',
  schedule: 'daily',
  at: '09:00',
  day: 'mon',
  whenDue: 'offer',
  permission: 'ask',
  maxModelCalls: '',
};

export function draftOf(task: AgentTask): TaskDraft {
  return {
    name: task.name,
    body: task.body.kind,
    text: task.body.kind === 'intent' ? task.body.text : '',
    steps: task.body.kind === 'plan' ? planText(task.body.steps) : '',
    scope: task.body.kind === 'scan' ? task.body.scope : 'changed',
    schedule: task.schedule.kind,
    at: task.schedule.kind === 'daily' || task.schedule.kind === 'weekly' ? task.schedule.at : '09:00',
    day: task.schedule.kind === 'weekly' ? task.schedule.day : 'mon',
    whenDue: task.whenDue,
    permission: task.permission,
    maxModelCalls: task.maxModelCalls === undefined ? '' : String(task.maxModelCalls),
  };
}

/** The task a draft describes. `steps` are the plan's, already read from `draft.steps` by `readPlanText`; `existing` supplies the enabled switch and a scan's checks. */
export function taskOf(draft: TaskDraft, id: string, existing?: AgentTask, steps: readonly PlanStep[] = []): AgentTask {
  const body: TaskBody =
    draft.body === 'intent'
      ? { kind: 'intent', text: draft.text.trim() }
      : draft.body === 'scan'
        ? { kind: 'scan', scope: draft.scope, ...(existing?.body.kind === 'scan' && existing.body.checks !== undefined ? { checks: existing.body.checks } : {}) }
        : { kind: 'plan', steps };
  const schedule: TaskSchedule =
    draft.schedule === 'daily'
      ? { kind: 'daily', at: draft.at }
      : draft.schedule === 'weekly'
        ? { kind: 'weekly', day: draft.day, at: draft.at }
        : { kind: draft.schedule };
  // A scan calls no model, so a cap typed before the writer chose a scan is not kept.
  const cap = draft.body === 'scan' || draft.maxModelCalls.trim() === '' ? undefined : Number(draft.maxModelCalls);
  return {
    id,
    name: draft.name.trim(),
    enabled: existing?.enabled ?? true,
    schedule,
    whenDue: draft.whenDue,
    body,
    permission: draft.permission,
    ...(cap === undefined ? {} : { maxModelCalls: cap }),
  };
}

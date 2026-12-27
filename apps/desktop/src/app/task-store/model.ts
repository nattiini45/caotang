/**
 * The background task record, its status table and its validation (agent-harness §2, "Background runs"; project-format §1):
 * the statuses and the machine that moves between them, the items a plan is staged in, the review fields, and the check that
 * turns a stored value back into a task or refuses it. Part of the task store (task-store.ts); the staged items and review
 * live in items.ts and the database store in store.ts.
 */
import { contextOverridesOk, type ContextOverrides, type PlanStep, type StepRevisions } from '@caotang/harness';
import { LLM_CATEGORIES, type ReviewCheckpoint } from '@caotang/coherence';
import { isIdWithPrefix, isRecord as isObject, newId } from '@caotang/ids';
import type { MachineTable } from '@caotang/machine';
import type { QueuedReviewApproval } from '../queued-review.js';

/**
 * `queued` waits for the runner, `running` is being staged, `ready` holds drafts to review, `failed` staged nothing, `cancelled` was
 * stopped by the writer, `interrupted` was cut short by a closed tab or project and can be resumed, and `applied` was reviewed and
 * approved.
 */
export type TaskStatus = 'queued' | 'running' | 'ready' | 'failed' | 'cancelled' | 'interrupted' | 'applied' | 'completed';

export type TaskQueueStatus = TaskStatus | 'starting' | 'cancelling';
export type TaskStatusEvent = 'pump' | 'agent-ready' | 'cancel' | 'cancel-recovered' | 'close' | 'reload' | 'resume' | 'ready' | 'fail' | 'settle' | 'apply' | 'complete';

export const taskStatusTable: MachineTable<{ kind: TaskQueueStatus }, { type: TaskStatusEvent }> = {
  id: 'task.status',
  initial: 'queued',
  final: ['failed', 'cancelled', 'applied', 'completed'],
  on: {
    queued: { pump: ['starting'], cancel: ['cancelled'], close: ['interrupted'], reload: ['interrupted'], fail: ['failed'] },
    starting: { 'agent-ready': ['running'], cancel: ['cancelling'], close: ['interrupted'], ready: ['ready'], fail: ['failed'], complete: ['completed'] },
    running: { cancel: ['cancelling'], close: ['interrupted'], reload: ['interrupted'], ready: ['ready'], fail: ['failed'], complete: ['completed'] },
    cancelling: { settle: ['cancelled'], complete: ['completed'], ready: ['ready'] },
    interrupted: { cancel: ['cancelling'], 'cancel-recovered': ['cancelled'], settle: ['interrupted'], resume: ['queued'] },
    ready: { apply: ['applied'] },
    failed: {},
    cancelled: {},
    applied: {},
    completed: {},
  },
};

/** The statuses of a task that is over. A finished task is kept for a while, then pruned. */
export const FINISHED_STATUSES: ReadonlySet<TaskStatus> = new Set<TaskStatus>(['failed', 'cancelled', 'applied', 'completed']);

const STATUSES: ReadonlySet<string> = new Set<TaskStatus>(['queued', 'running', 'ready', 'failed', 'cancelled', 'interrupted', 'applied', 'completed']);

export type TaskKind = 'draft' | 'review' | 'mixed' | 'unattended' | 'intent';

export type TaskReviewPhase = 'extracting' | 'verifying' | 'publishing';

export type TaskUsageSource = 'reported' | 'estimated' | 'unknown';

export interface TaskReviewReport {
  readonly runId: string;
  readonly outcome: 'complete' | 'partial';
  readonly findingsCount: number;
  readonly scopeTitles: readonly string[];
  readonly routeLabel: string;
  readonly usage: {
    readonly modelCalls: number;
    readonly promptTokens: number;
    readonly completionTokens: number;
    readonly source: TaskUsageSource;
  };
}

/** One unit of staging: a model-backed step, or one document of a synopsis step. `pending` is the only state a resume runs. */
export interface TaskItem {
  /** `${step}` for a step, `${step}:${ref}` for one document of a synopsis step. */
  readonly key: string;
  readonly step: number;
  /** The document a synopsis item drafts, as the plan named it. */
  readonly ref?: string;
  readonly state: 'pending' | 'staged' | 'failed';
  readonly proposal?: unknown;
  readonly revisions?: StepRevisions;
  /** Why a failed item failed, in words. */
  readonly error?: string;
}

export interface TaskRecord {
  readonly id: string;
  readonly projectId: string;
  readonly intent: string;
  readonly steps: readonly PlanStep[];
  readonly contextOverrides?: ContextOverrides;
  readonly status: TaskStatus;
  readonly items: readonly TaskItem[];
  /** The most model calls the task may make: the plan's estimate. */
  readonly cap: number;
  /** The model calls made so far, over every run of the task. */
  readonly used: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  /** How many times the runner has started the task: a resume is another run, and names its session apart so the ledger's turns stay distinct. */
  readonly runs: number;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly kind?: TaskKind;
  readonly review?: QueuedReviewApproval;
  readonly reviewCheckpoint?: ReviewCheckpoint;
  readonly reviewPhase?: TaskReviewPhase;
  readonly reviewProgress?: { readonly done: number; readonly total: number };
  readonly report?: TaskReviewReport;
  readonly reviewRunId?: string;
  readonly acknowledged?: boolean;
  /** The recurring task this queued run came from, when a consented due task staged it (agent-harness §12). Its cap is the task's call cap. */
  readonly recurringTaskId?: string;
  readonly recurringHash?: string;
  readonly recurringPermission?: 'read-only' | 'ask';
  readonly reservedCalls?: number;
  /**
   * Proof that the task does not depend on skills its turn had loaded: every task queued since this field exists carries it, because
   * admission refuses a plan with a skill step. A record without it cannot show that, so its drafts are never staged on resume.
   */
  readonly skills?: 'independent';
}

/** Finished tasks kept for a project, newest first; the rest are pruned when the project opens. */
export const TASK_KEEP_FINISHED = 50;
/** A task not touched for this long is pruned whatever its state. */
export const TASK_KEEP_MS = 14 * 24 * 60 * 60 * 1000;

export const taskPrefix = (projectId: string): string => `task:${projectId}:`;
export const taskKey = (projectId: string, id: string): string => `${taskPrefix(projectId)}${id}`;

/** A fresh id: `task_` and ten Crockford base32 characters. */
export const newTaskId = (): string => newId('task');

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;
const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === 'string');
const isCategory = (value: unknown): boolean => typeof value === 'string' && (LLM_CATEGORIES as readonly string[]).includes(value);
const categoriesOk = (value: unknown): boolean => isStrings(value) && value.length > 0 && value.every(isCategory);
const sameStrings = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((item, index) => item === b[index]);
/** A check that `value` is one of `options`. */
const oneOf = (...options: readonly unknown[]) => (value: unknown): boolean => options.includes(value);
const isVerdict = oneOf('contradictory', 'consistent', 'unclear');
const isOutcome = oneOf('complete', 'partial');
const isUsageSource = oneOf('reported', 'estimated', 'unknown');
const isItemState = oneOf('pending', 'staged', 'failed');

function plannedDocumentOk(value: unknown): boolean {
  return isObject(value) && typeof value['docId'] === 'string' && typeof value['title'] === 'string' && isCount(value['estimatedTokens']) && typeof value['truncated'] === 'boolean' && isStrings(value['codexDropped']) && isStrings(value['storyDropped']);
}

function spanOk(value: unknown): boolean {
  return isObject(value) && typeof value['docId'] === 'string' && isCount(value['from']) && isCount(value['to']) && value['from'] <= value['to'] && typeof value['quote'] === 'string' && isCategory(value['category']) && typeof value['note'] === 'string';
}

function evidenceOk(value: unknown): boolean {
  return isObject(value) && typeof value['docId'] === 'string' && typeof value['quote'] === 'string' && isCount(value['from']) && isCount(value['to']) && value['from'] <= value['to'] && (value['paraHash'] === undefined || typeof value['paraHash'] === 'string');
}

function verdictOk(value: unknown): boolean {
  if (!isObject(value) || typeof value['pairId'] !== 'string' || !isVerdict(value['verdict']) || typeof value['reasoning'] !== 'string' || typeof value['entity'] !== 'string' || typeof value['attribute'] !== 'string') return false;
  return value['evidence'] === undefined || (Array.isArray(value['evidence']) && value['evidence'].every(evidenceOk));
}

function reviewApprovalOk(value: unknown): boolean {
  if (!isObject(value)) return false;
  const plan = value['plan'];
  if (!isObject(plan) || !isStrings(plan['scopeDocIds']) || !Array.isArray(plan['documents']) || !isStrings(plan['categories']) || !isCount(plan['maxFindings']) || (plan['promptPreview'] !== undefined && typeof plan['promptPreview'] !== 'string') || typeof plan['overGuard'] !== 'boolean' || !isObject(plan['estimate'])) return false;
  if (plan['threadBindings'] !== undefined && (!isObject(plan['threadBindings']) || !Object.values(plan['threadBindings']).every((entry) => typeof entry === 'string'))) return false;
  if (!categoriesOk(plan['categories']) || plan['maxFindings'] < 1 || !plan['documents'].every(plannedDocumentOk)) return false;
  const estimate = plan['estimate'];
  if (!['extractCalls', 'extractTokens', 'verifyCallsAtMost', 'verifyTokensAtMost', 'totalTokensAtMost'].every((key) => isCount(estimate[key]))) return false;
  const route = value['route'];
  if (!isObject(route) || typeof route['profileId'] !== 'string' || typeof route['model'] !== 'string' || typeof route['label'] !== 'string') return false;
  if (route['thinking'] !== undefined && typeof route['thinking'] !== 'string') return false;
  const bound = value['callBound'];
  if (!isObject(bound) || !isCount(bound['extractCalls']) || !isCount(bound['verifyCallsAtMost'])) return false;
  if (bound['extractCalls'] !== estimate['extractCalls'] || bound['verifyCallsAtMost'] !== estimate['verifyCallsAtMost']) return false;
  if (!isStrings(value['scopeDocIds']) || !isStrings(value['categories']) || !isCount(value['maxFindings']) || typeof value['fingerprint'] !== 'string' || value['fingerprint'] === '') return false;
  if (!categoriesOk(value['categories']) || value['maxFindings'] < 1) return false;
  if (!sameStrings(value['scopeDocIds'], plan['scopeDocIds']) || !sameStrings(value['categories'], plan['categories']) || value['maxFindings'] !== plan['maxFindings']) return false;
  if (value['contextOverrides'] !== undefined && !contextOverridesOk(value['contextOverrides'])) return false;
  return true;
}

function reviewCheckpointOk(value: unknown): boolean {
  if (!isObject(value)) return false;
  if (!isStrings(value['extractedDocIds']) || !isCount(value['verifiedBatches']) || !isCount(value['promptTokens']) || !isCount(value['completionTokens']) || !isStrings(value['notes']) || !isStrings(value['evaluated'])) return false;
  if (!isOutcome(value['status'])) return false;
  if (value['verifiedPairs'] !== undefined && !isStrings(value['verifiedPairs'])) return false;
  if (!Array.isArray(value['spans']) || !value['spans'].every(spanOk)) return false;
  if (!Array.isArray(value['verdicts']) || !value['verdicts'].every(verdictOk)) return false;
  const usage = value['usageByPair'];
  if (!isObject(usage) || !Object.values(usage).every((entry) => isObject(entry) && isCount(entry['promptTokens']) && isCount(entry['completionTokens']))) return false;
  const extractionUsage = value['extractionUsage'];
  if (extractionUsage !== undefined && (!isObject(extractionUsage) || !Object.values(extractionUsage).every((entry) => isObject(entry) && isCount(entry['promptTokens']) && isCount(entry['completionTokens'])))) return false;
  const threadBindings = value['threadBindings'];
  if (threadBindings !== undefined && (!isObject(threadBindings) || !Object.values(threadBindings).every((entry) => typeof entry === 'string'))) return false;
  // The call count and its source are stored together or not at all.
  if (value['modelCalls'] === undefined) return value['usageSource'] === undefined;
  return isCount(value['modelCalls']) && isUsageSource(value['usageSource']);
}

function reviewReportOk(value: unknown): boolean {
  if (!isObject(value)) return false;
  if (typeof value['runId'] !== 'string' || !isOutcome(value['outcome']) || !isCount(value['findingsCount']) || !isStrings(value['scopeTitles']) || typeof value['routeLabel'] !== 'string') return false;
  const usage = value['usage'];
  if (!isObject(usage) || !isCount(usage['modelCalls']) || !isCount(usage['promptTokens']) || !isCount(usage['completionTokens'])) return false;
  return isUsageSource(usage['source']);
}

/** The review fields a task may carry only as a review or mixed task. */
const REVIEW_FIELDS: Readonly<Record<string, (value: unknown) => boolean>> = {
  review: reviewApprovalOk,
  reviewCheckpoint: reviewCheckpointOk,
  report: reviewReportOk,
  reviewPhase: oneOf('extracting', 'verifying', 'publishing'),
  reviewProgress: (value) => isObject(value) && isCount(value['done']) && isCount(value['total']),
  reviewRunId: (value) => typeof value === 'string',
};

/** Each optional field a task record may carry, and the check its value must pass when present. */
const OPTIONAL_FIELDS: Readonly<Record<string, (value: unknown) => boolean>> = {
  kind: oneOf('draft', 'review', 'mixed', 'unattended', 'intent'),
  ...REVIEW_FIELDS,
  acknowledged: (value) => typeof value === 'boolean',
  skills: oneOf('independent'),
};

function reviewMetadataOk(value: Record<string, unknown>): boolean {
  const kind = value['kind'];
  if (!Object.entries(OPTIONAL_FIELDS).every(([field, ok]) => value[field] === undefined || ok(value[field]))) return false;
  // An instruction record is a recurring task's run: without its recurring identity it could spend a writer's key with no consent.
  if (kind === 'intent' && (value['recurringTaskId'] === undefined || value['recurringHash'] === undefined || value['recurringPermission'] === undefined)) return false;
  if (value['recurringTaskId'] !== undefined) {
    if (typeof value['recurringTaskId'] !== 'string' || !isIdWithPrefix('t', value['recurringTaskId'])) return false;
    if (typeof value['recurringHash'] !== 'string' || !/^[a-f0-9]{64}$/.test(value['recurringHash'])) return false;
    if (value['recurringPermission'] !== 'read-only' && value['recurringPermission'] !== 'ask') return false;
    if (value['reservedCalls'] !== undefined && (!isCount(value['reservedCalls']) || (value['reservedCalls'] as number) + (value['used'] as number) > (value['cap'] as number))) return false;
  } else if (value['recurringHash'] !== undefined || value['recurringPermission'] !== undefined || value['reservedCalls'] !== undefined) return false;
  const reviewing = kind === 'review' || kind === 'mixed';
  if (reviewing && !reviewApprovalOk(value['review'])) return false;
  return reviewing || Object.keys(REVIEW_FIELDS).every((field) => value[field] === undefined);
}

/** A stored value as a task record, or `undefined` when it is not shaped like one. */
export function asTaskRecord(value: unknown, projectId: string): TaskRecord | undefined {
  if (!isObject(value)) return undefined;
  const { id, status, steps, items } = value;
  if (typeof id !== 'string' || value['projectId'] !== projectId || typeof status !== 'string' || !STATUSES.has(status)) return undefined;
  if (typeof value['intent'] !== 'string' || !Array.isArray(steps) || !Array.isArray(items)) return undefined;
  if (value['contextOverrides'] !== undefined && !contextOverridesOk(value['contextOverrides'])) return undefined;
  for (const field of ['cap', 'used', 'promptTokens', 'completionTokens', 'runs', 'createdAt', 'updatedAt']) {
    if (!isCount(value[field])) return undefined;
  }
  if (!['createdAt', 'updatedAt'].every((field) => Number.isFinite(new Date(value[field] as number).getTime()))) return undefined;
  const stepsOk = steps.every((step) => isObject(step) && typeof step['tool'] === 'string' && isObject(step['params']) && typeof step['expect'] === 'string' && (step['contextOverrides'] === undefined || contextOverridesOk(step['contextOverrides'])));
  const itemsOk = items.every((item) => isObject(item) && typeof item['key'] === 'string' && isCount(item['step']) && isItemState(item['state']));
  return stepsOk && itemsOk && reviewMetadataOk(value) ? (value as unknown as TaskRecord) : undefined;
}

/**
 * Validating a stored run log — agent-harness §5.1: every row read from storage is untrusted, so `parseRunEvents`
 * checks each row against the `SHAPES` table (one validator per event kind, keyed by its `t`), refuses a kind or shape
 * this build does not know, and refuses a log whose sequence numbers are out of order.
 *
 * The validators for the nested pieces (`spend`, `attachments`, `compactions`, hook rewrites, skills) live beside the
 * table they feed. `run-log/resume.ts` reads through `parseRunEvents`; `run-log.ts` re-exports it.
 */

import type { ChatMessage } from '@caotang/gateway';
import { parseRules } from '@caotang/store';

import { isCommandName } from '../../commands/slash.js';
import type { PlanStep } from '../../plan.js';
import { contextOverridesOk } from '../context.js';
import { isRecord } from '../../util.js';
import type { BudgetSpend } from '../budget.js';
import type { LoadedSkill } from '../../tools/skills.js';
import { MODEL_HOOK_INPUT_MAX, modelHookTransformField } from '../../model-hooks.js';
import { RUN_LOG_VERSION, type OutsidePrompt, type Revisions, type RunAttachment, type RunEvent } from './events.js';

const isString = (value: unknown): value is string => typeof value === 'string';
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;

function revisionsOk(value: unknown): value is Revisions {
  return isRecord(value) && Object.values(value).every((revision) => isCount(revision));
}

function stepsOk(value: unknown): value is readonly PlanStep[] {
  return Array.isArray(value) && value.every((step) => isRecord(step) && isString(step['tool']) && isRecord(step['params']) && isString(step['expect']) && (step['contextOverrides'] === undefined || contextOverridesOk(step['contextOverrides'])));
}

function messagesOk(value: unknown): value is readonly ChatMessage[] {
  return (
    Array.isArray(value) &&
    value.every((message) => isRecord(message) && ['system', 'user', 'assistant', 'tool'].includes(message['role'] as string) && isString(message['content']))
  );
}

function skillsOk(value: unknown): value is readonly LoadedSkill[] {
  return Array.isArray(value) && value.length <= 50 && new Set(value.map((skill: unknown) => isRecord(skill) ? skill['name'] : undefined)).size === value.length && value.every((skill: unknown) =>
    isRecord(skill) && typeof skill['name'] === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/u.test(skill['name']) &&
    typeof skill['pin'] === 'string' && /^[a-f0-9]{64}$/u.test(skill['pin']) && isString(skill['body']) &&
    (skill['allowedTools'] === undefined || (Array.isArray(skill['allowedTools']) && skill['allowedTools'].every(isString))) &&
    (skill['origin'] === undefined || skill['origin'] === 'writer'));
}

/** A spend figure: finite and not below zero. It may be fractional: milliseconds and dollars are, and token counts are the provider's, so they are not held to whole numbers. */
const isAmount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

function spendOk(value: unknown): value is BudgetSpend {
  if (!isRecord(value)) return false;
  // The meter counts calls and steps one at a time, so those two are whole numbers.
  return isCount(value['modelCalls']) && (value['chapterCalls'] === undefined || (isCount(value['chapterCalls']) && value['chapterCalls'] <= value['modelCalls']))
    && (value['reservedChapterCalls'] === undefined || (isCount(value['reservedChapterCalls']) && isCount(value['chapterCalls']) && value['reservedChapterCalls'] <= value['chapterCalls']))
    && isCount(value['steps']) && ['promptTokens', 'completionTokens', 'estimatedTokens', 'activeMs'].every((key) => isAmount(value[key])) && (value['costUsd'] === undefined || isAmount(value['costUsd']));
}

function outsidePromptOk(value: unknown): value is OutsidePrompt {
  return isRecord(value) && isString(value['serverName']) && isString(value['name']) && isString(value['text']);
}

function passageAddressOk(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if ('page' in value) return Number.isSafeInteger(value['page']) && (value['page'] as number) >= 1 && Object.keys(value).length === 1;
  return Object.keys(value).length === 1 && isString(value['block']) && value['block'] !== '';
}

function attachmentOk(value: unknown): value is RunAttachment {
  if (!isRecord(value)) return false;
  if (value['kind'] === 'source-passage') {
    return isString(value['sourceId']) && value['sourceId'] !== '' && passageAddressOk(value['address']) && isString(value['quote']);
  }
  if (value['kind'] === 'manuscript-passage') {
    return isString(value['docId']) && value['docId'] !== '' && isString(value['quote']);
  }
  if (value['kind'] === 'record-excerpt') {
    return isString(value['recordId']) && value['recordId'] !== '' && isString(value['excerpt']);
  }
  if (value['untrusted'] !== true || !isString(value['text']) || !Number.isSafeInteger(value['tokens']) || (value['tokens'] as number) < 0) return false;
  const source = value['source'];
  return isRecord(source) && isString(source['serverKey']) && source['serverKey'] !== '' && isString(source['serverName']) && source['serverName'] !== '' && isString(source['uri']) && source['uri'] !== '' && (value['mimeType'] === undefined || isString(value['mimeType']));
}

const attachmentsOk = (value: unknown): value is readonly RunAttachment[] => Array.isArray(value) && value.length <= 8 && value.every(attachmentOk);

function compactionsOk(value: unknown, turnId: unknown): boolean {
  return Array.isArray(value) && value.every((entry: unknown) => isRecord(entry) && isAmount(entry['at']) && entry['at'] <= 8.64e15 &&
    ['auto', 'manual'].includes(entry['origin'] as string) && ['chat', 'drafting', 'background'].includes(entry['role'] as string) &&
    ['replied', 'failed', 'cancelled'].includes(entry['status'] as string) && isRecord(entry['covers']) &&
    isString(entry['covers']['from']) && entry['covers']['from'].trim() !== '' && isString(entry['covers']['to']) && entry['covers']['to'].trim() !== '' &&
    Number.isSafeInteger(entry['covers']['turns']) && (entry['covers']['turns'] as number) > 0 &&
    Array.isArray(entry['usage']) && entry['usage'].every((row: unknown) => isRecord(row) && row['version'] === 1 && row['turnId'] === turnId && row['role'] === 'background' &&
      isString(row['profileId']) && isString(row['model']) && (row['sessionId'] === undefined || isString(row['sessionId'])) && (row['agentPath'] === undefined || isString(row['agentPath'])) &&
      ['promptTokens', 'completionTokens', 'cachedPromptTokens', 'cacheWritePromptTokens', 'reasoningTokens'].every((key) => isAmount(row[key])) &&
      ['requests', 'estimatedRequests', 'unpricedRequests', 'providerCostRequests'].every((key) => isCount(row[key])) &&
      (row['costUsd'] === undefined || isAmount(row['costUsd']))));
}

function hookRewriteOk(value: unknown): boolean {
  if (value === null) return true;
  if (!isRecord(value) || !Object.keys(value).every((key) => ['tool', 'field', 'before', 'name', 'edited'].includes(key))) return false;
  const { tool, field, before, name, edited } = value;
  return isString(name) && name.length <= 60 && isString(before) && before.length <= MODEL_HOOK_INPUT_MAX &&
    isString(tool) && isString(field) && field === modelHookTransformField(tool) && (edited === undefined || edited === true);
}

const SHAPES: Readonly<Record<RunEvent['t'], (event: Record<string, unknown>) => boolean>> = {
  'turn.start': (e) => e['v'] === RUN_LOG_VERSION && isString(e['turnId']) && isString(e['intent']) && (e['wire'] === 'planner' || e['wire'] === 'plan') && typeof e['native'] === 'boolean' && (e['withheld'] === undefined || (Array.isArray(e['withheld']) && e['withheld'].every(isString))) && (e['command'] === undefined || isCommandName(e['command'])) && (e['hiddenFromPlanner'] === undefined || typeof e['hiddenFromPlanner'] === 'boolean') && (e['outsidePrompt'] === undefined || outsidePromptOk(e['outsidePrompt'])) && (e['attachments'] === undefined || attachmentsOk(e['attachments'])) && (e['contextOverrides'] === undefined || contextOverridesOk(e['contextOverrides'])) && (e['compaction'] === undefined || (isRecord(e['compaction']) && Object.keys(e['compaction']).every((key) => key === 'focus') && (e['compaction']['focus'] === undefined || isString(e['compaction']['focus'])))),
  messages: (e) => isString(e['turnId']) && messagesOk(e['appended']),
  'skills.loading': (e) => isString(e['turnId']),
  'skills.loaded': (e) => isString(e['turnId']) && skillsOk(e['skills']),
  'card.pending': (e) =>
    isString(e['turnId']) &&
    (e['kind'] === 'plan' || e['kind'] === 'confirm') &&
    stepsOk(e['steps']) &&
    Array.isArray(e['proposals']) &&
    e['proposals'].length === e['steps'].length &&
    Array.isArray(e['revisions']) &&
    e['revisions'].length === e['steps'].length &&
    e['revisions'].every((revisions) => revisions === null || revisionsOk(revisions)) &&
    (e['hookRewrites'] === undefined || (Array.isArray(e['hookRewrites']) && e['hookRewrites'].length === e['steps'].length && e['hookRewrites'].every(hookRewriteOk))) &&
    Array.isArray(e['done']) &&
    e['done'].every((index) => isCount(index) && index < (e['steps'] as readonly unknown[]).length),
  'card.decided': (e) => isString(e['turnId']) && ['approved', 'auto', 'cancelled', 'staged', 'refused'].includes(e['decision'] as string),
  'rule.approved': (e) => isString(e['turnId']) && isString(e['callId']) && isString(e['tool']) && isRecord(e['rule']) && e['rule']['effect'] === 'allow' && e['rule']['source'] === 'app' && parseRules([e['rule']], { trustedSettings: true }).rules.length === 1 && (e['rule']['scope'] === undefined || (isRecord(e['rule']['scope']) && typeof (e['rule']['scope'] as Record<string, unknown>)['subtree'] === 'string')),
  'step.intent': (e) => isString(e['turnId']) && isString(e['callId']) && isCount(e['index']) && isString(e['tool']) && revisionsOk(e['expect']) && isString(e['structure']),
  'step.applied': (e) => isString(e['turnId']) && isString(e['callId']) && isCount(e['index']) && isString(e['tool']) && revisionsOk(e['after']) && (e['summary'] === undefined || isString(e['summary'])),
  'step.failed': (e) => isString(e['turnId']) && isString(e['callId']) && isCount(e['index']) && isString(e['tool']) && isString(e['error']),
  spend: (e) => isString(e['turnId']) && spendOk(e['spend']) && isCount(e['reservedCalls']),
  'turn.end': (e) => isString(e['turnId']) && ['replied', 'applied', 'failed', 'cancelled'].includes(e['status'] as string) && isString(e['summary']) && (e['external'] === undefined || typeof e['external'] === 'boolean') && (e['readPolicy'] === undefined || (typeof e['readPolicy'] === 'string' && /^[a-f0-9]{64}$/.test(e['readPolicy']))) && (e['compactions'] === undefined || compactionsOk(e['compactions'], e['turnId'])),
};

/** The events of a stored log, checked, or the reason one was refused. A row of a type or a shape this build does not know refuses the whole log. */
export function parseRunEvents(rows: readonly unknown[]): { readonly ok: true; readonly events: readonly RunEvent[] } | { readonly ok: false; readonly detail: string } {
  const events: RunEvent[] = [];
  let last = -1;
  for (const row of rows) {
    if (!isRecord(row) || !isCount(row['seq']) || !isString(row['t'])) return { ok: false, detail: 'the run log has a row this version of Caotang does not understand' };
    const check = (SHAPES as Record<string, ((event: Record<string, unknown>) => boolean) | undefined>)[row['t']];
    if (check === undefined) return { ok: false, detail: `the run log has an event of a kind (${row['t']}) this version of Caotang does not know` };
    if (!check(row)) return { ok: false, detail: `the run log has a ${row['t']} event that is damaged or from another version of Caotang` };
    if (row['seq'] <= last) return { ok: false, detail: 'the run log is out of order' };
    last = row['seq'];
    events.push(row as unknown as RunEvent);
  }
  return { ok: true, events };
}

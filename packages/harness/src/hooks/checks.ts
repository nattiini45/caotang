/**
 * The four pure hook checks and the `deny` handler (hooks.md §3): pattern, status, words, coherence and a fixed refusal. Each reads the
 * project, the event's text and the run's deps and answers a `Failure` or nothing. `runCheck` dispatches on the check's kind from one
 * table, so a new kind lands beside its function.
 */

import { HOOK_PATTERNS_MAX, HOOK_TEXT_MAX, type HookCheck } from '@caotang/bus';
import { DETERMINISTIC_CHECK_IDS, SCAN_DOC_GUARD, scanTool, type DeterministicCheckId } from '@caotang/coherence';
import { countBody, getBody, nodeById, type ProjectState, type TreeNode } from '@caotang/store';

import { metadataFor } from '../metadata.js';
import { projectScanInput } from '../scan-worker.js';
import { countIn, excludedBy, heldFile } from '../tools/coherence.js';
import { defined, firstCodePoints, quote } from '../util.js';
import { proseOf } from './prose.js';
import { HOOK_TEXT_CAP, type HookDeps, type HookInput } from './types.js';
import { countWholeWord, foldText } from './words.js';

/** A failed check: `reason` is safe to show anywhere (the writer's words, counts, titles); `detail` can quote the project. */
export interface Failure {
  readonly reason: string;
  readonly detail?: string;
}

const clip = (text: string): string => firstCodePoints(text, HOOK_TEXT_MAX);
function titlesOf(state: ProjectState, ids: readonly string[]): string {
  const named = ids.slice(0, 3).map((id) => quote(nodeById(state, id)?.title ?? id));
  return named.join(', ') + (ids.length > 3 ? `, and ${ids.length - 3} more` : '');
}

/** The affected nodes that are documents the check may read: not withheld by a read rule. */
function readable(state: ProjectState, input: HookInput, deps: HookDeps): TreeNode[] {
  const hidden = deps.withheld?.(input.tool);
  const out: TreeNode[] = [];
  for (const id of new Set(input.affected)) {
    const node = nodeById(state, id);
    if (node !== undefined && node.type === 'document' && hidden?.has(id) !== true) out.push(node);
  }
  return out;
}

function checkedText(input: HookInput, deps: HookDeps): string {
  if (input.text !== undefined) return input.text;
  if (input.event.startsWith('tool.')) {
    const reader = (deps.metadata ?? metadataFor)(input.tool)?.hookProse;
    return reader === undefined ? proseOf(input.tool, input.params, input.proposal) : reader(input.params, { state: deps.state, withheld: deps.withheld?.(input.tool) });
  }
  const bodies: string[] = [];
  let size = 0;
  for (const node of readable(deps.state, input, deps)) {
    const body = getBody(deps.state, node.id);
    size += body.length + 1;
    if (size > HOOK_TEXT_CAP) throw new Error(`the text is over ${HOOK_TEXT_CAP} characters`);
    bodies.push(body);
  }
  return bodies.join('\n');
}

function patternCheck(check: Extract<HookCheck, { kind: 'pattern' }>, input: HookInput, deps: HookDeps): Failure | undefined {
  const text = checkedText(input, deps);
  if (text === '') return undefined;
  if (text.length > HOOK_TEXT_CAP) throw new Error(`the text is over ${HOOK_TEXT_CAP} characters`);
  const hits: string[] = [];
  for (const pattern of check.patterns.slice(0, HOOK_PATTERNS_MAX)) {
    const count = countWholeWord(text, clip(pattern.match));
    if (count > 0) hits.push(`${quote(clip(pattern.match))} appears${count > 1 ? ` ${count} times` : ''}: ${clip(pattern.message)}`);
  }
  return hits.length === 0 ? undefined : { reason: hits.join(' ') };
}

function statusCheck(check: Extract<HookCheck, { kind: 'status' }>, input: HookInput, deps: HookDeps): Failure | undefined {
  const { state } = deps;
  const hidden = deps.withheld?.(input.tool);
  const names = new Map(state.manifest.vocabulary.statuses.map((term) => [term.id, term.name]));
  const allowed = new Set(check.allowed.map((status) => foldText(status)));
  const wrong: string[] = [];
  for (const id of new Set(input.affected)) {
    const node = nodeById(state, id);
    if (node === undefined || hidden?.has(id) === true) continue;
    const status = node.status ?? '';
    const named = names.get(status) ?? status;
    if (!allowed.has(foldText(status)) && !allowed.has(foldText(named))) wrong.push(id);
  }
  if (wrong.length === 0) return undefined;
  return { reason: `${titlesOf(state, wrong)} ${wrong.length === 1 ? 'is' : 'are'} not marked ${check.allowed.map((status) => quote(clip(status))).join(' or ')}.` };
}

function wordsCheck(check: Extract<HookCheck, { kind: 'words' }>, input: HookInput, deps: HookDeps): Failure | undefined {
  const { state } = deps;
  const bounds = (words: number): string | undefined => {
    if (check.max !== undefined && words > check.max) return `is ${words} words, over the ${check.max} this hook allows`;
    if (check.min !== undefined && words < check.min) return `is ${words} words, under the ${check.min} this hook asks for`;
    return undefined;
  };
  if (input.event !== 'tool.after') {
    const text = checkedText(input, deps);
    if (text === '' && input.event === 'tool.before') return undefined;
    if (text.length > HOOK_TEXT_CAP) throw new Error(`the text is over ${HOOK_TEXT_CAP} characters`);
    const problem = bounds(countBody(text).words);
    return problem === undefined ? undefined : { reason: `The text ${problem}.` };
  }
  const problems: string[] = [];
  for (const node of readable(state, input, deps)) {
    const problem = bounds(countBody(getBody(state, node.id)).words);
    if (problem !== undefined) problems.push(`${quote(node.title)} ${problem}`);
  }
  return problems.length === 0 ? undefined : { reason: `${problems.slice(0, 3).join('; ')}.` };
}

const SEVERITY_RANK: Readonly<Record<string, number>> = { info: 0, warning: 1, error: 2 };

function coherenceCheck(check: Extract<HookCheck, { kind: 'coherence' }>, input: HookInput, deps: HookDeps): Failure | undefined {
  const { state } = deps;
  const docs = readable(state, input, deps);
  if (docs.length === 0) return undefined;
  if (docs.length > SCAN_DOC_GUARD) throw new Error(`the call touches ${docs.length} documents, over the ${SCAN_DOC_GUARD}-document scan guard`);
  const known = DETERMINISTIC_CHECK_IDS as readonly string[];
  const unknown = check.checks.find((id) => !known.includes(id));
  if (unknown !== undefined) throw new Error(`${quote(unknown)} is not a coherence check in this build`);
  const hidden = deps.withheld?.(input.tool);
  const file = heldFile(state);
  const scope = { mode: 'doc' as const, docIds: docs.map((node) => node.id) };
  const projected = hidden === undefined ? undefined : projectScanInput(state, file, hidden, scope);
  const view = projected?.state ?? state;
  const excluded = excludedBy(hidden);
  const outcome = scanTool(
    { scope, checks: [...check.checks] as DeterministicCheckId[] },
    { state: view, file, excludedDocIds: projected?.excludedDocIds, termDefinitionSites: projected?.termDefinitionSites, policyRestricted: projected?.policyRestricted, withheldCodexIds: projected?.withheldCodexIds, now: new Date(0), detector: countIn, ...defined({ isExcluded: excluded }) },
  );
  if (!outcome.ok) throw new Error(outcome.message);
  const run = outcome.file?.runs.find((candidate) => candidate.id === outcome.data.runId);
  // The dialogue checks run on a full scan with the app's dialogue facts, which a hook has not got: a check that did not run is no pass.
  const skipped = check.checks.filter((id) => !(run?.checkIds ?? []).includes(id));
  if (skipped.length > 0) throw new Error(`${skipped.map(quote).join(', ')} did not run on the touched documents (some checks need a full scan)`);
  const upserted = new Set(run?.findingsUpserted ?? []);
  const floor = SEVERITY_RANK[check.severityAtLeast ?? 'info'] ?? 0;
  const found = (outcome.file?.findings ?? []).filter((finding) => upserted.has(finding.id) && finding.status === 'open' && (SEVERITY_RANK[finding.severity] ?? 0) >= floor);
  if (found.length === 0) return undefined;
  const ids = [...new Set(found.map((finding) => finding.checkId))];
  const count = found.length === 1 ? '1 finding' : `${found.length} findings`;
  return {
    reason: `${count} from ${ids.join(', ')} in ${titlesOf(state, docs.map((node) => node.id))}.`,
    detail: found.slice(0, 5).map((finding) => `- ${finding.message}`).join('\n'),
  };
}

function confidentialityCheck(check: Extract<HookCheck, { kind: 'confidentiality' }>, input: HookInput): Failure | undefined {
  if (check.localOnly !== true) return undefined;
  const provider = input.provider;
  // A provider hook with no provider facts cannot be checked: a failure (a warning, or a block under failClosed), never a pass.
  if (provider === undefined) throw new Error('a confidentiality check runs only before a provider call');
  if (provider.local) return undefined;
  const name = provider.product ?? provider.preset ?? 'a cloud provider';
  return { reason: `Confidentiality mode is on, so Caotang does not send this text to ${quote(name)}. Use Ollama, LM Studio or llama.cpp on this computer, or turn the hook off.` };
}

type CheckFn<K extends HookCheck['kind']> = (
  check: Extract<HookCheck, { kind: K }>,
  input: HookInput,
  deps: HookDeps,
) => Failure | undefined;

/** One function per check kind: the kind is data, and each function is that kind's pure check. */
const CHECKS: { readonly [K in HookCheck['kind']]: CheckFn<K> } = {
  pattern: patternCheck,
  status: statusCheck,
  words: wordsCheck,
  coherence: coherenceCheck,
  deny: (check) => ({ reason: check.reason }),
  confidentiality: confidentialityCheck,
};

function checkOf<K extends HookCheck['kind']>(kind: K, check: HookCheck, input: HookInput, deps: HookDeps): Failure | undefined {
  return CHECKS[kind](check as Extract<HookCheck, { kind: K }>, input, deps);
}

export function runCheck(check: HookCheck, input: HookInput, deps: HookDeps): Failure | undefined {
  return checkOf(check.kind, check, input, deps);
}

/**
 * The four pure hook checks and the `deny` handler (hooks.md §3): pattern, status, words, coherence and a fixed refusal. Each reads the
 * project, the event's text and the run's deps and answers a `Failure` or nothing. `runCheck` dispatches on the check's kind from one
 * table, so a new kind lands beside its function.
 */

import { HOOK_PATTERNS_MAX, HOOK_TEXT_MAX, type HookCheck } from '@caotang/bus';
import { DETERMINISTIC_CHECK_IDS, SCAN_DOC_GUARD, scanTool, type DeterministicCheckId } from '@caotang/coherence';
import { dialogueDraftTool } from '@caotang/dialogue';
import { SectionLimitCapError, countBody, getBody, getRevision, nodeById, sectionLimitCount, type LimitExclusion, type LimitMetric, type ProjectState, type TreeNode } from '@caotang/store';

import { placement } from '../agent/ports/preflights.js';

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

const LIMIT_UNIT: Readonly<Record<LimitMetric, readonly [string, string]>> = {
  words: ['word', 'words'],
  chars: ['character', 'characters'],
  pages: ['page', 'pages'],
};

/** Whether `id` lies in the subtree of `rootId`, the root included. */
function inside(rootId: string, id: string, state: ProjectState): boolean {
  let cursor: TreeNode | undefined = nodeById(state, id);
  for (let depth = 0; cursor !== undefined && depth < 10_000; depth += 1) {
    if (cursor.id === rootId) return true;
    cursor = cursor.parentId === null ? undefined : nodeById(state, cursor.parentId);
  }
  return false;
}

/** The tools whose prose a section limit reads as a document body write (goals-progress §11). */
const BODY_WRITES: ReadonlySet<string> = new Set(['scene.apply', 'scene.draft', 'dialogue.apply', 'dialogue.draft']);

/** The affected nodes that hold a body: documents and dialogue containers, not withheld by a read rule. */
function touchedBodies(state: ProjectState, input: HookInput, deps: HookDeps): TreeNode[] {
  const hidden = deps.withheld?.(input.tool);
  const out: TreeNode[] = [];
  for (const id of new Set(input.affected)) {
    const node = nodeById(state, id);
    if (node !== undefined && (node.type === 'document' || node.type === 'dialogue') && hidden?.has(id) !== true) out.push(node);
  }
  return out;
}

/**
 * The body a body-write call leaves its one document holding: the whole new body for a `scene` draft that fills an
 * empty document, the stored body plus the call's prose for a `continue` or an Ink addition, or the anchored replacement
 * for a `rewrite_selection`. Undefined when the placement does not resolve — the port refuses such a call, so no body
 * changes and the section is counted as it stands.
 */
function bodyAfter(state: ProjectState, input: HookInput, doc: TreeNode, text: string): string | undefined {
  const params = input.params;
  if (input.tool === 'scene.apply' || input.tool === 'scene.draft') {
    const mode = typeof params['mode'] === 'string' ? params['mode'] : 'draft';
    const body = getBody(state, doc.id);
    const placed = placement(mode, body, text, getRevision(state, doc.id), params['selection'] as Parameters<typeof placement>[4]);
    if (!placed.ok) return undefined;
    return body.slice(0, placed.value.range.from) + placed.value.text + body.slice(placed.value.range.to);
  }
  const checked = dialogueDraftTool(
    { doc: doc.id, ...(params['fromBeats'] === undefined ? {} : { fromBeats: params['fromBeats'] }) },
    { state, proposal: { ink: text } },
  );
  return checked.ok ? checked.value.data.body : undefined;
}

/**
 * The project's section limits (goals-progress §11): every `at-most` project goal on a folder that contains a touched
 * document is counted with the store's own rule, its exclusions applied. Before a call, a body-writing call (`scene.apply`,
 * `scene.draft`, `dialogue.apply`, `dialogue.draft`) counts the body its one document will hold after it — the new body
 * for a draft that fills an empty document, the stored body plus a continuation or Ink addition, or the anchored
 * replacement for a rewrite. Any other call — an append to notes, a synopsis, a note, or a call naming several
 * documents — is counted as the project stands, so a fragment never replaces a body and joined prose is never counted
 * twice.
 */
function limitsCheck(input: HookInput, deps: HookDeps): string | undefined {
  const { state } = deps;
  const goals = (state.manifest.goals ?? []).filter(
    (goal) => (goal.kind === undefined || goal.kind === 'project') && goal.comparator === 'at-most',
  );
  if (goals.length === 0) return undefined;
  const docs = touchedBodies(state, input, deps);
  if (docs.length === 0) return undefined;
  const replace = new Map<string, string>();
  const named = docs[0];
  if (input.event === 'tool.before' && BODY_WRITES.has(input.tool) && docs.length === 1 && named !== undefined) {
    const text = checkedText(input, deps);
    if (text !== '') {
      const body = bodyAfter(state, input, named, text);
      if (body !== undefined) replace.set(named.id, body);
    }
  }
  const skip = deps.withheld?.(input.tool);
  const problems: string[] = [];
  // A proven violation is kept when another goal's scan raises (for instance a section over the prose cap): a section that
  // cannot be read must not erase a limit this project is already known to exceed. A section over the cap whose completed
  // documents already pass its target can only grow, so it is reported as an overrun of at least that count.
  let failure: { readonly error: unknown } | undefined;
  for (const goal of goals) {
    if (!docs.some((node) => inside(goal.nodeId, node.id, state))) continue;
    const metric = goal.metric as LimitMetric;
    const title = nodeById(state, goal.nodeId)?.title ?? goal.nodeId;
    const [singular, plural] = LIMIT_UNIT[metric] ?? LIMIT_UNIT.words;
    let count: number;
    try {
      count = sectionLimitCount(state, goal.nodeId, metric, (goal.exclude ?? []) as readonly LimitExclusion[], {
        replace,
        ...(skip === undefined ? {} : { skip }),
        cap: HOOK_TEXT_CAP,
      });
    } catch (error) {
      if (error instanceof SectionLimitCapError && error.count > goal.target) {
        problems.push(
          `${quote(title)} is at least ${error.count} ${error.count === 1 ? singular : plural}, over the ${goal.target}-${singular} limit`,
        );
      } else {
        failure ??= { error };
      }
      continue;
    }
    if (count <= goal.target) continue;
    problems.push(`${quote(title)} is ${count} ${count === 1 ? singular : plural}, over the ${goal.target}-${singular} limit`);
  }
  if (problems.length > 0) return `${problems.slice(0, 3).join('; ')}.`;
  if (failure !== undefined) throw failure.error;
  return undefined;
}

function wordsCheck(check: Extract<HookCheck, { kind: 'words' }>, input: HookInput, deps: HookDeps): Failure | undefined {
  const { state } = deps;
  const bounds = (words: number): string | undefined => {
    if (check.max !== undefined && words > check.max) return `is ${words} words, over the ${check.max} this hook allows`;
    if (check.min !== undefined && words < check.min) return `is ${words} words, under the ${check.min} this hook asks for`;
    return undefined;
  };
  // A limits-only check scans no aggregate text: a call whose whole export exceeds the prose cap still runs its section
  // limits, which read only the limited sections. A combined check also defers an aggregate scan error until the section
  // limits have had their say, and a failure the ordinary bounds already prove is returned first so a section over the scan
  // cap (which raises) cannot turn that proven violation into a warning.
  const bounded = check.max !== undefined || check.min !== undefined;
  const reasons: string[] = [];
  let scanError: { readonly error: unknown } | undefined;
  if (bounded) {
    try {
      if (input.event !== 'tool.after') {
        const text = checkedText(input, deps);
        if (!(text === '' && input.event === 'tool.before')) {
          if (text.length > HOOK_TEXT_CAP) throw new Error(`the text is over ${HOOK_TEXT_CAP} characters`);
          const problem = bounds(countBody(text).words);
          if (problem !== undefined) reasons.push(`The text ${problem}.`);
        }
      } else {
        const problems: string[] = [];
        for (const node of readable(state, input, deps)) {
          const problem = bounds(countBody(getBody(state, node.id)).words);
          if (problem !== undefined) problems.push(`${quote(node.title)} ${problem}`);
        }
        if (problems.length > 0) reasons.push(`${problems.slice(0, 3).join('; ')}.`);
      }
    } catch (error) {
      scanError = { error };
    }
  }
  if (reasons.length > 0) return { reason: reasons.join(' ') };
  if (check.limits === true) {
    const limit = limitsCheck(input, deps);
    if (limit !== undefined) return { reason: limit };
  }
  if (scanError !== undefined) throw scanError.error;
  return undefined;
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

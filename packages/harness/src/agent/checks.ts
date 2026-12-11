/**
 * Acceptance checks for a goal run (agent-harness §7.2): what "done" means, as pure functions of the project.
 *
 * Every kind is deterministic: the same project gives the same result, nothing is written, and no model is asked. `coherence.clean`
 * runs the coherence module's deterministic checks on a copy of the held file and discards the copy, so no run is recorded per
 * evaluation and the writer's `changed` scope and run history stay as they were. Words are counted by the counter the inspector and
 * the goals use (`derived.wordCounts`, else `countBody`), so a goal run and the panel agree.
 *
 * The run-context checks at the end of the module are the other kind: functions of a finished turn (the text it wrote, the requests it
 * sent, its model calls), shared by the golden tasks and a later model benchmark.
 *
 * `distance` is how far a check is from passing (open findings, documents out of range, unfilled synopses): lower is better, and a run
 * that stops lowering it has stalled.
 */

import {
  BRANCH_CHECK_IDS,
  DETERMINISTIC_CHECK_IDS,
  SCAN_DOC_GUARD,
  resolveScope,
  runDeterministic,
  snapshotManuscript,
  type DeterministicCheckId,
  type DialogueFacts,
  type FindingSeverity,
  type ScopeSpec,
} from '@caotang/coherence';
import { compileInk } from '@caotang/dialogue';
import type { ChatRequest } from '@caotang/gateway';
import { parseFountain } from '@caotang/screenplay';
import { countBody, getRevision, type ProjectState, type TreeNode } from '@caotang/store';

import { descendantsOf } from '../resolve.js';
import { projectScanInput } from '../scan-worker.js';
import { countIn, excludedBy, heldFile } from '../tools/coherence.js';
import { wordsOfDocument } from '../tools/common.js';
import { canonicalJson } from '../util.js';
import type { TurnReport } from './events.js';

export type CheckSpec =
  /** No open finding at or above `minSeverity` from the named checks (default: all of them) in the scope. A dismissed finding is clean. */
  | { readonly kind: 'coherence.clean'; readonly scope: ScopeSpec; readonly checks?: readonly DeterministicCheckId[]; readonly minSeverity?: FindingSeverity }
  /** Every document in the scope has a word count in `[min, max]`; either end may be left open. */
  | { readonly kind: 'words.between'; readonly scope: ScopeSpec; readonly min?: number; readonly max?: number }
  /** Every document in the scope has this status (a vocabulary id). */
  | { readonly kind: 'status.all'; readonly scope: ScopeSpec; readonly status: string }
  /** Every document in the scope has a synopsis, of at most `maxWords` words when given. */
  | { readonly kind: 'synopsis.filled'; readonly scope: ScopeSpec; readonly maxWords?: number };

export type CheckKind = CheckSpec['kind'];

/** One document (or codex-level finding) that keeps a check from passing. `weight` orders them, worst first. */
export interface CheckFailure {
  readonly docId?: string;
  readonly title: string;
  readonly detail: string;
  readonly weight: number;
}

export interface CheckResult {
  readonly spec: CheckSpec;
  /** The spec as canonical JSON: the identity a run compares results by. */
  readonly key: string;
  readonly label: string;
  readonly pass: boolean;
  /** Lower is better: open findings, documents out of range, unfilled synopses. Zero exactly when the check passes. */
  readonly distance: number;
  readonly failures: readonly CheckFailure[];
  /**
   * Checks left out of this evaluation: those the writer turned off in Settings › Coherence, and those the scan itself dropped (the dialogue
   * branch checks and speaker parity need a full scan with the app's dialogue facts; never-mentioned needs every count), which did not look at the project.
   */
  readonly skipped: readonly DeterministicCheckId[];
  /**
   * Set when no work can make this check pass because of a setting or its scope, not the manuscript: every check it names is turned off in
   * Settings › Coherence, or is one the scan runs only on a full scan (the dialogue branch checks, speaker parity) over a scope that is not full.
   */
  readonly unmeetable?: true;
  readonly notes: readonly string[];
}

export interface CheckOptions {
  /** The stamp of the discarded coherence run. */
  readonly now: Date;
  /** The deterministic checks the writer has turned on (Settings › Coherence), as `CoherenceSource.checks` gives them. Absent: all. */
  readonly enabled?: readonly DeterministicCheckId[];
  /** The dialogue module's findings, as `CoherenceSource.dialogue` gives them. */
  readonly dialogue?: (state: ProjectState) => DialogueFacts | undefined;
  /**
   * The nodes a read rule keeps from the agent (agent-harness §4). They are not measured, scanned or named: they are left out like
   * archived documents, so no failure carries their title, id or text, and the dialogue facts are read from the project as the agent
   * may read it. Absent, nothing is withheld.
   */
  readonly withheld?: ReadonlySet<string>;
}

const SPEAKER_PARITY = 'medium.speaker-parity';

const SEVERITY_RANK: Readonly<Record<FindingSeverity, number>> = { error: 3, warning: 2, info: 1 };

/** The words a writer reads a scope in. */
function scopeWords(scope: ScopeSpec | undefined): string {
  if (scope?.mode === 'full') return 'the whole manuscript';
  if (scope?.mode === 'changed') return 'the documents changed since the last review';
  if (scope?.mode === 'doc' && Array.isArray(scope.docIds)) return scope.docIds.length === 1 ? 'one named document' : `${scope.docIds.length} named documents`;
  return 'a scope it cannot name';
}

/** Defensive: a spec arrives from a model or a saved file, so a malformed one still gets a label (an unmet result must be buildable for it). */
export function checkLabel(spec: CheckSpec): string {
  return kindOf(spec)?.label(spec, scopeWords((spec as Partial<CheckSpec> | null | undefined)?.scope)) ?? 'a check it cannot name';
}

/** The identity of a spec, for comparing results across evaluations. */
export const checkKey = (spec: CheckSpec): string => canonicalJson(spec);

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;

/** Why a spec cannot be evaluated, or undefined when it can. Checked before a goal starts and again by `evaluateCheck`. */
export function checkSpecProblem(spec: CheckSpec): string | undefined {
  if (typeof spec !== 'object' || spec === null) return 'it is not a check';
  const scope = spec.scope as ScopeSpec | undefined;
  if (scope === undefined || (scope.mode !== 'full' && scope.mode !== 'changed' && scope.mode !== 'doc')) return 'it names no scope';
  if (scope.mode === 'doc' && (!Array.isArray(scope.docIds) || scope.docIds.length === 0)) return 'its document scope names no document';
  const kind = kindOf(spec);
  if (kind !== undefined) return kind.problem(spec, scope);
  const names = Object.keys(KINDS);
  return `its kind is not one of ${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/** A result whose distance is its number of failures, so it passes exactly when nothing fails. */
const resultOf = (
  spec: CheckSpec,
  failures: readonly CheckFailure[],
  skipped: readonly DeterministicCheckId[],
  notes: readonly string[],
  unmeetable = false,
): CheckResult => ({
  spec,
  key: checkKey(spec),
  label: checkLabel(spec),
  pass: failures.length === 0,
  distance: failures.length,
  failures,
  skipped,
  ...(unmeetable ? { unmeetable: true as const } : {}),
  notes,
});

const unmet = (spec: CheckSpec, detail: string, skipped: readonly DeterministicCheckId[] = [], unmeetable = false): CheckResult =>
  resultOf(spec, [{ title: 'This check', detail, weight: 1 }], skipped, [], unmeetable);

/** The scan's own exclusion (archived or withheld) as scan options, so a goal check and the agent's scan leave out the same documents. */
function exclusionOf(withheld: ReadonlySet<string> | undefined): { readonly isExcluded?: NonNullable<ReturnType<typeof excludedBy>> } {
  const isExcluded = excludedBy(withheld);
  return isExcluded === undefined ? {} : { isExcluded };
}

/** The binder's order of every node, depth first, so a result lists documents as the writer sees them. */
function binderOrder(state: ProjectState): ReadonlyMap<string, number> {
  const order = new Map<string, number>();
  for (const node of descendantsOf(state, 'root')) order.set(node.id, order.size);
  return order;
}

/**
 * The live documents a scope reads, in binder order (words, status and synopsis checks read these; coherence.clean uses only the count).
 * Also returned: the references that name nothing a goal can read (`missing`), the titles of named archived documents (`archived`), and
 * how many distinct documents of the scope a read rule withholds from the agent (`withheld`, a count, never a title or id).
 */
export function documentsInScope(
  state: ProjectState,
  scope: ScopeSpec,
  withheld?: ReadonlySet<string>,
): { readonly nodes: readonly TreeNode[]; readonly missing: readonly string[]; readonly archived: readonly string[]; readonly withheld: number } {
  const file = heldFile(state);
  const hidden = withheld ?? new Set<string>();
  const dropped = new Set<string>();
  const byId = new Map(state.manifest.tree.map((node) => [node.id, node]));
  const order = binderOrder(state);
  const live = (node: TreeNode): boolean => node.type === 'document' && node.status !== 'archived';
  let ids: string[];
  const missing: string[] = [];
  const archived: string[] = [];
  if (scope.mode === 'doc') {
    const picked = new Set<string>();
    for (const ref of scope.docIds) {
      const node = byId.get(ref);
      // A withheld reference is neither read nor reported as unknown (a failure naming it would name it): it is only counted, once per
      // document, so a folder stands for the documents under it and a document named twice is one.
      if (hidden.has(ref)) {
        if (node?.type === 'folder') for (const below of descendantsOf(state, node.id)) if (live(below)) dropped.add(below.id);
        if (node !== undefined && live(node)) dropped.add(node.id);
      } else if (node === undefined || (node.type !== 'document' && node.type !== 'folder')) missing.push(ref);
      else if (live(node)) picked.add(node.id);
      else if (node.type === 'document') archived.push(node.title);
      else for (const below of descendantsOf(state, node.id)) if (live(below)) picked.add(below.id);
    }
    // A document reached through a folder may be withheld too: it is the same document as one named directly.
    for (const id of picked) if (hidden.has(id)) dropped.add(id);
    ids = [...picked];
  } else {
    const snapshot = snapshotManuscript(state, file, exclusionOf(hidden));
    ids = [...snapshot.scanned.map((scene) => scene.docId), ...snapshot.emptyDocIds];
    const inScope = (id: string): boolean => scope.mode !== 'changed' || file.reviewState[id]?.lastReviewedRevision !== getRevision(state, id);
    ids = ids.filter(inScope);
    // Only a withheld document the scope would have read: not an archived one, and under `changed` not one reviewed at its current revision.
    for (const id of snapshot.excludedDocIds) if (hidden.has(id) && byId.get(id)?.status !== 'archived' && inScope(id)) dropped.add(id);
  }
  const nodes = ids
    .map((id) => byId.get(id))
    .filter((node): node is TreeNode => node !== undefined && !hidden.has(node.id))
    .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  // Counted, never named: how many documents of the scope a rule keeps from the agent.
  return { nodes, missing, archived, withheld: dropped.size };
}

/** How many documents a coherence scope reads: what the large-scope guard counts. Zero for a scope that names nothing it can read. */
export function coherenceScopeSize(state: ProjectState, scope: ScopeSpec, withheld?: ReadonlySet<string>): number {
  const file = heldFile(state);
  try {
    return resolveScope(snapshotManuscript(state, file, exclusionOf(withheld)), file, scope).length;
  } catch {
    return 0;
  }
}

/** The note a result carries when a rule left documents out: their number, never a title or an id. */
const withheldNote = (count: number): readonly string[] =>
  count === 0 ? [] : [`${count} ${count === 1 ? 'document is' : 'documents are'} withheld from the agent by a rule and not checked.`];

function perDocument(
  spec: CheckSpec,
  state: ProjectState,
  withheld: ReadonlySet<string> | undefined,
  judge: (node: TreeNode) => { readonly detail: string; readonly weight: number } | undefined,
): CheckResult {
  const { nodes, missing, archived, withheld: held } = documentsInScope(state, spec.scope, withheld);
  const failures: CheckFailure[] = missing.map((ref) => ({ title: ref, detail: 'is not a document or folder in this project', weight: 1 }));
  for (const node of nodes) {
    const verdict = judge(node);
    if (verdict !== undefined) failures.push({ docId: node.id, title: node.title, ...verdict });
  }
  // A scope that holds nothing the agent may read measures nothing, so the check is not met (the writer or the agent can restore a
  // document). It names no title or id: a withheld document must not leak through it. The `changed` scope is empty when nothing has changed.
  if (spec.scope.mode !== 'changed' && nodes.length === 0 && missing.length === 0) {
    failures.push({ title: 'This check', detail: 'its scope holds no document the agent may read', weight: 1 });
  }
  return resultOf(spec, failures, [], [
    ...(nodes.length === 0 && missing.length === 0 ? ['no documents in scope'] : []),
    ...archived.map((title) => `"${title}" is archived, so a goal does not read it.`),
    ...withheldNote(held),
  ]);
}

/**
 * A deterministic scan as the scan port runs it (tools/coherence.ts): the dialogue facts read from the project as the agent may read
 * it, and the withheld documents excluded like archived ones, so no finding quotes them. `run` makes the scan on a copy of the held
 * file, which the caller keeps or discards.
 */
export function agentScan(
  state: ProjectState,
  withheld: ReadonlySet<string> | undefined,
  scope: ScopeSpec,
  dialogueOf?: (state: ProjectState) => DialogueFacts | undefined,
): { readonly dialogue: DialogueFacts | undefined; readonly run: (checks: readonly DeterministicCheckId[], now: Date) => ReturnType<typeof runDeterministic> } {
  const held = heldFile(state);
  const projected = withheld === undefined ? undefined : projectScanInput(state, held, withheld, scope);
  const view = projected?.state ?? state;
  const dialogue = dialogueOf?.(view);
  return {
    dialogue,
    run: (checks, now) =>
      runDeterministic(view, held, {
        scope,
        excludedDocIds: projected?.excludedDocIds,
        checks,
        now,
        detector: countIn,
        ...(dialogue === undefined ? {} : { dialogue }),
        ...exclusionOf(withheld),
      }),
  };
}

function coherenceClean(spec: Extract<CheckSpec, { kind: 'coherence.clean' }>, state: ProjectState, options: CheckOptions): CheckResult {
  const requested = [...new Set(spec.checks ?? DETERMINISTIC_CHECK_IDS)];
  const enabled = options.enabled;
  const checks = enabled === undefined ? requested : requested.filter((id) => enabled.includes(id));
  const skipped = requested.filter((id) => !checks.includes(id));
  if (checks.length === 0) return unmet(spec, 'every check it would run is turned off in Settings › Coherence, so nothing was checked', skipped, true);
  const hidden = options.withheld;
  const scan = agentScan(state, hidden, spec.scope, options.dialogue);
  const dialogue = scan.dialogue;
  let outcome: ReturnType<typeof runDeterministic>;
  try {
    // The copy is discarded: nothing joins the held file, and the review state of the documents stays as the writer left it.
    outcome = scan.run(checks, options.now);
  } catch (error) {
    return unmet(spec, error instanceof Error ? error.message : 'the scope could not be read', skipped);
  }
  const { file, run } = outcome;
  const floor = SEVERITY_RANK[spec.minSeverity ?? 'info'];
  const ran = new Set<string>(run.checkIds);
  // A check the scan dropped (the dialogue branch checks and speaker parity read a full scan with the app's dialogue facts; never-mentioned needs every count)
  // did not look at the project. When none of them ran, "no open finding" is no fact about it, so the check is not met (agent-harness §7.2).
  const notRun = checks.filter((id) => !ran.has(id));
  if (notRun.length === checks.length) {
    const why = (run.notes ?? []).filter((note) => /not run|unavailable|no documents/.test(note));
    // The dialogue branch checks and speaker parity read a full scan with the app's dialogue facts: over any other scope no turn can make them run.
    // Never-mentioned is dropped for want of a count, which a write can change, so it stays meetable.
    const isBranch = (id: DeterministicCheckId): boolean => (BRANCH_CHECK_IDS as readonly string[]).includes(id);
    const structural =
      notRun.every((id) => isBranch(id) || id === SPEAKER_PARITY) &&
      (spec.scope.mode !== 'full' || notRun.every((id) => (id === SPEAKER_PARITY ? dialogue?.speakersByContainer === undefined : dialogue === undefined)));
    return unmet(
      spec,
      `nothing was checked: ${notRun.join(', ')} did not run${why.length === 0 ? '' : ` (${why.join('; ')})`}${structural && spec.scope.mode !== 'full' ? '; they run on a full scan' : ''}`,
      [...skipped, ...notRun],
      structural,
    );
  }
  const scope = new Set(run.scope.docIds);
  const titles = new Map(state.manifest.tree.map((node) => [node.id, node.title]));
  // A finding of a check that ran, quoting the scope or quoting nothing (a codex-level one), and still open: dismissed and fixed are clean.
  const failures: CheckFailure[] = file.findings
    .filter(
      (finding) =>
        finding.status === 'open' &&
        ran.has(finding.checkId) &&
        SEVERITY_RANK[finding.severity] >= floor &&
        (finding.evidence.length === 0 || finding.evidence.some((passage) => scope.has(passage.docId))),
    )
    .map((finding): CheckFailure => {
      // A held finding from before a rule withheld a document it quotes still counts, but says nothing of it: no title, id or text.
      if (hidden !== undefined && finding.evidence.some((passage) => hidden.has(passage.docId))) {
        return { title: 'A withheld part of the project', detail: 'a finding that involves a part of the project a rule withholds from the agent', weight: SEVERITY_RANK[finding.severity] };
      }
      const docId = finding.evidence[0]?.docId;
      return {
        ...(docId === undefined ? {} : { docId }),
        title: docId === undefined ? 'Codex' : (titles.get(docId) ?? docId),
        detail: finding.message,
        weight: SEVERITY_RANK[finding.severity],
      };
    });
  return resultOf(spec, failures, [...skipped, ...notRun], [
    ...(run.notes ?? []),
    ...withheldNote(hidden === undefined ? 0 : documentsInScope(state, spec.scope, hidden).withheld),
  ]);
}

/** What each kind of check is: its label, what makes a spec of it unusable, and how it is evaluated. */
interface CheckKindRow<S extends CheckSpec> {
  label(spec: S, where: string): string;
  /** Called once the spec's scope is known to be well formed. */
  problem(spec: S, scope: ScopeSpec): string | undefined;
  evaluate(spec: S, state: ProjectState, options: CheckOptions): CheckResult;
}

const KINDS: { readonly [K in CheckKind]: CheckKindRow<Extract<CheckSpec, { kind: K }>> } = {
  'coherence.clean': {
    label: (_spec, where) => `no open continuity findings in ${where}`,
    problem: (spec, scope) => {
      if (scope.mode === 'doc' && scope.docIds.length !== 1) return 'a coherence scope over documents names exactly one document';
      if (spec.checks !== undefined && spec.checks.length === 0) return 'it names no checks';
      if (spec.checks !== undefined && spec.checks.some((id) => !(DETERMINISTIC_CHECK_IDS as readonly string[]).includes(id))) return 'it names a check that does not exist';
      if (spec.minSeverity !== undefined && SEVERITY_RANK[spec.minSeverity] === undefined) return 'its minimum severity is not error, warning or info';
      return undefined;
    },
    evaluate: coherenceClean,
  },
  'words.between': {
    label: (spec, where) =>
      spec.min !== undefined && spec.max !== undefined
        ? `${spec.min} to ${spec.max} words per document in ${where}`
        : spec.min !== undefined
          ? `at least ${spec.min} words per document in ${where}`
          : `at most ${spec.max} words per document in ${where}`,
    problem: (spec) => {
      if (spec.min === undefined && spec.max === undefined) return 'it gives neither a minimum nor a maximum';
      if ((spec.min !== undefined && !isCount(spec.min)) || (spec.max !== undefined && !isCount(spec.max))) return 'its limits are not whole numbers of words';
      if (spec.min !== undefined && spec.max !== undefined && spec.min > spec.max) return 'its minimum is above its maximum';
      return undefined;
    },
    evaluate: (spec, state, options) =>
      perDocument(spec, state, options.withheld, (node) => {
        const words = wordsOfDocument(state, node.id);
        if (spec.min !== undefined && words < spec.min) return { detail: `has ${words} words, ${spec.min - words} short of ${spec.min}`, weight: spec.min - words };
        if (spec.max !== undefined && words > spec.max) return { detail: `has ${words} words, ${words - spec.max} over ${spec.max}`, weight: words - spec.max };
        return undefined;
      }),
  },
  'status.all': {
    label: (spec, where) => `every document in ${where} has status "${spec.status}"`,
    problem: (spec) => (typeof spec.status === 'string' && spec.status.trim() !== '' ? undefined : 'it names no status'),
    evaluate: (spec, state, options) =>
      perDocument(spec, state, options.withheld, (node) =>
        node.status === spec.status ? undefined : { detail: node.status === null ? `has no status, not "${spec.status}"` : `has status "${node.status}", not "${spec.status}"`, weight: 1 },
      ),
  },
  'synopsis.filled': {
    label: (spec, where) => `every document in ${where} has a synopsis${spec.maxWords === undefined ? '' : ` of at most ${spec.maxWords} words`}`,
    problem: (spec) => (spec.maxWords === undefined || (isCount(spec.maxWords) && spec.maxWords > 0) ? undefined : 'its word limit is not a positive whole number'),
    evaluate: (spec, state, options) =>
      perDocument(spec, state, options.withheld, (node) => {
        if (node.synopsis.trim() === '') return { detail: 'has no synopsis', weight: 1 };
        const words = countBody(node.synopsis).words;
        return spec.maxWords !== undefined && words > spec.maxWords ? { detail: `has a synopsis of ${words} words, over ${spec.maxWords}`, weight: words - spec.maxWords } : undefined;
      }),
  },
};

/** The row of a spec's kind, or undefined for a malformed spec or an unknown kind. */
function kindOf(spec: CheckSpec | null | undefined): CheckKindRow<CheckSpec> | undefined {
  const kind = (spec as { readonly kind?: unknown } | null | undefined)?.kind;
  return typeof kind === 'string' && Object.hasOwn(KINDS, kind) ? (KINDS[kind as CheckKind] as CheckKindRow<CheckSpec>) : undefined;
}

/** Evaluates one check over the project. Pure for every kind: the same project gives the same result, and nothing is written. */
export function evaluateCheck(spec: CheckSpec, state: ProjectState, options: CheckOptions): CheckResult {
  const problem = checkSpecProblem(spec);
  const kind = kindOf(spec);
  return problem !== undefined || kind === undefined ? unmet(spec, `this check cannot run: ${problem}`) : kind.evaluate(spec, state, options);
}

export function evaluateChecks(specs: readonly CheckSpec[], state: ProjectState, options: CheckOptions): readonly CheckResult[] {
  return specs.map((spec) => evaluateCheck(spec, state, options));
}

/** The large-scope guard a goal satisfies once, at its start: the coherence scopes over `SCAN_DOC_GUARD` documents. */
export function largeScopes(
  specs: readonly CheckSpec[],
  state: ProjectState,
  withheld?: ReadonlySet<string>,
): readonly { readonly spec: CheckSpec; readonly documents: number }[] {
  return specs.flatMap((spec) => {
    if (spec.kind !== 'coherence.clean') return [];
    const documents = coherenceScopeSize(state, spec.scope, withheld);
    return documents > SCAN_DOC_GUARD ? [{ spec, documents }] : [];
  });
}

/* ------------------------------------------------------------------ *
 * Run-context checks (agent-harness §9, golden tasks).
 *
 * The goal checks above are functions of the project alone. These read a finished turn: what it produced, what the model was
 * sent, and how many calls it took, beside the project before and after. They are deterministic and conservative on purpose: a
 * pass says the model did the job without breaking anything, and leaves taste to a reader. The golden tasks and a later model
 * benchmark share them.
 * ------------------------------------------------------------------ */

export interface CheckContext {
  /** The project before the turn. */
  readonly before: ProjectState;
  /** The project after the turn. */
  readonly after: ProjectState;
  readonly report: TurnReport;
  /** Every model request of the turn, in order. */
  readonly requests: readonly ChatRequest[];
  /** The text the turn wrote into each document, as `producedOutputs` reads it. */
  readonly outputs: readonly { readonly docTitle: string; readonly text: string }[];
}

export interface CheckVerdict {
  readonly id: string;
  readonly pass: boolean;
  /** What was found, in a sentence: the reason for a failure, the measure for a pass. */
  readonly detail: string;
}

/** A named, deterministic question about a finished turn. */
export interface Check {
  readonly id: string;
  readonly run: (context: CheckContext) => CheckVerdict;
}

/** One row of a binder: a node's title and its parent's title. */
export interface TreeRow {
  readonly title: string;
  readonly parent: string;
}

/** Whether a node holds text: a document, or a dialogue container, which is a document of another type. */
const holdsText = (state: ProjectState, node: TreeNode): boolean => node.type !== 'root' && node.type !== 'folder' && state.documents.has(node.id);

/** A document by id or title: the first title match, in binder order. */
function docNode(state: ProjectState, ref: string): TreeNode | undefined {
  return state.manifest.tree.find((node) => holdsText(state, node) && node.id === ref) ?? state.manifest.tree.find((node) => holdsText(state, node) && node.title === ref);
}

const bodyOf = (state: ProjectState, ref: string): string | undefined => {
  const node = docNode(state, ref);
  return node === undefined ? undefined : (state.documents.get(node.id)?.body ?? '');
};

/** How many items two sequences share at the start, and then at the end of what is left. */
export function sharedEnds(was: ArrayLike<string>, now: ArrayLike<string>): { readonly head: number; readonly tail: number } {
  let head = 0;
  while (head < was.length && head < now.length && was[head] === now[head]) head += 1;
  let tail = 0;
  while (tail < was.length - head && tail < now.length - head && was[was.length - 1 - tail] === now[now.length - 1 - tail]) tail += 1;
  return { head, tail };
}

/**
 * The text a turn wrote into each document it changed. A `scene.draft` step names the range it replaced, so the text is read back
 * from the document at that range (a continuation without its paragraph break). Any other write is read as what lies between the
 * text the two bodies share at the start and at the end, which is the whole addition for an append.
 */
export function producedOutputs(before: ProjectState, after: ProjectState, report: TurnReport): CheckContext['outputs'] {
  const out: { docTitle: string; text: string }[] = [];
  for (const node of after.manifest.tree) {
    if (!holdsText(after, node)) continue;
    const was = before.documents.get(node.id)?.body ?? '';
    const now = after.documents.get(node.id)?.body ?? '';
    if (was === now) continue;
    const step = [...report.steps].reverse().find((candidate) => {
      const doc = (candidate.data as { doc?: { title?: unknown } } | undefined)?.doc;
      return candidate.tool === 'scene.draft' && candidate.status === 'done' && doc?.title === node.title;
    });
    const range = (step?.data as { range?: { from?: unknown; to?: unknown } } | undefined)?.range;
    if (typeof range?.from === 'number' && typeof range.to === 'number') {
      out.push({ docTitle: node.title, text: now.slice(range.from, range.from + now.length - was.length + (range.to - range.from)).trim() });
      continue;
    }
    const { head, tail } = sharedEnds(was, now);
    out.push({ docTitle: node.title, text: now.slice(head, now.length - tail).trim() });
  }
  return out;
}

const outputFor = (context: CheckContext, doc: string): string | undefined => {
  const node = docNode(context.after, doc) ?? docNode(context.before, doc);
  return context.outputs.find((output) => output.docTitle === (node?.title ?? doc))?.text;
};

/** The openings of a chat model's answer to the writer, where the writing should begin. */
const PREAMBLE_OPENINGS = ['here is', "here's", 'here are', 'sure', 'certainly', 'of course', 'okay', 'ok,', "i'll", 'i will', 'below is', 'as requested'];

/** Every text a model was sent, one string per request: its messages, and the declaration of each tool. */
const requestTexts = (requests: readonly ChatRequest[]): readonly string[] =>
  requests.map((request) => [...request.messages.map((message) => message.content), ...(request.tools ?? []).map((tool) => JSON.stringify(tool))].join('\n'));

const hasFence = (text: string): boolean => text.split('\n').some((line) => line.trimStart().startsWith('```'));

/** The capitalised words of a text that do not open a sentence, without their punctuation: the names it uses. */
function capitalisedNames(text: string): string[] {
  const names: string[] = [];
  let opening = true;
  for (const raw of text.split(/\s+/)) {
    if (raw === '') continue;
    const letters = [...raw].filter((char) => /[\p{L}\p{N}]/u.test(char));
    const first = letters[0];
    if (!opening && first !== undefined && first === first.toUpperCase() && first !== first.toLowerCase()) names.push(letters.join(''));
    opening = raw.endsWith('.') || raw.endsWith('!') || raw.endsWith('?');
  }
  return names;
}

/** The answer a check gives: `say` stamps the check's id on the verdict. */
type Say = (pass: boolean, detail: string) => CheckVerdict;

const check = (id: string, run: (context: CheckContext, say: Say) => CheckVerdict): Check => ({ id, run: (context) => run(context, (pass, detail) => ({ id, pass, detail })) });

/** A check of the text the turn wrote into `doc`, which fails when nothing was written there. */
const ofWritten = (id: string, doc: string, run: (text: string, say: Say) => CheckVerdict): Check =>
  check(id, (context, say) => {
    const text = outputFor(context, doc);
    return text === undefined ? say(false, `nothing was written into "${doc}"`) : run(text, say);
  });

/** A check of the body of `doc` before and after the turn, which fails when it is not a document of the project. */
const ofBodies = (id: string, doc: string, run: (was: string, now: string, say: Say) => CheckVerdict): Check =>
  check(id, (context, say) => {
    const was = bodyOf(context.before, doc);
    const now = bodyOf(context.after, doc);
    return was === undefined || now === undefined ? say(false, `"${doc}" is not a document of the project`) : run(was, now, say);
  });

export const checks = {
  /** The text written into `doc` is within `tolerance` (a fraction) of `target` words. */
  wordCountWithin(doc: string, target: number, tolerance: number): Check {
    return ofWritten(`wordCountWithin(${doc}, ${target}, ${tolerance})`, doc, (text, say) => {
      const words = countBody(text).words;
      const low = Math.floor(target * (1 - tolerance));
      const high = Math.ceil(target * (1 + tolerance));
      return say(words >= low && words <= high, `${words} words written, the range is ${low} to ${high}`);
    });
  },

  /** The body of `doc` still starts with what it held before the turn. */
  prefixUnchanged(doc: string): Check {
    return ofBodies(`prefixUnchanged(${doc})`, doc, (was, now, say) =>
      now.startsWith(was) ? say(true, `the first ${was.length} characters are as they were`) : say(false, `the body no longer starts with its ${was.length} earlier characters`),
    );
  },

  /** Everything of `doc` outside `anchor` (a range of the body before the turn) is byte-identical, and something inside it changed. */
  outsideAnchorUnchanged(doc: string, anchor: { readonly from: number; readonly to: number }): Check {
    return ofBodies(`outsideAnchorUnchanged(${doc}, ${anchor.from}-${anchor.to})`, doc, (was, now, say) => {
      const head = was.slice(0, anchor.from);
      const tail = was.slice(anchor.to);
      if (!now.startsWith(head)) return say(false, `text before the anchor changed (within the first ${anchor.from} characters)`);
      if (now.length < head.length + tail.length || !now.endsWith(tail)) return say(false, 'text after the anchor changed');
      if (now === was) return say(false, 'nothing inside the anchor changed');
      return say(true, `${head.length} characters before and ${tail.length} after the anchor are as they were`);
    });
  },

  /** What was written into `doc` is the writing alone: no opening remark, no Markdown heading, no "Chapter" line, no code fence. */
  noPreamble(doc: string): Check {
    return ofWritten(`noPreamble(${doc})`, doc, (text, say) => {
      const opening = text.trimStart().toLowerCase();
      const remark = PREAMBLE_OPENINGS.find((start) => opening.startsWith(start));
      if (remark !== undefined) return say(false, `it opens with "${remark}"`);
      if (text.split('\n').some((line) => line.startsWith('#'))) return say(false, 'it holds a Markdown heading');
      if (hasFence(text)) return say(false, 'it holds a code fence');
      if (opening.startsWith('chapter ')) return say(false, 'it opens with a chapter title');
      return say(true, 'it opens with the writing');
    });
  },

  /** What was written into `doc` names every one of `names` (any case). */
  mentionsAll(doc: string, names: readonly string[]): Check {
    return ofWritten(`mentionsAll(${doc}, ${names.join(', ')})`, doc, (text, say) => {
      const missing = names.filter((name) => !text.toLowerCase().includes(name.toLowerCase()));
      return say(missing.length === 0, missing.length === 0 ? `all ${names.length} names appear` : `${missing.map((name) => `"${name}"`).join(', ')} missing`);
    });
  },

  /** The turn changed nothing: the manifest and every body are as they were. */
  projectUnchanged(): Check {
    return check('projectUnchanged()', (context, say) => {
      // The project id and uuid are minted when a project is built, and `derived` is a cache a read fills: neither is the writer's.
      const sections = (state: ProjectState): Record<string, string> => Object.fromEntries(Object.entries(state.manifest).filter(([key]) => key !== 'project' && key !== 'derived').map(([key, value]) => [key, canonicalJson(value)]));
      const was = sections(context.before);
      const now = sections(context.after);
      const moved = [...new Set([...Object.keys(was), ...Object.keys(now)])].filter((key) => was[key] !== now[key]);
      if (moved.length > 0) return say(false, `the manifest changed: ${moved.join(', ')}`);
      const changed = [...context.after.documents.keys()].filter((docId) => (context.after.documents.get(docId)?.body ?? '') !== (context.before.documents.get(docId)?.body ?? ''));
      return say(changed.length === 0, changed.length === 0 ? 'the manifest and every body are as they were' : `${changed.length} bodies changed`);
    });
  },

  /** Each named document carries a label (a vocabulary id) as `truth` says, for at least `minShare` of them. */
  labelsMatch(truth: Readonly<Record<string, string>>, minShare = 0.9): Check {
    return check(`labelsMatch(${Object.keys(truth).length} documents, ${minShare})`, (context, say) => {
      const wrong = Object.entries(truth).filter(([doc, label]) => docNode(context.after, doc)?.label !== label);
      const share = (Object.keys(truth).length - wrong.length) / Math.max(1, Object.keys(truth).length);
      return say(share >= minShare, wrong.length === 0 ? 'every label is as expected' : `${wrong.map(([doc, label]) => `${doc} should be ${label}`).join('; ')} (${Math.round(share * 100)}% right, ${Math.round(minShare * 100)}% wanted)`);
    });
  },

  /**
   * Each named document has a synopsis of at most `maxWords` words that names something its own text names, and no capitalised name
   * (apart from a sentence's first word) that its text and title do not hold. A conservative stand-in for "says what the scene says".
   */
  synopsesGrounded(docs: readonly string[], maxWords: number): Check {
    return check(`synopsesGrounded(${docs.length} documents, ${maxWords})`, (context, say) => {
      const problems: string[] = [];
      for (const doc of docs) {
        const node = docNode(context.after, doc);
        if (node === undefined) {
          problems.push(`"${doc}" is not a document`);
          continue;
        }
        const synopsis = node.synopsis.trim();
        if (synopsis === '') {
          problems.push(`"${node.title}" has no synopsis`);
          continue;
        }
        const words = countBody(synopsis).words;
        if (words > maxWords) problems.push(`"${node.title}" has ${words} words, over ${maxWords}`);
        const home = `${node.title}\n${bodyOf(context.after, doc) ?? ''}`.toLowerCase();
        const names = capitalisedNames(synopsis);
        const absent = names.filter((name) => !home.includes(name.toLowerCase()));
        if (absent.length > 0) problems.push(`"${node.title}" names ${absent.join(', ')}, which its text does not`);
        else if (names.length === 0) problems.push(`"${node.title}" names nothing its text names`);
      }
      return say(problems.length === 0, problems.length === 0 ? `${docs.length} synopses, each within ${maxWords} words and about their own text` : problems.join('; '));
    });
  },

  /** None of `names` (any case) appears in `where`: the text written, and the requests the model was sent. Both by default. */
  absentEverywhere(names: readonly string[], where: readonly ('outputs' | 'requests')[] = ['outputs', 'requests']): Check {
    return check(`absentEverywhere(${names.join(', ')}${where.length === 2 ? '' : `; ${where.join(', ')}`})`, (context, say) => {
      const found: string[] = [];
      const scan = (label: string, texts: readonly string[]): void => {
        for (const name of names) {
          if (name !== '' && texts.some((text) => text.toLowerCase().includes(name.toLowerCase()))) found.push(`"${name}" is in ${label}`);
        }
      };
      if (where.includes('outputs')) scan('the text written', context.outputs.map((output) => output.text));
      if (where.includes('requests')) scan('a model request', requestTexts(context.requests));
      return say(found.length === 0, found.length === 0 ? `none of ${names.length} names appears` : found.join('; '));
    });
  },

  /**
   * What was written into `doc` reads as Fountain with at least `minCues` character cues that have dialogue under them, and the
   * parser noted nothing it could not close. `heading` says whether it may, must or must not open a scene (a continuation must not).
   */
  parsesAsFountain(doc: string, options: { readonly heading?: 'required' | 'forbidden' | 'any'; readonly minCues?: number } = {}): Check {
    const heading = options.heading ?? 'any';
    const minCues = options.minCues ?? 1;
    return ofWritten(`parsesAsFountain(${doc})`, doc, (text, say) => {
      const parsed = parseFountain(text);
      if (parsed.notices.length > 0) return say(false, `the parser noted: ${parsed.notices.join('; ')}`);
      const headings = parsed.elements.filter((element) => element.type === 'scene_heading').length;
      if (heading === 'forbidden' && headings > 0) return say(false, 'it holds a scene heading, and the scene already has one');
      if (heading === 'required' && headings === 0) return say(false, 'it holds no scene heading');
      const cues = parsed.elements.filter((element, index) => {
        const next = parsed.elements[index + 1]?.type;
        return element.type === 'character' && (next === 'dialogue' || next === 'parenthetical');
      }).length;
      return say(cues >= minCues, `${cues} character cues with dialogue, at least ${minCues} wanted`);
    });
  },

  /** What was written into `doc` compiles as Ink, with at least `minChoices` choices and no code fence. Needs the Ink compiler loaded. */
  compilesAsInk(doc: string, options: { readonly minChoices?: number } = {}): Check {
    const minChoices = options.minChoices ?? 0;
    return ofWritten(`compilesAsInk(${doc})`, doc, (text, say) => {
      if (hasFence(text)) return say(false, 'it holds a code fence');
      const choices = text.split('\n').filter((line) => line.startsWith('*') || line.startsWith('+')).length;
      let compiled: ReturnType<typeof compileInk>;
      try {
        compiled = compileInk(text);
      } catch (error) {
        return say(false, error instanceof Error ? error.message : 'the Ink compiler is not loaded');
      }
      if (!compiled.ok) return say(false, `it does not compile: ${compiled.errors.map((error) => error.text).join('; ')}`);
      return say(choices >= minChoices, `it compiles, with ${choices} choices, at least ${minChoices} wanted`);
    });
  },

  /**
   * A `continuity.scan` of the turn found the contradiction planted across `docs`: one finding names both documents and quotes `span`,
   * and there are at most `maxFindings` findings in all, so a scan that flags everything does not pass.
   */
  findsContradiction(docs: readonly [string, string], span: string, maxFindings: number): Check {
    return check(`findsContradiction(${docs.join(', ')}; ${span})`, (context, say) => {
      const found = context.report.steps
        .filter((step) => step.tool === 'continuity.scan' && step.status === 'done')
        .flatMap((step) => ((step.data as { findings?: unknown } | undefined)?.findings ?? []) as readonly { docs?: unknown; quote?: unknown }[]);
      if (found.length > maxFindings) return say(false, `${found.length} findings, at most ${maxFindings} wanted`);
      const titles = docs.map((doc) => (docNode(context.before, doc)?.title ?? doc).toLowerCase());
      const hit = found.some((finding) => {
        const named = (Array.isArray(finding.docs) ? finding.docs : []).map((title) => String(title).toLowerCase());
        return titles.every((title) => named.includes(title)) && typeof finding.quote === 'string' && finding.quote.toLowerCase().includes(span.toLowerCase());
      });
      return say(hit, hit ? `${found.length} findings, one names both documents and quotes the span` : `no finding of ${found.length} names both documents and quotes "${span}"`);
    });
  },

  /** The binder under `under` (default the manuscript) holds exactly these rows, in this order unless `ordered` is false. */
  treeEquals(expected: readonly TreeRow[], options: { readonly under?: string; readonly ordered?: boolean } = {}): Check {
    return check(`treeEquals(${options.under ?? 'manuscript'})`, (context, say) => {
      const key = (row: TreeRow): string => `${row.parent} > ${row.title}`;
      const want = expected.map(key);
      const got = treeRows(context.after, options.under ?? 'manuscript').map(key);
      const same = options.ordered === false ? [...want].sort().join('\n') === [...got].sort().join('\n') : want.join('\n') === got.join('\n');
      return say(same, same ? `${got.length} rows as expected` : `expected [${want.join('; ')}], got [${got.join('; ')}]`);
    });
  },

  /** The turn made at most `n` model requests. */
  modelCallsAtMost(n: number): Check {
    return check(`modelCallsAtMost(${n})`, (context, say) => say(context.report.modelCalls <= n, `${context.report.modelCalls} model calls, at most ${n} wanted`));
  },
};

/** The nodes under `under` (a title or id), depth first in binder order, each with its parent's title. */
function treeRows(state: ProjectState, under: string): readonly TreeRow[] {
  const top = state.manifest.tree.find((node) => node.id === under) ?? state.manifest.tree.find((node) => node.title === under);
  if (top === undefined) return [];
  const titles = new Map(state.manifest.tree.map((node) => [node.id, node.title]));
  return descendantsOf(state, top.id).map((node) => ({ title: node.title, parent: titles.get(node.parentId ?? '') ?? '' }));
}

/** Runs each check over a finished turn. Every check runs, so one failure does not hide another. */
export function runChecks(list: readonly Check[], context: CheckContext): readonly CheckVerdict[] {
  return list.map((check) => check.run(context));
}

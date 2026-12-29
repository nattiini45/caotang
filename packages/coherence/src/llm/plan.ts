/**
 * The plan half of `coherence.review` — [coherence.md §5.3 and §7 tool 16](../../../../docs/architecture/coherence.md).
 *
 * {@link planReview} is pure: it names the documents, the budgets and the cost, and shows the first prompt. The run
 * (review.ts) executes the plan only after the writer approves it.
 */

import { THREAD_ID_LIMIT, textDigest } from '@caotang/bus';
import { estimateTokens } from '@caotang/codex';
import { getBody, type ProjectState, type TreeNode } from '@caotang/store';

import { CoherenceError } from '../errors.js';
import { codePointLength } from '../text.js';
import { LLM_CATEGORIES, MAX_FINDINGS_CAP, MAX_FINDINGS_DEFAULT, SCAN_DOC_GUARD, type CoherenceFile, type LlmCategory } from '../model.js';
import { isArchived, resolveScope, snapshotManuscript, type ScannedScene, type ScopeSpec, type SnapshotOptions } from '../scope.js';

import { pairCount } from './pairs.js';
import { PAIRS_PER_CALL, SPANS_PER_DOCUMENT, extractionPrompt, verificationPrompt, type PromptThread } from './prompts.js';

/** The `ceil(chars/4)` estimator the context-assembly spec names (§3). */
export { estimateTokens };

/** §5.3 Stage 1 budgets, in tokens, using the `ceil(chars/4)` estimator (context-assembly §3). */
export const REVIEW_BUDGETS = { focusTokens: 25_000, codexTokens: 2_500, storyTokens: 6_000 } as const;

const CHARS_PER_TOKEN = 4;
const PREVIEW_CHARS = 4000;
/** Worst case for one verification block: a 300-char quote, 200 chars of context each side, and labels, twice, plus the pair id. */
const PAIR_BLOCK_CHARS_AT_MOST = 2 * (300 + 2 * 200 + 80) + 40;

/** One entry of a context layer: a key the plan can name when it is left out, and the text the model reads. */
export interface ContextBlock {
  readonly key: string;
  readonly text: string;
}

export interface ReviewContext {
  /**
   * Codex layer for a document (L2). Blocks arrive in codex.md §6 order (always, type,
   * name). The budget keeps the longest prefix that fits, so the lowest-priority entries
   * are the ones left out. An entry is never cut.
   */
  readonly codex?: (docId: string) => readonly ContextBlock[];
  /**
   * Story-so-far layer for a document (L4). Blocks arrive in manuscript order. The budget
   * keeps the longest run of nearest blocks that fits (context-assembly §2), so the oldest
   * are the ones left out. A block is never cut.
   */
  readonly storySoFar?: (docId: string) => readonly ContextBlock[];
}

export interface ReviewRequest {
  readonly scope: ScopeSpec;
  readonly categories?: readonly LlmCategory[];
  readonly maxFindings?: number;
  /** Documents a read rule keeps from the agent (agent-harness §4): replaces the archived-only exclusion, as `SnapshotOptions.isExcluded`. */
  readonly isExcluded?: SnapshotOptions['isExcluded'];
}

export interface PlannedDocument {
  readonly docId: string;
  readonly title: string;
  readonly estimatedTokens: number;
  /** True when the body was longer than the focus budget and the prompt carries its opening only. */
  readonly truncated: boolean;
  /** Codex entries (L2) left out to fit the budget, by key, in §6 order. The plan card lists them. */
  readonly codexDropped: readonly string[];
  /** Story-so-far blocks (L4) left out to fit the budget, by key, oldest first. */
  readonly storyDropped: readonly string[];
}

export interface ReviewPlan {
  readonly scopeDocIds: readonly string[];
  readonly documents: readonly PlannedDocument[];
  readonly categories: readonly LlmCategory[];
  readonly maxFindings: number;
  readonly estimate: {
    readonly extractCalls: number;
    readonly extractTokens: number;
    /**
     * An upper bound, not a count: pairs are formed only after extraction, and at
     * most {@link SPANS_PER_DOCUMENT} spans per document can exist.
     */
    readonly verifyCallsAtMost: number;
    readonly verifyTokensAtMost: number;
    readonly totalTokensAtMost: number;
  };
  /** Over the guard: the plan card requires explicit approval for a scope this size (§6.2). */
  readonly overGuard: boolean;
  /** The first extraction prompt, shown so the writer sees what the model will read. */
  readonly promptPreview: string;
  /**
   * §5.5 (D13): a digest of the effective ordered thread declarations for each scoped payoff, taken when the plan was
   * made. The run refuses to call a provider when the current declarations no longer match, so a handle, title or note
   * added or changed after the preview was prepared needs a fresh preview. A plan from before this field matches only
   * when its payoffs have no declarations.
   */
  readonly threadBindings?: Readonly<Record<string, string>>;
}

/** The plan as an approval persists and a run executes it: everything but the first prompt, which only the ephemeral preview shows. */
export type ReviewExecutionPlan = Omit<ReviewPlan, 'promptPreview'>;

export function reviewExecutionPlanOf(plan: ReviewPlan): ReviewExecutionPlan {
  const { promptPreview: _promptPreview, ...execution } = plan;
  return execution;
}

function validateCategories(categories: readonly LlmCategory[] | undefined): readonly LlmCategory[] {
  if (categories === undefined) return LLM_CATEGORIES;
  if (categories.length === 0) throw new CoherenceError('categories-empty', 'select at least one category to review');
  for (const category of categories) {
    if (!(LLM_CATEGORIES as readonly string[]).includes(category)) {
      throw new CoherenceError('category-unknown', `"${category}" is not a category; valid categories are ${LLM_CATEGORIES.join(', ')}`);
    }
  }
  return LLM_CATEGORIES.filter((category) => categories.includes(category));
}

function validateMaxFindings(value: number | undefined): number {
  if (value === undefined) return MAX_FINDINGS_DEFAULT;
  if (!Number.isInteger(value) || value < 1 || value > MAX_FINDINGS_CAP) {
    throw new CoherenceError('max-findings-invalid', `maxFindings must be a whole number from 1 to ${MAX_FINDINGS_CAP}; got ${String(value)}`);
  }
  return value;
}

/** The part of a body the extraction reads: its opening, up to the focus budget. */
export function focusBody(body: string): { text: string; truncated: boolean } {
  const limit = REVIEW_BUDGETS.focusTokens * CHARS_PER_TOKEN;
  return body.length > limit ? { text: body.slice(0, limit), truncated: true } : { text: body, truncated: false };
}

const BLOCK_SEPARATOR = '\n\n';

/** What a context layer kept, as the text shown to the model, and the keys it left out. */
interface FittedLayer {
  readonly text: string;
  readonly dropped: readonly string[];
}

/**
 * Whole blocks only (codex.md §6, context-assembly §2): a block is kept or left out, and
 * never cut. `keep: 'head'` keeps the longest prefix that fits, for a layer whose order is
 * priority order. `keep: 'tail'` keeps the longest suffix, for a layer whose order is
 * manuscript order and whose nearest blocks matter most. Kept blocks are shown in their
 * given order. The budget is in tokens by the `ceil(chars/4)` estimator, so it is a
 * character limit of four times the tokens.
 */
function fitBlocks(blocks: readonly ContextBlock[], tokens: number, keep: 'head' | 'tail'): FittedLayer {
  const limit = tokens * CHARS_PER_TOKEN;
  const order = blocks.map((_, index) => index);
  if (keep === 'tail') order.reverse();
  const chosen = new Set<number>();
  let used = 0;
  for (const index of order) {
    const block = blocks[index];
    if (block === undefined) continue;
    const cost = block.text.length + (chosen.size > 0 ? BLOCK_SEPARATOR.length : 0);
    if (used + cost > limit) break;
    used += cost;
    chosen.add(index);
  }
  return {
    text: blocks
      .filter((_, index) => chosen.has(index))
      .map((block) => block.text)
      .join(BLOCK_SEPARATOR),
    dropped: blocks.filter((_, index) => !chosen.has(index)).map((block) => block.key),
  };
}

export interface ExtractionPromptPlan {
  readonly system: string;
  readonly user: string;
  readonly schema: Readonly<Record<string, unknown>>;
  readonly body: string;
  readonly truncated: boolean;
  readonly codexDropped: readonly string[];
  readonly storyDropped: readonly string[];
}

/**
 * §5.5 (D13): every declared thread of a live, readable setup scene, indexed by the payoff document it names, in the
 * binder order `snapshotManuscript` walks (siblings by `order`, then id). Built once for a plan, so a full manuscript
 * does not rebuild the binder for every payoff. Each declaration carries a reference free of quotes — the setup document
 * id and its 1-based place in that scene's sorted thread list (`n_7K2QX9M4A1#1`) — unique among the declarations for
 * one payoff. A scene `isExcluded` leaves out (archived by default, as the snapshot's own rule; a caller passes its
 * withheld rule) or that is archived is skipped, as is a thread with a blank handle or a handle over
 * {@link THREAD_ID_LIMIT}; a note is trimmed. A payoff that is not such a readable document is left out without reading its body. A payoff longer than the review reads lists none, because the model would judge
 * it from its opening alone; its id is added to `unjudged`.
 */
export function threadsByPayoff(
  state: ProjectState,
  file: CoherenceFile,
  isExcluded: (node: TreeNode) => boolean = isArchived,
  unjudged?: Set<string>,
): Map<string, PromptThread[]> {
  const children = new Map<string, TreeNode[]>();
  for (const node of state.manifest.tree) {
    if (node.parentId === null) continue;
    const list = children.get(node.parentId) ?? [];
    list.push(node);
    children.set(node.parentId, list);
  }
  for (const list of children.values()) list.sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const byPayoff = new Map<string, PromptThread[]>();
  const collect = (node: TreeNode): void => {
    if (node.type !== 'document' || isArchived(node) || isExcluded(node)) return;
    const meta = file.sceneMeta[node.id];
    // The stored thread list is sorted by handle in a saved project; sort the same way here so each declaration's
    // reference is its 1-based place in that scene's sorted list, whatever order the list was handed in.
    const declared = [...(meta?.threads ?? [])].map((thread, index) => ({ thread, index }));
    declared.sort((a, b) => {
      const left = a.thread.id.trim().toLowerCase();
      const right = b.thread.id.trim().toLowerCase();
      return left < right ? -1 : left > right ? 1 : a.index - b.index;
    });
    for (const [position, entry] of declared.entries()) {
      const thread = entry.thread;
      const id = thread.id.trim();
      if (id === '' || codePointLength(id) > THREAD_ID_LIMIT || thread.payoff === '') continue;
      const note = thread.note?.trim() ?? '';
      const title = node.title.trim() === '' ? node.id : node.title;
      const promptThread: PromptThread = { ref: `${node.id}#${position + 1}`, id, setupDocId: node.id, setupTitle: title, ...(note === '' ? {} : { note }) };
      const list = byPayoff.get(thread.payoff) ?? [];
      list.push(promptThread);
      byPayoff.set(thread.payoff, list);
    }
  };
  const visit = (node: TreeNode): void => {
    if (node.type === 'document') {
      collect(node);
      return;
    }
    for (const child of children.get(node.id) ?? []) visit(child);
  };
  for (const top of state.manifest.tree) if (top.parentId === null) visit(top);
  const readable = new Set(state.manifest.tree.filter((node) => node.type === 'document' && !isArchived(node) && !isExcluded(node)).map((node) => node.id));
  for (const payoff of byPayoff.keys()) {
    if (!readable.has(payoff)) {
      byPayoff.delete(payoff);
      continue;
    }
    if (!focusBody(getBody(state, payoff) ?? '').truncated) continue;
    byPayoff.delete(payoff);
    unjudged?.add(payoff);
  }
  return byPayoff;
}

/**
 * §5.5 (D13): what a review says of the scoped payoffs whose declared threads it left unjudged, one line for each document.
 * Documents that share a title are told apart by their place in the binder. The lines are derived from the current
 * declarations on every run, so a checkpoint does not carry them.
 */
export function unjudgedPayoffNotes(scenes: readonly Pick<ScannedScene, 'docId' | 'title' | 'binderIndex'>[], unjudged: ReadonlySet<string>): string[] {
  const listed = scenes.filter((scene) => unjudged.has(scene.docId));
  return listed.map((scene) => {
    const place = listed.some((other) => other.docId !== scene.docId && other.title === scene.title) ? ` (binder document ${scene.binderIndex})` : '';
    return `"${scene.title}"${place} is longer than a review reads, so the threads it pays off were not judged`;
  });
}

/** §5.5 (D13): the declared threads whose payoff is `docId`, in binder order, as that document's Stage 1 prompt shows them. */
export function threadsPaidOffIn(
  state: ProjectState,
  file: CoherenceFile,
  docId: string,
  isExcluded: (node: TreeNode) => boolean = isArchived,
): PromptThread[] {
  return threadsByPayoff(state, file, isExcluded).get(docId) ?? [];
}

/**
 * §5.5 (D13): the digest a review checkpoint keeps of the effective ordered declarations listed for one payoff, so a
 * resume retains that document's extraction only while its declarations still match (a saved thread report names one by
 * its reference).
 */
export function threadBindingOf(threads: readonly PromptThread[]): string {
  return textDigest(JSON.stringify(threads));
}

/** The extraction prompt one scoped document's Stage 1 call sends, exactly as the run builds it. */
export function reviewExtractionPrompt(scene: ScannedScene, categories: readonly LlmCategory[], context: ReviewContext, threads: readonly PromptThread[] = []): ExtractionPromptPlan {
  const focus = focusBody(scene.body);
  const codex = fitBlocks(context.codex?.(scene.docId) ?? [], REVIEW_BUDGETS.codexTokens, 'head');
  const story = fitBlocks(context.storySoFar?.(scene.docId) ?? [], REVIEW_BUDGETS.storyTokens, 'tail');
  const prompt = extractionPrompt({
    docId: scene.docId,
    title: scene.title,
    body: focus.text,
    categories,
    codex: codex.text,
    storySoFar: story.text,
    threads,
  });
  return {
    system: prompt.system,
    user: prompt.user,
    schema: prompt.jsonSchemaHint,
    body: focus.text,
    truncated: focus.truncated,
    codexDropped: codex.dropped,
    storyDropped: story.dropped,
  };
}

/**
 * The plan card's content. Pure: it reads the project and writes nothing, and
 * the same inputs always give the same plan.
 */
export function planReview(state: ProjectState, file: CoherenceFile, request: ReviewRequest, context: ReviewContext = {}): ReviewPlan {
  const categories = validateCategories(request.categories);
  const maxFindings = validateMaxFindings(request.maxFindings);
  const includeDocIds = request.scope.mode === 'doc' ? new Set(request.scope.docIds) : undefined;
  const snapshot = snapshotManuscript(state, file, { includeDocIds, isExcluded: request.isExcluded });
  const scenes = resolveScope(snapshot, file, request.scope);

  // Built once per plan, and not at all when the review does not ask for the timeline-plot category.
  const threads = categories.includes('timeline-plot') ? threadsByPayoff(state, file, request.isExcluded) : undefined;
  const documents: PlannedDocument[] = [];
  let preview = '';
  for (const scene of scenes) {
    const prompt = reviewExtractionPrompt(scene, categories, context, threads?.get(scene.docId) ?? []);
    documents.push({
      docId: scene.docId,
      title: scene.title,
      estimatedTokens: estimateTokens(prompt.system + prompt.user),
      truncated: prompt.truncated,
      codexDropped: prompt.codexDropped,
      storyDropped: prompt.storyDropped,
    });
    if (preview === '') preview = `${prompt.system}\n\n${prompt.user}`;
  }

  const extractTokens = documents.reduce((sum, doc) => sum + doc.estimatedTokens, 0);
  const maxSpans = SPANS_PER_DOCUMENT * scenes.length;
  const verifyCallsAtMost = Math.ceil(pairCount(maxSpans) / PAIRS_PER_CALL);
  const verifySystem = estimateTokens(verificationPrompt([]).system);
  const verifyTokensAtMost = verifyCallsAtMost * (verifySystem + PAIRS_PER_CALL * estimateTokens('x'.repeat(PAIR_BLOCK_CHARS_AT_MOST)));

  const threadBindings = Object.fromEntries(scenes.map((scene) => [scene.docId, threadBindingOf(threads?.get(scene.docId) ?? [])] as const));

  return {
    scopeDocIds: scenes.map((scene) => scene.docId),
    documents,
    categories,
    maxFindings,
    threadBindings,
    estimate: {
      extractCalls: scenes.length,
      extractTokens,
      verifyCallsAtMost,
      verifyTokensAtMost,
      totalTokensAtMost: extractTokens + verifyTokensAtMost,
    },
    overGuard: scenes.length > SCAN_DOC_GUARD,
    promptPreview: preview.length > PREVIEW_CHARS ? `${preview.slice(0, PREVIEW_CHARS)}\n… (preview truncated)` : preview,
  };
}

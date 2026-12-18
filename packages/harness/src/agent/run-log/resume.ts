/**
 * Deciding whether a run may be resumed — agent-harness §5.1: the pure `planResume` verdict from a run's log and the
 * project as loaded, `structureDigest` for a manifest apart from what a save moves, and the numbers and verdict the
 * interrupted-run card shows (`summarizeRun`), with the run-status and outcome mappings a settled turn takes.
 *
 * It reads `revisions` and nothing else; `planResume` validates stored rows first through `parseRunEvents` and folds
 * them through `replayOf`. `run-log.ts` re-exports these names.
 */

import type { RunOutcome, RunStatus } from '@caotang/store';

import { canonicalJson } from '../../util.js';
import type { BudgetSpend } from '../budget.js';
import type { TurnReport, TurnStatus } from '../events.js';
import { parseRunEvents } from './validate.js';
import type { RunEvent } from './events.js';
import { replayOf, type PendingStep, type RunReplay } from './replay.js';

// ---------------------------------------------------------------------------
// planResume
// ---------------------------------------------------------------------------

export type ResumeVerdict =
  /** `clean`: every write the log records is in the project, and the run continues after it. `re-run`: the log ends inside a step that provably did not apply, and that step runs again. */
  | { readonly ok: true; readonly kind: 'clean' | 're-run'; readonly replay: RunReplay; readonly rerun?: PendingStep }
  | {
      readonly ok: false;
      /**
       * `write-lost`: a write the log records is not in the project. `revision-drift`: a document the run depends on has changed since.
       * `ask-back`: the run cannot go on without the writer (an external step may have run, or there is nothing to continue).
       * `schema`: the log is damaged or from another version.
       */
      readonly reason: 'write-lost' | 'revision-drift' | 'ask-back' | 'schema';
      readonly detail: string;
      /** The documents the verdict names, by id. */
      readonly docs: readonly string[];
      readonly replay?: RunReplay;
    };

/** What a resume check may ask of the project besides document revisions. */
export interface ResumeView {
  /** A document's title for a sentence; its id when absent. */
  readonly nameOf?: (docId: string) => string;
  /** The digest of the project's structure as loaded (`structureDigest`). Absent, a step that began and never finished is judged by revisions alone. */
  readonly structure?: () => string;
}

/**
 * A digest of a project's manifest apart from what a save moves without the structure changing: `project.modifiedAt`, each node's
 * `updatedAt` (a text write stamps it) and `derived` (the word-count cache, rebuilt on a text write or on open). Equal digests mean no node,
 * label, setting or codex entry changed; a title, a parent, an order, a status, a synopsis or the vocabulary moves it.
 */
export function structureDigest(manifest: unknown): string {
  const { project, derived: _derived, tree, ...rest } = manifest as { project?: Record<string, unknown>; derived?: unknown; tree?: unknown } & Record<string, unknown>;
  const nodes = Array.isArray(tree) ? tree.map((node: unknown) => (typeof node === 'object' && node !== null ? { ...(node as Record<string, unknown>), updatedAt: '' } : node)) : tree;
  return digestOf(canonicalJson({ ...rest, tree: nodes, project: { ...project, modifiedAt: '' } }));
}

/** A 53-bit string hash (cyrb53), enough to tell two manifests apart; it guards nothing against an adversary. */
function digestOf(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

const listOf = (docs: readonly string[], nameOf: (id: string) => string): string => docs.map((id) => `“${nameOf(id)}”`).join(', ');

/**
 * Decides whether a run may be resumed, from its log and the project as loaded. Pure: it reads `revisions` and nothing else.
 *
 * - A write the log records as applied that the project does not hold (its document is missing, or older than the revision the step
 *   left) is `write-lost`: the save did not land before the tab went.
 * - A document that has moved past what the run's open step or card was planned against is `revision-drift`: the writer's text
 *   outranks the agent's, so the run stops and names it.
 * - A log that ends inside a step is `re-run` only when no document moved since the step began; if one did, the step may have
 *   landed, so it is `revision-drift` and never applied twice. An external (`mcp__`) step in that state is `ask-back`: the server
 *   may already have acted.
 */
export function planResume(rows: readonly unknown[], revisions: (docId: string) => number | undefined, view: ResumeView = {}): ResumeVerdict {
  const nameOf = view.nameOf ?? ((id: string): string => id);
  const parsed = parseRunEvents(rows);
  if (!parsed.ok) return { ok: false, reason: 'schema', detail: parsed.detail, docs: [] };
  if (parsed.events.length === 0) return { ok: false, reason: 'schema', detail: 'the run log is empty', docs: [] };
  const first = parsed.events[0] as RunEvent;
  if (first.t !== 'turn.start') return { ok: false, reason: 'schema', detail: 'the run log does not begin with the start of a turn', docs: [] };

  const { replay, skillsPending, pending, owned, ownedOpen } = replayOf(parsed.events);
  if (replay.command?.startsWith('mcp-') === true && replay.outsidePrompt === undefined) {
    return { ok: false, reason: 'schema', detail: 'the connected prompt’s original text is missing, so its submit checks cannot be repeated', docs: [], replay };
  }
  if (skillsPending) return { ok: false, reason: 'schema', detail: 'a skill load has no committed snapshot, so its instructions and tool limits cannot be restored', docs: [], replay };
  if (replay.ended !== undefined) return { ok: true, kind: 'clean', replay };

  const lost = [...owned].filter(([id, revision]) => (revisions(id) ?? -1) < revision).map(([id]) => id);
  if (lost.length > 0) {
    return {
      ok: false,
      reason: 'write-lost',
      detail: `${listOf(lost, nameOf)} ${lost.length === 1 ? 'does' : 'do'} not hold a change the agent applied before the tab closed, so the save did not land`,
      docs: lost,
      replay,
    };
  }
  const moved = [...ownedOpen].filter(([id, revision]) => (revisions(id) ?? -1) > revision).map(([id]) => id);
  if (moved.length > 0) {
    return { ok: false, reason: 'revision-drift', detail: `${listOf(moved, nameOf)} changed after the agent last wrote ${moved.length === 1 ? 'it' : 'them'}`, docs: moved, replay };
  }

  if (pending !== undefined) {
    if (pending.tool.startsWith('mcp__')) {
      return {
        ok: false,
        reason: 'ask-back',
        detail: `the run stopped while ${pending.tool} was being called, and that server may already have acted, so it is not called again`,
        docs: [],
        replay,
      };
    }
    const behind = Object.entries(pending.expect).filter(([id, revision]) => (revisions(id) ?? -1) < revision).map(([id]) => id);
    if (behind.length > 0) {
      return { ok: false, reason: 'write-lost', detail: `${listOf(behind, nameOf)} ${behind.length === 1 ? 'is' : 'are'} older than the run left ${behind.length === 1 ? 'it' : 'them'}`, docs: behind, replay };
    }
    const ahead = Object.entries(pending.expect).filter(([id, revision]) => (revisions(id) ?? -1) > revision).map(([id]) => id);
    if (ahead.length > 0) {
      return {
        ok: false,
        reason: 'revision-drift',
        detail: `${listOf(ahead, nameOf)} changed since step ${pending.index + 1} (${pending.tool}) began, and the step may already have applied, so it is not run again`,
        docs: ahead,
        replay,
      };
    }
    if (view.structure !== undefined && view.structure() !== pending.structure) {
      return {
        ok: false,
        reason: 'revision-drift',
        detail: `the project’s structure changed since step ${pending.index + 1} (${pending.tool}) began, and the step may already have applied, so it is not run again`,
        docs: [],
        replay,
      };
    }
    return { ok: true, kind: 're-run', replay, rerun: { callId: pending.callId, index: pending.index, tool: pending.tool } };
  }

  if (replay.card === undefined && replay.wire === 'plan' && replay.compaction === undefined) {
    return { ok: false, reason: 'ask-back', detail: 'the run stopped before its plan reached a card, and there is no conversation to continue', docs: [], replay };
  }
  return { ok: true, kind: 'clean', replay };
}

// ---------------------------------------------------------------------------
// What a card about an interrupted run shows
// ---------------------------------------------------------------------------

const NO_SPEND: BudgetSpend = { modelCalls: 0, promptTokens: 0, completionTokens: 0, estimatedTokens: 0, steps: 0, activeMs: 0 };

export interface RunSummary {
  readonly intent: string;
  /** Steps applied so far, and the steps of the card the run was on (the applied count when it had none). */
  readonly applied: number;
  readonly total: number;
  readonly spend?: BudgetSpend;
  /** The spend a resumed turn's meter starts from: what was spent, and the model calls the stop lost counted as spent. */
  readonly restoredSpend: BudgetSpend;
  readonly reservedCalls: number;
  /** Whether Resume is offered. */
  readonly resumable: boolean;
  /** Why not, or what to know first, in a sentence. */
  readonly note?: string;
}

/** The numbers and the verdict the interrupted-run card shows, from the stored log. */
export function summarizeRun(rows: readonly unknown[], revisions: (docId: string) => number | undefined, view?: ResumeView): RunSummary | undefined {
  const verdict = planResume(rows, revisions, view);
  const replay = verdict.replay;
  if (replay === undefined) return undefined;
  const base = {
    intent: replay.intent,
    applied: replay.applied.length,
    total: Math.max(replay.card?.steps.length ?? 0, replay.applied.length),
    ...(replay.spend === undefined ? {} : { spend: replay.spend }),
    restoredSpend: { ...(replay.spend ?? NO_SPEND), modelCalls: (replay.spend?.modelCalls ?? 0) + replay.reservedCalls },
    reservedCalls: replay.reservedCalls + (replay.spend?.reservedChapterCalls ?? 0),
  };
  if (!verdict.ok) return { ...base, resumable: false, note: `${verdict.detail}.` };
  const stale = replay.card === undefined ? 0 : replay.card.revisions.filter((read, index) => read !== undefined && !(replay.card?.completed ?? []).includes(index) && Object.entries(read).some(([id, revision]) => revisions(id) !== revision)).length;
  return { ...base, resumable: true, ...(stale === 0 ? {} : { note: `${stale === 1 ? 'A draft is' : `${stale} drafts are`} out of date, and the card will say so.` }) };
}

/** The status a run record takes when its turn ends. A turn the writer cancelled or stopped is finished; one that stopped on a question is failed. */
export function statusOfTurn(status: TurnStatus): RunStatus {
  return status === 'failed' ? 'failed' : 'finished';
}

export function outcomeOfTurn(report: Pick<TurnReport, 'status' | 'stop'>): RunOutcome {
  return report.stop === undefined ? report.status : 'stopped';
}

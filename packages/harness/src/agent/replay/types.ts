/**
 * The replay contract — agent-harness §8.1: the modes, the target and the recording a replay reads, the request it is
 * given, the refusal that says plainly why it cannot run, and the result a caller reads back.
 *
 * `replay/recording.ts` reads a `ReplaySource` into calls and decisions, `replay/estimate.ts` prices them,
 * `replay/engine.ts` runs the three modes on a scratch copy and fills the result. `replay/replay.ts` re-exports these
 * names as the module's public ones.
 */

import type { ChatMessage, Gateway, ThinkingLevel } from '@caotang/gateway';
import type { ProjectState } from '@caotang/store';

import type { CardRecord, Decision, PendingCard, TurnReport } from '../events.js';
import type { HarnessOptions } from '../../runtime.js';
import type { ModelRequestRecord, ModelResponseRecord, TraceMessage, TraceRecord } from '../trace.js';

export type ReplayMode = 'call' | 'turn' | 'cassette';

/** Where a replay is sent: a saved profile, with the model and level the writer picked on it. */
export interface ReplayTarget {
  readonly profileId: string;
  readonly model?: string;
  readonly thinking?: ThinkingLevel;
}

/**
 * A recording to replay: one store's records, or the records of an imported file. `TraceStore` is one; `indexTrace` makes one of
 * a parsed file's records.
 */
export interface ReplaySource {
  records(turnId?: string): readonly TraceRecord[];
  message(id: string): TraceMessage | undefined;
}

/** Why a replay could not be offered, said plainly to the caller. */
export type ReplayRefusalCode = 'no-call' | 'no-intent' | 'no-snapshot' | 'no-target' | 'text-omitted' | 'no-schema' | 'withheld-text' | 'mid-session';

export class ReplayRefusal extends Error {
  constructor(readonly code: ReplayRefusalCode, message: string) {
    super(message);
    this.name = 'ReplayRefusal';
  }
}

/** One recorded request with the messages it sent and the reply it got. */
export interface RecordedCall {
  readonly request: ModelRequestRecord;
  readonly response?: ModelResponseRecord;
  readonly messages: readonly ChatMessage[];
}

/** One document's text as each side left it, for the side-by-side the dialog draws (§8.1). */
export interface DraftDiff {
  readonly docId: string;
  readonly title: string;
  /** `body` is the document's prose; `synopsis` is the binder's synopsis line. */
  readonly field: 'body' | 'synopsis';
  readonly original: string;
  readonly replay: string;
  readonly words: { readonly original: number; readonly replay: number };
}

/** A step as either side ran it. */
export interface StepDiff {
  readonly index: number;
  readonly original?: { readonly tool: string; readonly params: Readonly<Record<string, unknown>> };
  readonly replay?: { readonly tool: string; readonly params: Readonly<Record<string, unknown>> };
  /** The params that differ, by name, or `['tool']` when the step names another tool. */
  readonly changedParams: readonly string[];
}

export interface UsageSummary {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly modelCalls: number;
  readonly costUsd?: number;
}

/** What a replay ran into, named for the caller: a card it would not decide, an external step, a cassette that did not match. */
export interface ReplayStop {
  readonly reason: 'decision-mismatch' | 'external-tool' | 'cassette-miss';
  readonly detail: string;
}

export interface ReplayRequest {
  readonly mode: ReplayMode;
  readonly source: ReplaySource;
  /** The turn being replayed. */
  readonly turnId: string;
  /** Which request of the turn, for mode `call`. Absent: the turn's first. */
  readonly callIndex?: number;
  /** Where to replay; required for `call` and `turn`, absent for `cassette`, which answers from the recording. */
  readonly target?: ReplayTarget;
  /** The project as it was when the turn started; required for `turn` and `cassette`, which run on a copy of it. */
  readonly snapshot?: ProjectState;
  /**
   * The project as the writer has it now. Today's rules are resolved against it as well as against the snapshot, so a node moved under
   * a read-deny since the recording stays withheld; under rules, a call replay without it is refused.
   */
  readonly current?: ProjectState;
  /** The gateway the turn's calls go through, for `call` and `turn`. */
  readonly gateway?: Gateway;
  /**
   * Asked when a card cannot be decided from the recording: the new card's tools differ from the recorded one's, so nobody has
   * approved the like of it. Absent, such a card cancels the turn and the result says which card it was.
   */
  readonly decide?: (pending: PendingCard, recorded: CardRecord | undefined) => Promise<Decision>;
  readonly signal?: AbortSignal;
  /** Names the replay's own session and turn, so its ledger rows never fold into the original's. */
  readonly sessionId?: string;
  /** The most model calls the replayed turn may make, so the estimate's bound and the run's bound are the same number. */
  readonly maxModelCalls?: number;
  /**
   * The project's own rules (agent-harness §4), as the app passes them: a read-deny keeps its nodes out of the replay's requests too,
   * so a replay can never send text the writer withheld.
   */
  readonly rules?: HarnessOptions['rules'];
  readonly clock?: () => number;
}

export interface ReplayResult {
  readonly mode: ReplayMode;
  /** The replayed turn. Absent for mode `call`. */
  readonly report?: TurnReport;
  /** The target's answer, for mode `call`. */
  readonly reply?: { readonly content: string; readonly toolCalls?: readonly unknown[] };
  readonly steps: readonly StepDiff[];
  readonly usage: { readonly original: UsageSummary; readonly replay: UsageSummary };
  /** The texts that differ between the project the turn started on and the one the replay left, for `turn` and `cassette`. */
  readonly drafts: readonly DraftDiff[];
  /** The scratch project's bytes after the replay, for `turn` and `cassette`: what "Use this version" would stage. */
  readonly projectBytes?: string;
  readonly stoppedAt?: ReplayStop;
}

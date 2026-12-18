/**
 * The task list's data shapes and the keys its fold builds: TaskList and its items, the Track the fold remembers,
 * the item keys and plan call root, and the first-sentence helper a refusal's reason uses.
 */

import { DEFAULT_MAX_MODEL_CALLS, type TurnPhase } from '../events.js';
import type { MessageRef } from '@caotang/i18n';
import type { StatusState } from '../cards.js';

/** A line terminator: none can stand in a name the parsers below accept (the `.` of the patterns they replace). */
export const LINE_BREAK = /[\n\r\u2028\u2029]/;

/* ------------------------------------------------------------------ *
 * The list
 * ------------------------------------------------------------------ */

export type TaskState = 'pending' | 'waiting' | 'in_progress' | 'done' | 'skipped' | 'failed';

export interface TaskItem {
  /** Stable within a turn: `${seq}:${origin}` for a plan step, `reads:${round}` for a round of reads, `plan` for the planner row. */
  readonly key: string;
  /** The imperative line, e.g. "Draft “The Landing”". */
  readonly content: string;
  /** The present-tense line the header shows while the item runs, e.g. "Drafting “The Landing”". */
  readonly activeForm: string;
  /** I7: the item's two lines as message references; absent only on a caller-made list the fold did not build. */
  readonly contentRef?: MessageRef;
  readonly activeFormRef?: MessageRef;
  readonly state: TaskState;
  readonly tool?: string;
  /** The status card's call id, once the item has run. Links the item to its card. */
  readonly callId?: string;
  /** The first sentence of the refusal, for a failed item. */
  readonly reason?: string;
}

/** What the fold remembers between events. Part of the value so the reducer stays a pure function of the list and the event. */
export interface Track {
  /** The groups opened so far: a plan card, a one-step confirm card or a single call each open one. */
  readonly groups: number;
  /** The planner rounds started so far; a round's reads are one item. */
  readonly round: number;
  /** The plan card the turn is deciding or running. A later plan card appends its steps; the same card shown again re-derives them. */
  readonly plan: { readonly seq: number; readonly root: string; readonly approved: boolean } | null;
  /** The cards that appeared waiting for a decision since the last plan event: the ids the next card's steps own. */
  readonly fresh: readonly { readonly id: string; readonly tool: string }[];
  /** Which item each status card belongs to. */
  readonly owner: Readonly<Record<string, string>>;
  readonly calls: Readonly<Record<string, StatusState>>;
  /** The scene whose draft is streaming, before its card is shown. */
  readonly drafting: string | null;
  /** The card waiting for the writer, if any. */
  readonly awaiting: {
    readonly kind: 'plan' | 'confirm';
    readonly steps: number;
    readonly content: string;
    readonly contentRef?: MessageRef;
  } | null;
}

export interface TaskList {
  readonly turnId: string;
  readonly items: readonly TaskItem[];
  readonly modelCalls: { readonly used: number; readonly limit: number };
  readonly phase: TurnPhase | 'idle';
  readonly track: Track;
}

export function emptyTaskList(turnId: string, limit: number = DEFAULT_MAX_MODEL_CALLS): TaskList {
  return {
    turnId,
    items: [],
    modelCalls: { used: 0, limit },
    phase: 'idle',
    track: { groups: 0, round: 0, plan: null, fresh: [], owner: {}, calls: {}, drafting: null, awaiting: null },
  };
}

/** The first sentence of a refusal: what the item shows as its reason. */
export function firstSentence(text: string): string {
  const line = text.trim().split('\n')[0] ?? '';
  const match = /^.*?[.!?](?=\s|$)/.exec(line);
  return (match?.[0] ?? line).trim();
}

export const PLAN_KEY = 'plan';
export const READ_CALL = /:r\d+(?:\.confirm)?$/;

/**
 * The call id a plan's step ids are built from: the id less its trailing `.<step>` and any `.retry<n>` before it, or undefined when it
 * has no step suffix. Read from the end in one pass, because a pattern with a repeated retry group backtracks quadratically.
 */
export function planCallRoot(id: string): string | undefined {
  const digitsBefore = (end: number): number => {
    let start = end;
    while (start > 0 && id.charCodeAt(start - 1) >= 48 && id.charCodeAt(start - 1) <= 57) start--;
    return start;
  };
  const step = digitsBefore(id.length);
  if (step === id.length || step === 0 || id[step - 1] !== '.') return undefined;
  let end = step - 1;
  for (;;) {
    const digits = digitsBefore(end);
    if (digits === end || digits < 6 || id.slice(digits - 6, digits) !== '.retry') break;
    end = digits - 6;
  }
  const root = id.slice(0, end);
  return LINE_BREAK.test(root) ? undefined : root;
}

export function isSettled(phase: TurnPhase | 'idle'): boolean {
  return phase === 'done' || phase === 'failed' || phase === 'cancelled';
}

export const stepKey = (seq: number, origin: number): string => `${seq}:${origin}`;
export const groupOf = (key: string): string => (key.includes(':') ? key.slice(0, key.indexOf(':')) : key);

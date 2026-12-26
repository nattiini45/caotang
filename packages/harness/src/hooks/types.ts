/**
 * The hook contract — [hooks.md](../../../docs/architecture/hooks.md): what a hook is given, what a check may answer, and what one run
 * records. The runner (`hooks.ts`), the pure checks (`hooks/checks.ts`) and the prose reader (`hooks/prose.ts`) all read these shapes.
 */

import type { HookEvent, ProjectHook } from '@caotang/bus';
import type { ProjectState } from '@caotang/store';

import type { ToolMetadata } from '../metadata.js';
import type { CallParams } from '../types.js';

/** A hook as the project stores it (`agent.hooks`). */
export type HookSpec = ProjectHook;

/** A check that takes longer than this is reported, since a synchronous check cannot be pre-empted (hooks.md §3). */
export const HOOK_SLOW_MS = 2000;
/** The most text one check reads. A longer text is not checked, and the hook warns that it was not. */
export const HOOK_TEXT_CAP = 2_000_000;

export type HookDecision =
  | { readonly action: 'allow' }
  | { readonly action: 'warn'; readonly reason: string }
  | { readonly action: 'block'; readonly reason: string }
  /** `tool.after` only: text for the model, shown to it inside an untrusted envelope. */
  | { readonly action: 'context'; readonly text: string };

/** One hook's run on one call. */
export interface HookRun {
  readonly hookId: string;
  readonly name: string;
  readonly event: HookEvent;
  readonly tool: string;
  readonly callId?: string;
  readonly decision: HookDecision;
  /** How long the check took, in milliseconds on the runner's clock. */
  readonly ms: number;
  /** The check threw: the decision is then a warning (or a block under `failClosed`), and this says why. */
  readonly failed?: string;
  /**
   * What the check had to add for the writer, such as a coherence check's finding lines. It is never part of `decision.reason`, so a
   * refusal on a plan card or handed to the model carries counts and titles only (hooks.md §5); the compile dialog shows it in the
   * writer's own export refusal.
   */
  readonly detail?: string;
}

/** What a hook sees: the call's name and params, the text it would write, and the nodes it touches. Never a key or a token. */
export interface HookInput {
  readonly event: HookEvent;
  readonly issuedBy?: 'agent' | 'user';
  readonly text?: string;
  readonly turnId?: string;
  readonly tool: string;
  readonly callId?: string;
  readonly params: CallParams;
  /** What the agent loop staged for a model-backed call: the draft the call would write. */
  readonly proposal?: unknown;
  /** The binder nodes the call touches: its targets before it runs, the nodes it changed after. */
  readonly affected: readonly string[];
  /** Set by a caller that knows whether the call writes, as it does for an external tool (its server's risk). Otherwise the tool's metadata says. */
  readonly write?: boolean;
  /** Set for `provider.before`: the profile a provider call is about to go to, as the gateway resolved it. Never its key or the text. */
  readonly provider?: { readonly preset?: string; readonly product?: string; readonly local: boolean };
}

export interface HookDeps {
  readonly state: ProjectState;
  /** The clock `ms` is read from. Default: `performance.now`. */
  readonly now?: () => number;
  /** Metadata beyond the first-load table, for a host-only row the harness joined. */
  readonly metadata?: (tool: string) => ToolMetadata | undefined;
  /** The binder nodes a read-deny keeps from `tool`: a check reads no text of theirs. */
  readonly withheld?: (tool: string) => ReadonlySet<string>;
}

export interface HookRunner {
  /** The `tool.before` hooks for a call that has not run, with no effect and no wait: the plan card's check (hooks.md §3). */
  preflight(input: HookInput & { readonly event: 'tool.before' | 'export.before' }): readonly HookRun[];
  /** The hooks for `input.event`, at the moment the call runs or has run. Synchronous in this build: every handler is. */
  run(input: HookInput): readonly HookRun[];
}

/** The hooks, as a list or as a function read at each call so a change applies to the next one. */
export type HookSource = readonly HookSpec[] | (() => readonly HookSpec[] | undefined);

/**
 * Where the three call paths ask the writer's hooks (hooks.md): `before` a call runs, `after` it returned, and what each run said,
 * kept per turn for the loop to drain (`take`). A hook only ever refuses, warns or notes, and it runs after the gate.
 */

import { ok, textDigest, type CommandError, type HookNote } from '@caotang/bus';
import type { ProjectState } from '@caotang/store';

import { blockOf, exportHookNodes, hookLabel, type HookInput, type HookRun, type HookRunner } from '../hooks.js';
import type { ToolMetadata } from '../metadata.js';
import type { CallTargets } from '../rules.js';
import type { CallParams, ToolOutcome } from '../types.js';
import { canonicalJson } from '../util.js';
import { hookBlocked } from './gate.js';

/** The most hook notes one result carries, and the longest one. */
const HOOK_NOTES_MAX = 5;
const HOOK_NOTE_MAX = 1500;

/** The note a hook's run adds for the model: what a `tool.before` hook warned about, and what a `tool.after` hook reported. */
export function noteOf(run: HookRun): HookNote[] {
  const hook = hookLabel(run.name);
  if (run.decision.action === 'context') return [{ hook, text: run.decision.text.slice(0, HOOK_NOTE_MAX) }];
  if (run.decision.action === 'warn' && run.event === 'tool.before') return [{ hook, text: run.decision.reason.slice(0, HOOK_NOTE_MAX) }];
  return [];
}

export const notesOf = (runs: readonly HookRun[]): HookNote[] => runs.flatMap(noteOf);

export function withNotes(outcome: ToolOutcome, notes: readonly HookNote[]): ToolOutcome {
  if (!outcome.ok || notes.length === 0) return outcome;
  return ok({ ...outcome.value, hookNotes: [...(outcome.value.hookNotes ?? []), ...notes].slice(0, HOOK_NOTES_MAX) });
}

/** A call as the `tool.before` hooks see it. */
export interface BeforeCall {
  readonly name: string;
  readonly callId?: string;
  readonly params: CallParams;
  readonly proposal?: unknown;
  readonly write?: boolean;
}

export interface Hooked {
  readonly runs: readonly HookRun[];
  readonly error?: CommandError;
}

export interface HookBridge {
  /**
   * The `tool.before` hooks for a call that has not run. `preflight` is the plan card's check (no effect, nothing awaited); a call that
   * runs asks the hooks again, against the project as it stands then. A block is a refusal the model and the card read as `hook_blocked`.
   */
  before(call: BeforeCall, meta: ToolMetadata | undefined, turnId: string | undefined, phase: 'preflight' | 'run', record?: boolean): Hooked;
  /** The `tool.after` hooks for a call that returned: its result, with what they reported added for the model. */
  after(call: { readonly name: string; readonly callId: string; readonly params: CallParams; readonly proposal?: unknown }, turnId: string, outcome: ToolOutcome): ToolOutcome;
  /** Keeps what the hooks said on a turn. The same hook saying the same thing about the same call is kept once. */
  record(turnId: string | undefined, runs: readonly HookRun[], params: CallParams): void;
  lifecycle(input: HookInput & { readonly turnId: string }): readonly HookRun[];
  take(turnId: string): readonly HookRun[];
  forget(turnId: string): void;
}

export interface HookBridgeDeps {
  readonly hooks: HookRunner | undefined;
  readonly state: ProjectState;
  readonly targetsOf: (meta: ToolMetadata, params: CallParams) => CallTargets | undefined;
  /** The metadata of a registry entry: a call's after-hooks read the nodes it read through it. */
  readonly entryMeta: (tool: string) => ToolMetadata | undefined;
}

export function createHookBridge({ hooks, state, targetsOf, entryMeta }: HookBridgeDeps): HookBridge {
  const hookRuns = new Map<string, HookRun[]>();
  const hookSeen = new Map<string, Set<string>>();

  const record: HookBridge['record'] = (turnId, runs, params) => {
    if (turnId === undefined) return;
    for (const run of runs) {
      if (run.decision.action === 'allow') continue;
      const said = run.decision.action === 'context' ? run.decision.text : run.decision.reason;
      const key = `${run.event}|${run.hookId}|${run.tool}|${run.decision.action}|${textDigest(said)}|${textDigest(canonicalJson(params))}`;
      const seen = hookSeen.get(turnId) ?? new Set<string>();
      if (seen.has(key)) continue;
      seen.add(key);
      hookSeen.set(turnId, seen);
      hookRuns.set(turnId, [...(hookRuns.get(turnId) ?? []), run]);
    }
  };

  return {
    record,
    before: (call, meta, turnId, phase, recordRuns = true) => {
      if (hooks === undefined) return { runs: [] };
      const ask = (input: HookInput & { readonly event: 'tool.before' | 'export.before' }) => (phase === 'preflight' ? hooks.preflight(input) : hooks.run(input));
      const targets = meta === undefined ? undefined : targetsOf(meta, call.params);
      const input = {
        event: 'tool.before' as const,
        ...(turnId === undefined ? {} : { turnId }),
        tool: call.name,
        ...(call.callId === undefined ? {} : { callId: call.callId }),
        params: call.params,
        ...(call.proposal === undefined ? {} : { proposal: call.proposal }),
        ...(call.write === undefined ? {} : { write: call.write }),
        affected: targets === undefined ? [] : [...targets.writes, ...targets.reads],
      };
      const runs = [...ask(input)];
      if (call.name === 'export.compile' && blockOf(runs) === undefined) {
        runs.push(...ask({ ...input, event: 'export.before', affected: exportHookNodes(state, call.params) }));
      }
      const blocked = blockOf(runs);
      if (recordRuns || blocked !== undefined) record(turnId, runs, call.params);
      return blocked === undefined ? { runs } : { runs, error: hookBlocked(blocked, call.name) };
    },
    after: (call, turnId, outcome) => {
      if (hooks === undefined || !outcome.ok) return outcome;
      // The nodes the call changed; for a read, which changes none, the nodes it read.
      const changed = outcome.value.affected.map((node) => node.nodeId);
      const meta = entryMeta(call.name);
      const targets = meta === undefined ? undefined : targetsOf(meta, call.params);
      const runs = [...hooks.run({
        event: 'tool.after',
        turnId,
        tool: call.name,
        callId: call.callId,
        params: call.params,
        ...(call.proposal === undefined ? {} : { proposal: call.proposal }),
        affected: changed.length > 0 ? changed : [...(targets?.reads ?? [])],
      })];
      if (call.name === 'export.compile') runs.push(...hooks.run({
        event: 'export.after', turnId, tool: call.name, callId: call.callId, params: call.params, affected: exportHookNodes(state, call.params),
      }));
      record(turnId, runs, call.params);
      return withNotes(outcome, notesOf(runs));
    },
    lifecycle: (input) => {
      const runs = hooks?.run(input) ?? [];
      record(input.turnId, runs, input.params);
      return runs;
    },
    take: (turnId) => {
      const runs = hookRuns.get(turnId) ?? [];
      hookRuns.delete(turnId);
      return runs;
    },
    forget: (turnId) => {
      hookRuns.delete(turnId);
      hookSeen.delete(turnId);
    },
  };
}

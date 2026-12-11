/**
 * The tool-level gate (runtime.ts, "Two gates") and the refusals the runtime makes on its own account. Pure: every answer here is
 * read from the row's metadata and the turn.
 */

import type { CommandError, PermissionContext } from '@caotang/bus';

import { invalidParams, refusal } from '../errors.js';
import { blockWords, hookLabel, type blockOf } from '../hooks.js';
import type { ToolMetadata, ToolRisk } from '../metadata.js';
import type { CallParams, MacroEntry, NativeEntry, PortEntry, PreparedCall, ToolCall, TurnContext } from '../types.js';
import { canonicalJson } from '../util.js';

/** A call that passed its checks: its row, its params, and for a native tool the commands it will dispatch, already validated. */
export interface Prepared {
  readonly entry: NativeEntry | PortEntry | MacroEntry;
  readonly params: CallParams;
  readonly prepared?: PreparedCall;
}

/** What makes two calls under one id the same call. The staged proposal is part of it: a replay with a different draft is a different call. */
export const fingerprintOf = (call: ToolCall): string => canonicalJson({ name: call.name, params: call.params, proposal: call.proposal ?? null });

/**
 * The approvals a turn carries, as the gate may read them.
 *
 * `TurnContext.permission` is supplied by the app, which is where a plan card and a
 * confirm dialog report to. A call from an external caller (`source: 'mcp'`) never
 * carries one of those approvals: the external host has no path to Caotang's plan
 * card, so an approval claimed on the wire would be an approval nobody gave. Such a
 * call is gated as if it had none, and a write-confirm tool it names is refused.
 */
export function grantedBy(turn: TurnContext | undefined): PermissionContext | undefined {
  // An undo replay has no turn, and carries no approval: its inverses are user gestures.
  if (turn === undefined || turn.source === 'mcp') return undefined;
  return turn.permission;
}

/** Whether the writer approved this call: the plan it is a step of, or its one-step card. */
export function approved(turn: TurnContext): boolean {
  const given = grantedBy(turn);
  return given?.approvedPlan === true || given?.confirmed === true;
}

/**
 * The turn with only its one-step confirmation. An external call is confirmed per call (extensibility §4 rule 2): a
 * plan's approval covers the plan's own steps, and an external tool is not one of them, so `approvedPlan` never reaches
 * the bus for it. Only a one-step card's `confirmed` does.
 */
export function confirmedOnly(turn: TurnContext): TurnContext {
  const { permission, ...rest } = turn;
  return permission?.confirmed === true ? { ...rest, permission: { confirmed: true } } : rest;
}

/**
 * The id an external turn is held under. It is prefixed, so an id an external caller shares with a
 * native turn cannot reach that turn's replay cache, its idempotency record or its undo group
 * (command-bus §5, §6). An external write would otherwise join the native turn's group, and undoing
 * that turn would revert it.
 */
export function externalTurnId(turnId: string): string {
  return `mcp:${turnId}`;
}

/** The turn a call runs under: an external caller's turn is its own, and a native turn is used as given. */
export function scopeTurn(turn: TurnContext): TurnContext {
  return turn.source === 'mcp' ? { ...turn, turnId: externalTurnId(turn.turnId) } : turn;
}

export function identityRefusal(call: { readonly callId?: unknown }, turn: TurnContext): CommandError | undefined {
  if (typeof turn.turnId !== 'string' || turn.turnId.trim() === '') {
    return invalidParams('turnId is required: a call belongs to a turn, and the turn is what groups its undo', 'pass the id of the turn this call belongs to');
  }
  if (typeof call.callId !== 'string' || call.callId.trim() === '') {
    return invalidParams('callId is required: it names this call for a replay within the turn', 'pass a callId unique to this call within the turn');
  }
  if (turn.source !== undefined && turn.source !== 'native' && turn.source !== 'mcp') {
    return invalidParams(`source must be "native" or "mcp", got ${JSON.stringify(turn.source)}`, 'pass source as native, or omit it');
  }
  return undefined;
}

/**
 * The refusal for an async port called synchronously. It awaits a model, so it runs only after its plan is approved, and a
 * caller that cannot wait is told to put it in a plan rather than to resend it. Nothing ran.
 */
export function asyncOnly(name: string): CommandError {
  return refusal('invalid-params', `"${name}" awaits a model, so it runs only as a step of a plan the writer approves. Nothing was run.`, {
    target: name,
    correctiveHint: 'include it as a step of a plan, and wait for the writer to approve the plan card',
  });
}

export function notAsyncTool(name: string): CommandError {
  return invalidParams(`"${name}" is not an async tool, so it is called with call, not callAsync`, 'call it through call()', 'name');
}

export function externalAsyncWrite(name: string): CommandError {
  return refusal('permission-denied', `"${name}" is an async write tool, and an external caller may not run it. Nothing was run.`, { target: name });
}

export function replayMismatch(call: ToolCall, turnId: string): CommandError {
  return refusal(
    'internal',
    `callId "${call.callId}" in turn "${turnId}" was already used by a different call, so "${call.name}" was not run and nothing was written.`,
    {
      target: call.name,
      correctiveHint: 'give this call its own callId — one id names one call; reusing an id would either repeat a write or silently drop this one',
    },
  );
}

export function externalPlanRefusal(turn: TurnContext): CommandError {
  return refusal(
    'permission-denied',
    `a plan from an external caller (turn "${turn.turnId}") cannot run: a plan runs only after the user approves its card in Caotang. Nothing was written.`,
    {
      risk: 'write-confirm',
      correctiveHint:
        'a plan runs only after the user approves it in Caotang, so do not resend it from outside. An external caller can send single read calls, and auto-applied writes such as meta.set once the user has turned on external writes for this project',
    },
  );
}

/** The refusal for a call to an external tool that `callExternal` will not make for this turn: one from outside, or a delegated agent's. */
export function externalToolRefusal(name: string, turn: TurnContext): CommandError | undefined {
  if (turn.source === 'mcp') {
    return refusal('permission-denied', `"${name}" is an external tool, and an external caller may not reach another server through Caotang. Nothing was called.`, {
      target: name,
      correctiveHint: 'ask the user to run this tool from Caotang; do not retry it from outside',
    });
  }
  if (turn.agentPath !== undefined) {
    return refusal('permission-denied', `"${name}" is an external tool, and a delegated agent can only read the project with the registry's read tools. Nothing was called.`, {
      target: name,
      correctiveHint: 'return what you need from the external tool as a note for the parent agent, which may call it itself',
    });
  }
  return undefined;
}

function delegatedWriteRefusal(meta: ToolMetadata): CommandError {
  return refusal('permission-denied', `"${meta.name}" is not a read, and a delegated agent can only read; return the change as a proposed step`, {
    target: meta.name,
    correctiveHint: 'name the change in your result as a proposed step; the parent agent decides whether it goes into a plan the writer approves',
  });
}

/** A refusal for a write-confirm tool that a plan or a confirmation would have run. Phrased the way the bus phrases its own. */
function confirmRefusal(meta: ToolMetadata): CommandError {
  return refusal(
    'permission-denied',
    `"${meta.name}" is a write-confirm tool, so it may run only inside an approved plan or behind a one-step confirm card. The harness refused it; nothing was written.`,
    {
      risk: 'write-confirm',
      correctiveHint:
        'emit it as a plan step and wait for the user to approve the plan card, or send it alone once the user has confirmed it — do not retry it as a bare call',
      target: meta.name,
    },
  );
}

/**
 * The refusal for a write-confirm tool an external caller sent. No approval reaches an external
 * caller in this build, so the corrective path is the user: a plan or a card is not one the caller can raise.
 */
function externalConfirmRefusal(meta: ToolMetadata): CommandError {
  return refusal(
    'permission-denied',
    `"${meta.name}" is a write-confirm tool, and this call came from an external caller. Only the user can approve it, inside Caotang, and no approval reaches an external caller in this build. The harness refused it; nothing was written.`,
    {
      risk: 'write-confirm',
      correctiveHint: `the user must run "${meta.name}" from Caotang, because no approval reaches an external caller in this build. Nothing was written, so do not retry it from outside Caotang: report to the user what you wanted it to do`,
      target: meta.name,
    },
  );
}

/** The refusal for a write-auto tool an external caller sent to a project that has not opened external writes. */
function externalWriteRefusal(meta: ToolMetadata): CommandError {
  return refusal(
    'permission-denied',
    `"${meta.name}" is a write-auto tool, and external writes are off for this project, so an external caller may not change it. The harness refused it; nothing was written.`,
    {
      risk: 'write-auto',
      correctiveHint:
        'do not retry it: the user must turn on external writes for this project in Caotang. Until then, read the project and tell the user what you would have changed',
      target: meta.name,
    },
  );
}

type Grant = (meta: ToolMetadata, turn: TurnContext, externalWrites: boolean) => CommandError | undefined;

/**
 * The tool-level gate by risk. A read needs nothing. A write-auto tool needs no approval, but an external caller may run one only
 * where the project has opted in. A write-confirm tool needs an approval the app gave, which an external caller never holds.
 */
const GRANTS: Readonly<Record<ToolRisk, Grant>> = {
  read: () => undefined,
  'write-auto': (meta, turn, externalWrites) => (turn.source === 'mcp' && !externalWrites ? externalWriteRefusal(meta) : undefined),
  'write-confirm': (meta, turn) => (approved(turn) ? undefined : turn.source === 'mcp' ? externalConfirmRefusal(meta) : confirmRefusal(meta)),
  meta: (meta) => refusal('permission-denied', `"${meta.name}" is not a tool an agent may call directly`, { target: meta.name }),
};

/** The gate's refusal of a call, applied once before any command of it runs, or undefined when the call may run. */
export function toolGrant(meta: ToolMetadata, turn: TurnContext, externalWrites: boolean): CommandError | undefined {
  // A delegated agent only reads (agent-harness §2, "Delegate"). The runner never offers it anything else; this is the backstop, and it
  // answers before the approvals, because a delegated agent holds none.
  if (meta.risk !== 'read' && turn.agentPath !== undefined) return delegatedWriteRefusal(meta);
  return GRANTS[meta.risk](meta, turn, externalWrites);
}

export function hookBlocked(run: NonNullable<ReturnType<typeof blockOf>>, tool: string, afterHook = false): CommandError {
  return refusal('permission-denied', `${blockWords(run, tool)} ${afterHook ? 'The original tool did not run.' : 'Nothing was run.'}`, {
    target: tool,
    correctiveHint: 'change the step so the hook passes, or tell the writer which hook is in the way; only the writer can change a hook',
    details: { askBackCode: 'hook_blocked', hook: { id: run.hookId, name: hookLabel(run.name) } },
  });
}

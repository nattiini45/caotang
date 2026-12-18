/**
 * The confirmation round trip and the calls that do not need one. A read and an auto-applied write run as an external
 * caller (`runDirect`); a keyed write-auto call runs once per key (`runKeyed`); a write-confirm tool runs through the
 * round trip of `confirm.ts`, and only after the user accepted it (`confirmRound`, `runConfirmed`). Every refusal is
 * returned as a tool result with `isError` set, so a model reads it the way it reads any other harness refusal.
 */

import { randomUUID } from 'node:crypto';

import type { CommandError } from '@caotang/bus';
import { newId } from '@caotang/ids';
import type { ToolListing } from '@caotang/harness';
import type {
  CallToolResult,
  ClientCapabilities,
  InputRequiredResult,
  McpServer,
  RequestStateCodec,
  ServerContext,
} from '@modelcontextprotocol/server';
import { CLIENT_CAPABILITIES_META_KEY, inputRequired, inputResponse } from '@modelcontextprotocol/server';

import {
  argsDigest,
  codexEntryNameOf,
  CONFIRM_KEY,
  CONFIRMATION_SCHEMA,
  confirmationMessage,
  confirmationSummary,
  ROUND_TTL_SECONDS,
  stepConfirmationRound,
  titleOfNode,
  type ConfirmLedger,
  type RoundState,
} from '../confirm.js';
import type { ReplayAnswer } from '../replay.js';
import type { ConfirmationRound, ProjectSession } from '../session.js';
import { failed, notWritten, reason, refusal, toCallResult } from './result.js';
import type { Structured, ToolRuntime } from './runtime.js';

/** The deadline, in whole seconds, that a confirmation question names on a connection with a deadline; none on the stateless path. */
export function waitSecondsOf(roundWaitMs: number | undefined): number | undefined {
  return roundWaitMs === undefined ? undefined : Math.ceil(roundWaitMs / 1000);
}

/**
 * The capabilities the connected client declared for this request. On the 2026-07-28
 * revision they ride the request's own `_meta` envelope, which is the view the SDK's input
 * gate reads. The deprecated accessor is filled from that envelope only on the HTTP entry,
 * so a stdio connection has no other copy of them. On a 2025-era connection there is no
 * envelope, and the accessor holds what `initialize` declared on that connection's server
 * (over HTTP, the connection is one `legacy-sessions.ts` keeps for its session id).
 */
function declaredCapabilities(server: McpServer, ctx: ServerContext): ClientCapabilities | undefined {
  const envelope = ctx.mcpReq.envelope as Readonly<Record<string, unknown>> | undefined;
  return (envelope?.[CLIENT_CAPABILITIES_META_KEY] as ClientCapabilities | undefined) ?? server.server.getClientCapabilities();
}

/** Whether the declared capabilities allow the form a confirmation asks for: an elicitation with a form, or one that names no mode, which means a form. */
function canAnswerForm(capabilities: ClientCapabilities | undefined): boolean {
  const elicitation = capabilities?.elicitation;
  if (elicitation === undefined) return false;
  return elicitation.form !== undefined || Object.keys(elicitation).length === 0;
}

/**
 * The turn and call an external request is held under. A new pair per request: the
 * server keeps no session, so a request is its own turn, and a confirmation carries
 * its pair through the round trip in the sealed state. A retry is told apart from a
 * second call only by the key the caller sends, which `runKeyed` answers from the
 * replay cache; the pair stays fresh, because the bus's cache ends with the request.
 */
function newTurnId(): string {
  return newId('cmd');
}

export async function runDirect(runtime: ToolRuntime, name: string, params: Structured): Promise<ReplayAnswer> {
  const turnId = newTurnId();
  const callId = newId('cmd');
  try {
    // The empty-project note is the harness's own, chosen for the caller's write mode (harness tools/reads.ts), so it is not rewritten here.
    const outcome = await runtime.session.callDirect(name, callId, params, turnId);
    // A refusal wrote nothing, so a repeat of the call may run again. Any other settle is kept: the change was made.
    return { result: toCallResult(outcome), retryable: !outcome.ok };
  } catch (error) {
    // A throw after the change was made in memory (a save that failed) is kept too, since running it again would write twice.
    return { result: failed(name, error, runtime.session), retryable: false };
  }
}

/**
 * A write-auto call that carries an idempotency key. The first call under a key runs, and its answer's promise is stored before the
 * save is awaited, so a retry that arrives while the write is still being saved gets the same answer and writes nothing. The same
 * key with another tool or other arguments is refused, naming both calls, and writes nothing: the second write is never silently swallowed.
 */
export async function runKeyed(runtime: ToolRuntime, key: string, name: string, params: Structured): Promise<CallToolResult> {
  const now = Date.now();
  const digest = argsDigest(name, params);
  const earlier = runtime.replay.recall(key, now);
  if (earlier !== undefined) {
    if (earlier.tool === name && earlier.digest === digest) return (await earlier.answer).result;
    const how = earlier.tool === name ? 'with other arguments' : 'for another tool';
    return refusal({
      code: 'invalid-params',
      message: `The idempotency key ${JSON.stringify(key)} already identifies a call to "${earlier.tool}", and this is a call to "${name}" ${how}. Nothing was written.`,
      correctiveHint: 'send a new key for a new call, and the same key only to repeat the same call',
      target: name,
    });
  }
  const answer = runDirect(runtime, name, params);
  runtime.replay.remember(key, { tool: name, digest, answer }, now);
  return (await answer).result;
}

/**
 * Runs an accepted write and resolves to what the caller is told. The harness applies the change
 * synchronously when this is called, and only the save is awaited, so the ledger can hold the answer
 * as soon as the call returns.
 */
async function applyConfirmed(runtime: ToolRuntime, name: string, bound: RoundState, params: Structured): Promise<CallToolResult> {
  try {
    return toCallResult(await runtime.session.callConfirmed(name, bound.callId, params, bound.turnId));
  } catch (error) {
    return failed(name, error, runtime.session);
  }
}

/** The confirmation machinery a round needs, and nothing of the project: the sealed state's codec and the replay ledger. */
export interface RoundRuntime {
  readonly codec: RequestStateCodec<RoundState>;
  readonly ledger: ConfirmLedger;
}

/** What one write-confirm call supplies to its rounds: the checks before the question, the question, and the write after a yes. */
export interface ConfirmHooks {
  readonly name: string;
  readonly params: Structured;
  /** Where the change can be made when this host cannot be asked, in place of "inside Caotang". */
  readonly elsewhere?: string;
  /** Checks that await, run before the ledger is read. A result stops the call with it; nothing is asked. */
  prepare(): Promise<CallToolResult | undefined>;
  /** The refusal the accept would return, found with no effect, or `undefined` when the call would be accepted. Synchronous, so nothing awaits between the ledger read and the write. */
  check(round: ConfirmationRound): CommandError | undefined;
  /**
   * Drops what `check` held for a round that ends with no accept (nothing asked, declined, cancelled, or the host cannot be asked).
   * An accept drops it by running.
   */
  release?(callId: string): void;
  /** The change, in words, for the question. */
  summary(): string;
  /** Runs an accepted call and resolves to what the caller is told. It starts its write before it returns its promise. */
  apply(bound: RoundState): Promise<CallToolResult>;
}

/** One write-confirm call, across its rounds. See confirm.ts for why each step is needed. */
export async function confirmRound(
  server: McpServer,
  ctx: ServerContext,
  runtime: RoundRuntime,
  hooks: ConfirmHooks,
  waitSeconds: number | undefined,
): Promise<CallToolResult | InputRequiredResult> {
  const { name, params } = hooks;
  const digest = argsDigest(name, params);
  const round = ctx.mcpReq.requestState<RoundState>();
  const reply = inputResponse(ctx.mcpReq.inputResponses, CONFIRM_KEY);
  const asked = round !== undefined && round.tool === name && round.digest === digest
    ? stepConfirmationRound({ kind: 'unasked' }, { type: 'ask', round })
    : { kind: 'unasked' as const };
  const decision = stepConfirmationRound(asked, { type: 'answer', reply });
  const bound = decision.kind === 'unasked' ? undefined : decision.round;

  // This await comes before the ledger is read, not after it: of two accepts of one round, the second must find the first's answer in
  // the ledger with nothing awaited between that read and the write.
  // The pair of this round: an earlier round's when the state carries one, else new. Fixed before the first check so what a check holds
  // for the accept is keyed by the round, not by the arguments, which two requests may share.
  const turnId = bound?.turnId ?? newTurnId();
  const callId = bound?.callId ?? newId('cmd');
  const release = (): void => hooks.release?.(callId);

  const stopped = await hooks.prepare();
  if (stopped !== undefined) {
    release();
    return stopped;
  }

  // A replay of an accepted retry is answered first, from the ledger. The first accept has already changed the project, so the same
  // arguments may no longer check against it (a codex create whose name the first accept took), and a refusal here would tell the agent
  // to rename and create again. The replay gets the first answer, and writes nothing.
  if (decision.kind === 'accepted') {
    const replay = runtime.ledger.recall(decision.round.nonce, Date.now());
    if (replay !== undefined) {
      release();
      return replay;
    }
  }

  // The arguments are checked before the host is asked. A dialog that asks for a change which the accept would refuse misleads the
  // person, so the refusal the accept would return comes back now: nothing is asked, and nothing is written.
  const invalid = hooks.check({ callId, accepted: bound !== undefined });
  if (invalid !== undefined) {
    release();
    return refusal(invalid);
  }
  const declared = declaredCapabilities(server, ctx);
  if (!canAnswerForm(declared)) {
    release();
    // Undefined means this request shows no capabilities at all: a request with no session id, on the stateless leg, which
    // never saw an `initialize`. A 2025-era connection that did see one keeps its capabilities on its own server (see
    // legacy-sessions.ts), so this is not a host that declared nothing. The refusal names the two routes that can ask:
    // initialize over this endpoint and keep the session id it returns, or the same server over stdio.
    const unseen = declared === undefined;
    const why = unseen
      ? 'this request shows no session, so Caotang cannot see the capabilities the client declared, and cannot ask you'
      : 'this client did not declare elicitation support, so Caotang cannot ask you';
    return refusal({
      code: 'permission-denied',
      message: `"${name}" needs your confirmation, and ${why}. Nothing was written.`,
      correctiveHint: unseen
        ? `to confirm writes from this host, send initialize over this endpoint and make the call on the Mcp-Session-Id it returns, or connect over stdio (caotang-mcp serve --stdio --allow-writes, or the MCPB bundle)${hooks.elsewhere === undefined ? '' : `, or ${hooks.elsewhere}`}; do not retry this call without a session`
        : `use a client that supports elicitation, or ${hooks.elsewhere ?? 'make the change inside Caotang'}; do not retry the call from here`,
      target: name,
      risk: 'write-confirm',
    });
  }

  if (decision.kind !== 'unasked' && decision.kind !== 'asked') {
    if (decision.kind === 'accepted') {
      // Nothing awaits between the ledger read above and this write, so of two accepts of one round, the second finds the first's
      // answer, still in flight, and waits for it. The write itself starts inside `apply`, before that function returns
      // its promise.
      const now = Date.now();
      const answer = hooks.apply(decision.round);
      runtime.ledger.remember(decision.round.nonce, answer, now + ROUND_TTL_SECONDS * 1000, now);
      return answer;
    }
    release();
    const status = decision.kind === 'not-confirmed' ? 'not confirmed' : decision.kind;
    return notWritten(name, status);
  }

  // No answer for these arguments yet: ask.
  const state = await runtime.codec.mint({ v: 1, tool: name, digest, turnId, callId, nonce: randomUUID() });
  return inputRequired({
    inputRequests: {
      [CONFIRM_KEY]: inputRequired.elicit({
        message: confirmationMessage(hooks.summary(), waitSeconds),
        requestedSchema: CONFIRMATION_SCHEMA,
      }),
    },
    requestState: state,
  });
}

/**
 * The checks a write-confirm call runs before the host is asked: the images listed again, and the folder checked as the accept would
 * check it (`verifyFolder`). A folder that changed is refused now, so the host is never asked about a change the save would refuse.
 */
export async function prepareConfirmed(session: ProjectSession, name: string): Promise<CallToolResult | undefined> {
  // The images an export names are listed now, before the check below reads them: a listing held from an earlier call may be one
  // that failed, or one that has since stopped being true.
  await session.refreshAssets();
  try {
    await session.verifyFolder();
  } catch (error) {
    return refusal({
      code: 'io-error',
      message: `"${name}" was not made: the project folder could not be read (${reason(error, session)}). Nothing was written.`,
      correctiveHint: 'make sure the project folder can be read, then make the change again',
      target: name,
    });
  }
  return undefined;
}

/** One write-confirm harness tool: the round of {@link confirmRound}, with the project's own checks and write. */
export function runConfirmed(
  server: McpServer,
  listing: ToolListing,
  params: Structured,
  ctx: ServerContext,
  runtime: ToolRuntime,
  waitSeconds: number | undefined,
): Promise<CallToolResult | InputRequiredResult> {
  const name = listing.name;
  const { session } = runtime;
  return confirmRound(
    server,
    ctx,
    runtime,
    {
      name,
      params,
      prepare: () => prepareConfirmed(session, name),
      check: (round) => session.check(name, params, round),
      release: (callId) => session.releaseConfirmation(callId),
      summary: () =>
        confirmationSummary(
          name,
          params,
          (id) => titleOfNode(session.state, id),
          (id) => codexEntryNameOf(session.state, id),
        ),
      apply: async (bound) => {
        if (name === 'export.compile') await sendProgress(server, ctx, 0, 1, 'compiling the export');
        const result = await applyConfirmed(runtime, name, bound, params);
        if (name === 'export.compile') await sendProgress(server, ctx, 1, 1, 'export compiled');
        return result;
      },
    },
    waitSeconds,
  );
}

export async function sendProgress(server: McpServer, ctx: ServerContext, progress: number, total: number, message: string): Promise<void> {
  const token = ctx.mcpReq._meta?.['progressToken'];
  if (typeof token !== 'string' && typeof token !== 'number') return;
  try {
    await server.server.notification(
      { method: 'notifications/progress', params: { progressToken: token, progress, total, message } },
      { relatedRequestId: ctx.mcpReq.id },
    );
  } catch {
    // Progress is a courtesy to the host's user; a client that drops it never decides whether the write is made.
  }
}

/** A confirmed tool whose answer runs outside the ordinary round: `timeline.edit` writes two files and answers with a typed outcome. */
export type ConfirmedRunner = (
  server: McpServer,
  listing: ToolListing,
  params: Structured,
  ctx: ServerContext,
  runtime: ToolRuntime,
  waitSeconds: number | undefined,
) => Promise<CallToolResult | InputRequiredResult>;

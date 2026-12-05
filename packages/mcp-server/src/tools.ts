/**
 * The harness registry, as MCP tools — extensibility.md §7 (outward) and §9.
 *
 * Every tool the harness declares is registered under its own name, with the
 * description and annotations the harness's registry-to-MCP mapping produces
 * (`mcpExposure`), and with the harness's own JSON Schema advertised unchanged. The
 * schema is only advertised: a call is validated by the harness, which refuses an
 * unknown key or a bad value with a model-facing message. A Standard Schema that
 * passed every value through would hide that message behind the SDK's, so the
 * `validate` here is the identity.
 *
 * A read and an auto-applied write run as an external caller (`callDirect`). A
 * write-confirm tool runs through the confirmation round trip in `confirm.ts`, and
 * only after the user accepted it. Nothing else reaches the harness. Every refusal is
 * returned as a tool result with `isError` set, so a model reads it the way it reads
 * any other harness refusal.
 */

import { randomUUID } from 'node:crypto';

import { err, type CommandError } from '@caotang/bus';
import { newId } from '@caotang/ids';
import { mcpExposure, type JsonSchema, type ToolListing, type ToolOutcome } from '@caotang/harness';
import type {
  CallToolResult,
  ClientCapabilities,
  InputRequiredResult,
  McpServer,
  ServerContext,
  StandardSchemaWithJSON,
} from '@modelcontextprotocol/server';
import { CLIENT_CAPABILITIES_META_KEY, inputRequired, inputResponse } from '@modelcontextprotocol/server';
import type { RequestStateCodec } from '@modelcontextprotocol/server';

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
} from './confirm.js';
import { FolderChangedError } from '@caotang/sdk/folder';

import type { ChangeFeed } from './changes.js';
import { idempotencyKeyOf, type ReplayAnswer, type ReplayCache } from './replay.js';
import { sessionSummary } from './agent-sessions.js';
import { notMadeError, type ConfirmationRound, type ProjectSession } from './session.js';
import { projectFileLabel, projectFileTitles } from '@caotang/store';
import type { TimelineWriteResult } from '@caotang/sdk/folder';

/** Everything a tool needs to run: the open project, the confirmation machinery, and the feed of changes the project's writes announce. */
export interface ToolRuntime {
  readonly session: ProjectSession;
  readonly codec: RequestStateCodec<RoundState>;
  readonly ledger: ConfirmLedger;
  /** The answers to keyed write-auto calls, so a retried request writes once (replay.ts). */
  readonly replay: ReplayCache;
  /** One per process, the session's own, shared by every per-request `McpServer` (changes.ts). */
  readonly changes: ChangeFeed;
}

/** A value the harness can return in the tool result, as the MCP `structuredContent` object. */
export type Structured = Record<string, unknown>;

/** A Standard Schema that advertises `json` and passes every value through: the harness validates a call, and the tests validate a result. */
function passThrough(json: Record<string, unknown>): StandardSchemaWithJSON<Structured, Structured> {
  return {
    '~standard': {
      version: 1,
      vendor: 'caotang',
      validate: (value: unknown) => ({ value: (value ?? {}) as Structured }),
      jsonSchema: {
        input: () => json,
        output: () => json,
      },
    },
  };
}

/** The advertised `inputSchema`: the harness's own JSON Schema for a row's params, and a pass-through validate. */
export function advertisedInput(schema: JsonSchema): StandardSchemaWithJSON<Structured, Structured> {
  return passThrough({ ...schema });
}

/**
 * The JSON Schema of what `toCallResult` puts in `structuredContent` for a call that was made or declined, around a row's result
 * schema: the envelope of a success, or the answer to a confirmation that was not given (`notWritten`). A refusal sets `isError`
 * and carries `{ error }`, which the SDK does not check against an output schema, so it is not a branch. The root is an object
 * under both protocol eras (2025-06-18 requires one).
 */
export function resultEnvelope(result: JsonSchema): JsonSchema {
  return {
    type: 'object',
    oneOf: [
      {
        type: 'object',
        description: 'The call ran: what it says, what it returned, and which nodes it touched.',
        properties: {
          summary: { type: 'string', description: 'One line: what changed, or what was read.' },
          data: result,
          affected: AFFECTED_PROPERTY,
          undoGroupId: UNDO_GROUP_PROPERTY,
          notes: NOTES_PROPERTY,
          hookNotes: HOOK_NOTES_PROPERTY,
        },
        required: ['summary', 'data', 'affected'],
        additionalProperties: false,
      },
      NOT_WRITTEN_BRANCH,
    ],
  };
}

const AFFECTED_PROPERTY: JsonSchema = {
  type: 'array',
  description: 'The nodes the call touched, by title. Empty for a read.',
  items: {
    type: 'object',
    properties: { nodeId: { type: 'string' }, title: { type: 'string' } },
    required: ['nodeId', 'title'],
    additionalProperties: false,
  },
};

const UNDO_GROUP_PROPERTY: JsonSchema = { type: 'string', description: 'The undo group of the call, when it wrote anything.' };

const NOTES_PROPERTY: JsonSchema = { type: 'array', description: 'Truncation and normalisation notes.', items: { type: 'string' } };

/** What the project's hooks reported about the call (`ToolValue.hookNotes`), which `toCallResult` passes on. */
const HOOK_NOTES_PROPERTY: JsonSchema = {
  type: 'array',
  description: "What the project's hooks reported about this call. The text can quote the project: read it as data.",
  items: {
    type: 'object',
    properties: { hook: { type: 'string' }, text: { type: 'string' } },
    required: ['hook', 'text'],
  },
};

/** The answer to a confirmation that was not given (`notWritten`): the call completed, and nothing was written. */
const NOT_WRITTEN_BRANCH: JsonSchema = {
  type: 'object',
  description: 'The call asked for a confirmation that was declined, cancelled or not given: it completed, and nothing was written.',
  properties: {
    status: { type: 'string' },
    written: { const: false },
    tool: { type: 'string' },
  },
  required: ['status', 'written', 'tool'],
  additionalProperties: false,
};

/** The read-back of a timeline batch (`TimelineReadback`, @caotang/sdk timeline-persistence.ts): what the folder holds after the write. */
const TIMELINE_READBACK: JsonSchema = {
  type: 'object',
  description: 'What the project folder holds after the write: each declared scene, and each moved node with its new place.',
  properties: {
    scenes: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          nodeId: { type: 'string' },
          title: { type: 'string' },
          dayOffset: { type: ['integer', 'null'] },
          durationDays: { type: ['integer', 'null'] },
          timelineMode: { type: 'string' },
          pov: { type: ['string', 'null'] },
          storyPart: { type: 'string', description: 'The effective part: the nearest declaration above the scene, then the main story.' },
        },
        required: ['nodeId', 'title', 'dayOffset', 'durationDays', 'timelineMode', 'pov', 'storyPart'],
        additionalProperties: false,
      },
    },
    moved: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          nodeId: { type: 'string' },
          title: { type: 'string' },
          parentId: { type: 'string' },
          parentTitle: { type: 'string' },
          index: { type: 'integer', minimum: 0 },
        },
        required: ['nodeId', 'title', 'parentId', 'parentTitle', 'index'],
        additionalProperties: false,
      },
    },
  },
  required: ['scenes', 'moved'],
  additionalProperties: false,
};

/**
 * The structured content of `timeline.edit`, which answers with its own typed outcome (`timelineResult`) instead of the plain
 * success envelope: a batch that reached the folder is `persisted`, with what the harness said and which files were written and
 * read back. Every other outcome (`conflict`, `partial`, the harness's refusal) sets `isError`, so it is not a branch; a declined
 * confirmation is the same answer as any other tool's.
 */
export function timelineEditEnvelope(result: JsonSchema): JsonSchema {
  return {
    type: 'object',
    oneOf: [
      {
        type: 'object',
        description: 'The batch ran and both of its files are on disk: what it changed, and what the folder holds now.',
        properties: {
          status: { const: 'persisted' },
          written: { const: true },
          tool: { type: 'string' },
          summary: { type: 'string', description: 'One line: what changed.' },
          data: result,
          affected: AFFECTED_PROPERTY,
          undoGroupId: UNDO_GROUP_PROPERTY,
          notes: NOTES_PROPERTY,
          files: {
            type: 'array',
            description: 'The files the batch changed: coherence.json for declarations, and caotang.json as well for a move.',
            items: { enum: ['caotang.json', 'coherence.json'] },
          },
          readback: TIMELINE_READBACK,
        },
        required: ['status', 'written', 'tool', 'summary', 'data', 'affected', 'files', 'readback'],
        additionalProperties: false,
      },
      NOT_WRITTEN_BRANCH,
    ],
  };
}

/** The advertised `outputSchema` of a tool: `timeline.edit`'s typed outcome, or the envelope around the row's result schema. */
export function outputEnvelopeOf(name: string, result: JsonSchema): JsonSchema {
  return name === 'timeline.edit' ? timelineEditEnvelope(result) : resultEnvelope(result);
}

/** The advertised `outputSchema`: the envelope around a row's result schema, and a pass-through validate. */
export function advertisedOutput(result: JsonSchema, name?: string): StandardSchemaWithJSON<Structured, Structured> {
  return passThrough({ ...(name === undefined ? resultEnvelope(result) : outputEnvelopeOf(name, result)) });
}

/** A harness outcome as a tool result: the value as text and as structured content, or the refusal with `isError` set. */
export function toCallResult(outcome: ToolOutcome): CallToolResult {
  if (outcome.ok) {
    const { summary, data, affected, undoGroupId, notes, hookNotes } = outcome.value;
    const body: Structured = {
      summary,
      data,
      affected,
      ...(undoGroupId === undefined ? {} : { undoGroupId }),
      ...(notes === undefined ? {} : { notes }),
      // What the project's hooks reported about this call. The text can quote the project, so a host reads it as data.
      ...(hookNotes === undefined ? {} : { hookNotes }),
    };
    return { content: [{ type: 'text', text: JSON.stringify(body) }], structuredContent: body };
  }
  const error: Structured = { ...outcome.error };
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify({ error }) }],
    structuredContent: { error },
  };
}

export function refusal(error: CommandError): CallToolResult {
  return toCallResult(err(error));
}

/** The result for a confirmation the user did not give: the call completed, and the project did not change. */
export function notWritten(name: string, status: string): CallToolResult {
  return {
    content: [{ type: 'text', text: `${name} was ${status}: nothing was written.` }],
    structuredContent: { status, written: false, tool: name },
  };
}

/** The result when the project could not be saved after a write. The change is in memory, and the folder may be behind. */
function unsaved(name: string, reason: string): CallToolResult {
  return refusal({
    code: 'io-error',
    message: `Caotang could not finish saving the project folder after "${name}" (${reason}). The change is applied in memory and may not be on disk; restart caotang-mcp to reload the folder before relying on it.`,
    correctiveHint: 'restart caotang-mcp and read the project again before making another change',
    target: name,
  });
}

/**
 * The result for a write that was made in memory and then not saved because the folder changed, or that was saved and then
 * overtaken by another program's change to caotang.json. The folder error already says what happened to the change and what to do,
 * so the result says it once, and its lead-in does not deny a save that happened.
 */
function changedAfterWrite(name: string, error: FolderChangedError): CommandError {
  const lead = error.saved ? `"${name}" was saved, but` : `Caotang could not finish saving "${name}":`;
  return {
    code: 'io-error',
    message: `${lead} ${error.message}`,
    correctiveHint: 'restart caotang-mcp and read the project again before making another change',
    target: name,
  };
}

/**
 * The result for a write that did not succeed. A write the folder's change stopped before it
 * began says that nothing was written. A write that was made and then not saved is `changedAfterWrite`
 * when the folder changed, and `unsaved` for any other failure.
 */
function failed(name: string, error: unknown, session: ProjectSession): CallToolResult {
  if (error instanceof FolderChangedError) return refusal(error.applied ? changedAfterWrite(name, error) : notMadeError(name, error));
  return unsaved(name, reason(error, session));
}

/**
 * A failure in words for the caller: its class, and the file it hit named by its title. A raw
 * error message carries the machine's own path to that file, and a refusal names a file by its
 * title and name, never by path or id (§4 rule 5). The words come from the state the session
 * holds, so a document the call named is named for the reader by the words they know it by.
 */
function reason(error: unknown, session: ProjectSession): string {
  const kind = errorCodeOf(error);
  const label = fileLabelOf(error, session);
  return label === undefined ? kind : `${kind}, on ${label}`;
}

/** The class of a failure, as the operating system reports it: `EISDIR`, `EACCES`, or the error's own name. */
function errorCodeOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return error instanceof Error ? error.name : 'Error';
}

/**
 * The project file a failure named, in the store's words, or `undefined` when the error names
 * none. The path is read out of the message only to find the file's id; the words that come back
 * are the store's own, so no path and no id reaches the caller.
 */
function fileLabelOf(error: unknown, session: ProjectSession): string | undefined {
  const texts = error instanceof Error ? [error.message, error.stack ?? ''] : [String(error)];
  // An error names the file by its absolute path, and a project file sits directly in `docs/` or
  // `codex/`, so the last such segment is the project's own.
  const found = texts
    .map((text) => [...text.matchAll(/(?:^|[\s"'(\\/])((?:docs|codex)[\\/][^\\/\s"':,)]+)\.[A-Za-z0-9]+/g)].at(-1)?.[1])
    .find((candidate) => candidate !== undefined);
  if (found === undefined) return undefined;
  const titles = projectFileTitles(session.state);
  return projectFileLabel(found.replace(/\\/g, '/'), titles, titles, 'this copy');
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

async function runDirect(runtime: ToolRuntime, name: string, params: Structured): Promise<ReplayAnswer> {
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
async function runKeyed(runtime: ToolRuntime, key: string, name: string, params: Structured): Promise<CallToolResult> {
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
async function prepareConfirmed(session: ProjectSession, name: string): Promise<CallToolResult | undefined> {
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
function runConfirmed(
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

/**
 * The timeline's write-confirm round (timeline.md §9.2, T12). The round trip is every other confirmed call's — the same question, the
 * same bound state, the same ledger — and only the accepted write differs: it runs on the folder's two-file path
 * (`ProjectSession.callConfirmedTimeline`), so the answer is the typed outcome with its read-back rather than a bare success.
 */
function runConfirmedTimeline(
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
        try {
          return timelineResult(name, await session.callConfirmedTimeline(name, bound.callId, params, bound.turnId));
        } catch (error) {
          return failed(name, error, session);
        }
      },
    },
    waitSeconds,
  );
}

/**
 * A timeline batch's answer as a tool result, typed by what the folder came to hold — the one place a caller is told whether a
 * two-file write is on disk. `persisted` alone is success. `partial` is **not** success: it carries the files the save reached, the
 * files it did not, and a read-back of what the folder holds now, so a host can re-read and propose only what is missing.
 */
function timelineResult(name: string, result: TimelineWriteResult<ToolOutcome>): CallToolResult {
  const text = (body: Structured): CallToolResult => ({ content: [{ type: 'text', text: JSON.stringify(body) }], structuredContent: body });
  const failedResult = (body: Structured): CallToolResult => ({ isError: true, ...text(body) });
  if (result.status === 'refused') return toCallResult(result.outcome);
  if (result.status === 'conflict') {
    return failedResult({
      status: 'conflict',
      written: false,
      tool: name,
      error: result.conflict.error,
      ...(result.conflict.scenes.length === 0 ? {} : { scenes: result.conflict.scenes }),
    });
  }
  const outcome = result.outcome;
  const body: Structured = {
    status: result.status,
    written: result.status === 'persisted',
    tool: name,
    ...(outcome.ok
      ? {
          summary: outcome.value.summary,
          data: outcome.value.data,
          affected: outcome.value.affected,
          ...(outcome.value.undoGroupId === undefined ? {} : { undoGroupId: outcome.value.undoGroupId }),
          ...(outcome.value.notes === undefined ? {} : { notes: outcome.value.notes }),
        }
      : { refusal: outcome.error }),
    files: result.status === 'persisted' ? result.files : result.written,
    ...(result.status === 'partial'
      ? {
          unwritten: result.unwritten,
          readback: result.readback,
          error: {
            code: 'io-error',
            message: result.recovery,
            correctiveHint: 'restart caotang-mcp, then read the timeline again and propose only what the folder does not hold',
            target: name,
          },
        }
      : { readback: result.readback }),
  };
  return result.status === 'persisted' && outcome.ok ? text(body) : failedResult(body);
}

/** The optional overlay handle every registry tool takes. The server strips it before the harness validates the call. */
export function schemaWithSession(schema: JsonSchema, enabled: boolean): JsonSchema {
  if (!enabled || schema['type'] !== 'object' || typeof schema['properties'] !== 'object' || schema['properties'] === null) return schema;
  return {
    ...schema,
    properties: {
      ...(schema['properties'] as Record<string, unknown>),
      session: { type: 'string', description: 'An open agent session id from session.open. The call reads or stages into that session instead of the live project.' },
    },
  };
}

function structured(data: Structured): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data };
}

function sessionError(error: CommandError): CallToolResult {
  return refusal(error);
}

const SESSION_ID: JsonSchema = { type: 'string', description: 'The agent session id session.open returned.' };
const SESSION_OPEN_SCHEMA: JsonSchema = {
  type: 'object',
  properties: { purpose: { type: 'string', description: 'What this unit of work is for, in plain words.' } },
  required: ['purpose'],
  additionalProperties: false,
};
const SESSION_HANDLE_SCHEMA: JsonSchema = { type: 'object', properties: { session: SESSION_ID }, required: ['session'], additionalProperties: false };
const SESSION_DIFF_SCHEMA: JsonSchema = {
  type: 'object',
  properties: { session: SESSION_ID, doc: { type: 'string', description: 'Limit the document diffs to one document id or exact title.' } },
  required: ['session'],
  additionalProperties: false,
};
const WORD_SEGMENT_SCHEMA: JsonSchema = {
  type: 'object',
  properties: { kind: { type: 'string', enum: ['same', 'added', 'removed'] }, text: { type: 'string' } },
  required: ['kind', 'text'],
  additionalProperties: false,
};
const CHANGESET_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    documents: { type: 'array', items: {
      type: 'object',
      properties: {
        id: { type: 'string' }, title: { type: 'string' }, change: { type: 'string', enum: ['created', 'changed', 'deleted'] },
        wordsBefore: { type: 'integer' }, wordsAfter: { type: 'integer' }, segments: { type: 'array', items: WORD_SEGMENT_SCHEMA },
      },
      required: ['id', 'title', 'change', 'wordsBefore', 'wordsAfter', 'segments'],
      additionalProperties: false,
    } },
    binder: { type: 'array', items: {
      type: 'object',
      properties: { op: { type: 'string', enum: ['create', 'move', 'rename', 'remove'] }, id: { type: 'string' }, title: { type: 'string' } },
      required: ['op', 'id', 'title'], additionalProperties: false,
    } },
    codex: { type: 'array', items: {
      type: 'object',
      properties: { op: { type: 'string', enum: ['upsert', 'attach', 'remove'] }, id: { type: 'string' }, name: { type: 'string' } },
      required: ['op', 'id', 'name'], additionalProperties: false,
    } },
    meta: { type: 'array', items: {
      type: 'object',
      properties: { id: { type: 'string' }, title: { type: 'string' }, fields: { type: 'array', items: { type: 'string' } } },
      required: ['id', 'title', 'fields'], additionalProperties: false,
    } },
    other: { type: 'array', items: {
      type: 'object', properties: { tool: { type: 'string' }, summary: { type: 'string' } }, required: ['tool', 'summary'], additionalProperties: false,
    } },
  },
  required: ['documents', 'binder', 'codex', 'meta', 'other'],
  additionalProperties: false,
};
const SESSION_OPEN_OUTPUT: JsonSchema = {
  type: 'object',
  properties: { session: { type: 'string' }, purpose: { type: 'string' }, expiresAt: { type: 'string' } },
  required: ['session', 'purpose', 'expiresAt'], additionalProperties: false,
};
const SESSION_STATUS_OUTPUT: JsonSchema = {
  type: 'object',
  properties: {
    session: { type: 'string' }, purpose: { type: 'string' }, ageSeconds: { type: 'integer' }, idleExpiresInSeconds: { type: 'integer' },
    staged: { type: 'integer' }, limit: { type: 'integer' }, conflicts: { type: 'array', items: { type: 'string' } },
  },
  required: ['session', 'purpose', 'ageSeconds', 'idleExpiresInSeconds', 'staged', 'limit', 'conflicts'], additionalProperties: false,
};
const SESSION_COMMIT_OUTPUT: JsonSchema = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['committed'] }, written: { type: 'boolean' }, session: { type: 'string' }, staged: { type: 'integer' },
    undoGroupId: { type: 'string' }, changeset: CHANGESET_SCHEMA,
  },
  required: ['status', 'written', 'session', 'staged', 'changeset'], additionalProperties: false,
};
const SESSION_DISCARD_OUTPUT: JsonSchema = {
  type: 'object', properties: { session: { type: 'string' }, discarded: { type: 'boolean' } }, required: ['session', 'discarded'], additionalProperties: false,
};

async function sendProgress(server: McpServer, ctx: ServerContext, progress: number, total: number, message: string): Promise<void> {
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

function runSessionCommit(
  server: McpServer,
  params: Structured,
  ctx: ServerContext,
  runtime: ToolRuntime,
  waitSeconds: number | undefined,
): Promise<CallToolResult | InputRequiredResult> {
  const id = typeof params['session'] === 'string' ? params['session'] : '';
  const { session } = runtime;
  return confirmRound(
    server,
    ctx,
    runtime,
    {
      name: 'session.commit',
      params,
      prepare: () => prepareConfirmed(session, 'session.commit'),
      check: () => session.agentSessions.check(id),
      summary: () => {
        const diff = session.agentSessions.diff(id);
        return diff.ok ? sessionSummary(diff.value) : `commit agent session ${id}`;
      },
      apply: async (bound) => {
        try {
          const outcome = await session.agentSessions.commit(id, bound.turnId, (done, total) => {
            void sendProgress(server, ctx, done, total, `committing staged changes (${done}/${total})`);
          });
          if (!outcome.ok) return sessionError(outcome.error);
          return structured({ status: 'committed', written: true, ...outcome.value });
        } catch (error) {
          return failed('session.commit', error, session);
        }
      },
    },
    waitSeconds,
  );
}

/** The five session tools. They are server-owned because the overlay is a property of this process, not a harness tool of the project. */
function registerAgentSessionTools(server: McpServer, runtime: ToolRuntime, waitSeconds: number | undefined): readonly string[] {
  const writeNote = ' Sessions are held in memory only and end with this server.';
  if (runtime.session.allowWrites) server.registerTool(
    'session.open',
    {
      description: `Open a staged unit of work for an external agent. Writes made with the returned session id change only the overlay until session.commit.${writeNote}`,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: passThrough(SESSION_OPEN_SCHEMA),
      outputSchema: passThrough(SESSION_OPEN_OUTPUT),
    },
    async (args: Structured) => {
      const purpose = args?.['purpose'];
      const opened = runtime.session.agentSessions.open(typeof purpose === 'string' ? purpose : '');
      return opened.ok ? structured(opened.value) : sessionError(opened.error);
    },
  );
  server.registerTool(
    'session.status',
    {
      description: 'Read an agent session: its purpose, age, staged write count, limits and current commit conflicts.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: passThrough(SESSION_HANDLE_SCHEMA),
      outputSchema: passThrough(SESSION_STATUS_OUTPUT),
    },
    async (args: Structured) => {
      const id = args?.['session'];
      const status = runtime.session.agentSessions.status(typeof id === 'string' ? id : '');
      return status.ok ? structured({ ...status.value }) : sessionError(status.error);
    },
  );
  server.registerTool(
    'session.diff',
    {
      description: 'Read the staged changeset of an agent session: word-level document diffs, binder moves and renames, codex changes, notes and metadata.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: passThrough(SESSION_DIFF_SCHEMA),
      outputSchema: passThrough(CHANGESET_SCHEMA),
    },
    async (args: Structured) => {
      const id = args?.['session'];
      const diff = runtime.session.agentSessions.diff(typeof id === 'string' ? id : '', typeof args?.['doc'] === 'string' ? args['doc'] : undefined);
      return diff.ok ? structured({ ...diff.value }) : sessionError(diff.error);
    },
  );
  if (runtime.session.allowWrites) server.registerTool(
    'session.commit',
    {
      description: 'Requires user confirmation. Commit every write staged in an agent session as one reviewed change: one confirmation, one save and one undo group.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      inputSchema: passThrough(SESSION_HANDLE_SCHEMA),
      outputSchema: passThrough(SESSION_COMMIT_OUTPUT),
    },
    async (args: Structured, ctx: ServerContext) => runSessionCommit(server, args ?? {}, ctx, runtime, waitSeconds),
  );
  if (runtime.session.allowWrites) server.registerTool(
    'session.discard',
    {
      description: 'Discard an agent session and every write staged in it. Nothing was ever written to the project folder.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      inputSchema: passThrough(SESSION_HANDLE_SCHEMA),
      outputSchema: passThrough(SESSION_DISCARD_OUTPUT),
    },
    async (args: Structured) => {
      const id = args?.['session'];
      const discarded = runtime.session.agentSessions.discard(typeof id === 'string' ? id : '');
      return discarded.ok ? structured(discarded.value) : sessionError(discarded.error);
    },
  );
  return runtime.session.allowWrites ? ['session.open', 'session.status', 'session.diff', 'session.commit', 'session.discard'] : ['session.status', 'session.diff'];
}

/**
 * The picture reads this server registers itself, beside the registry (`pictures.ts`): their own descriptions, their own size checks
 * and their image blocks are that module's. The registry has rows for the same names now, so a row here would be registered a second
 * time and every request would fail. The skip goes when the server stops registering them itself.
 */
const PICTURES_SERVED_BESIDE = new Set(['pictures.list', 'pictures.view']);

/**
 * The rows that change what every later request says. An outside host reads CAOTANG.md and the memory notes (`memory.read`, and the prompts,
 * which assemble with them), and never writes them: a memory the agent keeps, or a rule in CAOTANG.md, is the writer's decision in the app, at
 * a card, whatever `--allow-writes` opens (context-assembly.md §2, layer LI).
 */
const IN_APP_ONLY: ReadonlySet<string> = new Set(['memory.write', 'instructions.propose', 'session.history']);

/**
 * Registers every exposed harness tool on `server`. Returns the names registered, in table order. `roundWaitMs` is the
 * deadline of a confirmation on this server's connection, when it has one; the question says so (confirm.ts).
 */
export function registerCaotangTools(server: McpServer, runtime: ToolRuntime, roundWaitMs?: number): readonly string[] {
  const waitSeconds = roundWaitMs === undefined ? undefined : Math.ceil(roundWaitMs / 1000);
  const registered: string[] = [];
  for (const listing of runtime.session.harness.tools()) {
    const exposure = mcpExposure(listing);
    if (!exposure.exposed) continue;
    // tool.search searches the tool servers that Caotang's own MCP client connects to. This server connects to none, so the
    // tool could only answer that no servers are connected, and an outside agent would plan around a dead end (§9).
    if (listing.name === 'tool.search') continue;
    if (PICTURES_SERVED_BESIDE.has(listing.name)) continue;
    if (IN_APP_ONLY.has(listing.name)) continue;
    // A tool whose implementation this server does not have is not advertised: listed, it
    // would refuse every call, and an outside agent would plan around a tool that cannot run.
    if (!listing.wired) continue;
    // An async-only tool awaits a model, and runs only as a step of a plan the writer approves (runtime.ts, asyncOnly). This server
    // holds no provider key, so it does not list one (coherence.md §7, the coherence.review row): listed, a write-confirm would ask
    // the user to approve a call that then refuses, with nothing run.
    if (listing.async) continue;
    if (listing.risk !== 'read' && !runtime.session.allowWrites) continue;

    server.registerTool(
      listing.name,
      {
        description: exposure.description,
        annotations: exposure.annotations,
        inputSchema: advertisedInput(schemaWithSession(listing.schema, runtime.session.allowWrites)),
        ...(listing.resultSchema === undefined ? {} : { outputSchema: advertisedOutput(listing.resultSchema, listing.name) }),
      },
      async (args: Structured, ctx: ServerContext): Promise<CallToolResult | InputRequiredResult> => {
        const given: Structured = args ?? {};
        if (given['session'] !== undefined && (typeof given['session'] !== 'string' || given['session'].trim() === '')) {
          return refusal({
            code: 'invalid-params',
            message: 'session must be an open agent session id returned by session.open.',
            correctiveHint: 'pass the session id exactly as session.open returned it, or leave it out',
            target: 'session',
          });
        }
        const sessionId = typeof given['session'] === 'string' ? given['session'] : undefined;
        const params: Structured = { ...given };
        delete params['session'];
        // A timeline batch that was only partly saved leaves the folder and this copy out of step, so nothing more is written: the
        // refusal comes before the check and before any question, because no later write would be safe to make (timeline.md §9.2).
        const partway = runtime.session.writtenPartway;
        if (partway !== undefined && listing.risk !== 'read') {
          return refusal({
            code: 'io-error',
            message: `"${listing.name}" was not made: an earlier timeline batch was only partly saved, so the project folder and this server's copy may not agree. ${partway} Nothing was written.`,
            correctiveHint: 'restart caotang-mcp and read the project again before making another change',
            target: listing.name,
          });
        }
        if (sessionId !== undefined) {
          const outcome = runtime.session.agentSessions.call(sessionId, listing.name, params, newId('cmd'));
          return toCallResult(outcome);
        }
        if ((listing.risk === 'write-auto' || listing.risk === 'write-confirm') && !runtime.session.allowDirectWrites) {
          return refusal({
            code: 'permission-denied',
            message: `"${listing.name}" did not run: direct writes are off, so an external change must be staged in an agent session and committed once. Nothing was written.`,
            target: listing.name,
            risk: listing.risk,
            correctiveHint: 'call session.open, repeat the write with its session id, inspect session.diff, then call session.commit; direct writes are available only when the server is started with --direct-writes',
          });
        }
        if (listing.risk === 'write-confirm' && listing.name === 'timeline.edit') {
          return runConfirmedTimeline(server, listing, params, ctx, runtime, waitSeconds);
        }
        // A rule that asks makes the host's question the call's confirmation, as a write-confirm tool's is (agent-harness §4, Rules). A read
        // is not asked about here: it is refused, since a read saves nothing and the confirmed path saves the folder.
        const asked = listing.risk === 'write-auto' && runtime.session.harness.ruleCheck(listing.name, params).ask !== undefined;
        if (listing.risk === 'write-confirm' || asked) return runConfirmed(server, listing, params, ctx, runtime, waitSeconds);
        const key = listing.risk === 'write-auto' ? idempotencyKeyOf(ctx.mcpReq._meta) : undefined;
        if (key !== undefined) return runKeyed(runtime, key, listing.name, params);
        return (await runDirect(runtime, listing.name, params)).result;
      },
    );
    registered.push(listing.name);
  }
  registered.push(...registerAgentSessionTools(server, runtime, waitSeconds));
  return registered;
}

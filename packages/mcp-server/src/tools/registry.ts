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
 *
 * This module owns the registry family: the rows the server lists from the harness's own listing, the skip table
 * (`OMISSIONS`) that leaves a name out with its reason, and the route one invocation takes — through an agent
 * session, refused, confirmed (with `timeline.edit` on its own runner), keyed or direct. The other family is
 * `sessions.ts`; both are rows in the table `tools.ts` registers.
 */

import { newId } from '@caotang/ids';
import { mcpExposure, type ToolListing } from '@caotang/harness';
import type { CallToolResult, InputRequiredResult, McpServer, ServerContext } from '@modelcontextprotocol/server';

import { idempotencyKeyOf } from '../replay.js';
import { refusal, toCallResult } from './result.js';
import { runConfirmed, runDirect, runKeyed, type ConfirmedRunner } from './round.js';
import type { Structured, ToolFamily, ToolRuntime } from './runtime.js';
import { advertisedInput, advertisedOutput, schemaWithSession } from './schema.js';
import { runConfirmedTimeline } from './timeline.js';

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

/** One reason a registry row is not listed on this server: the check that leaves it out. The comments say what a host would otherwise plan around. */
interface Omission {
  readonly holds: (listing: ToolListing, allowWrites: boolean) => boolean;
}

/** The rows the server leaves out of its tool list, each with why; a row one of these holds is not registered. */
const OMISSIONS: readonly Omission[] = [
  // tool.search searches the tool servers that Caotang's own MCP client connects to. This server connects to none, so the
  // tool could only answer that no servers are connected, and an outside agent would plan around a dead end (§9).
  { holds: (listing) => listing.name === 'tool.search' },
  // The picture reads are registered beside the mapping by pictures.ts, so a registry row would register them a second time.
  { holds: (listing) => PICTURES_SERVED_BESIDE.has(listing.name) },
  // The rows that change what every later request says: an outside host reads CAOTANG.md and memory notes, and never writes them.
  { holds: (listing) => IN_APP_ONLY.has(listing.name) },
  // A tool whose implementation this server does not have is not advertised: listed, it
  // would refuse every call, and an outside agent would plan around a tool that cannot run.
  { holds: (listing) => !listing.wired },
  // An async-only tool awaits a model, and runs only as a step of a plan the writer approves (runtime.ts, asyncOnly). This server
  // holds no provider key, so it does not list one (coherence.md §7, the coherence.review row): listed, a write-confirm would ask
  // the user to approve a call that then refuses, with nothing run.
  { holds: (listing) => listing.async },
  // A write is listed only with --allow-writes: the guard refuses it otherwise, and a read-only host should not plan around one.
  { holds: (listing, allowWrites) => listing.risk !== 'read' && !allowWrites },
];

/** The confirmed tools that answer outside the ordinary round, by name: timeline.edit writes two files and answers with its typed outcome. */
const TYPED_CONFIRMED: Readonly<Record<string, ConfirmedRunner>> = { 'timeline.edit': runConfirmedTimeline };

/** One registry tool's handler: the session overlay and the partway refusal first, then the call's route (agent session, direct-write check, confirmed, keyed or direct). */
async function invokeRegistryTool(
  server: McpServer,
  listing: ToolListing,
  args: Structured,
  ctx: ServerContext,
  runtime: ToolRuntime,
  waitSeconds: number | undefined,
): Promise<CallToolResult | InputRequiredResult> {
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
  const typed = listing.risk === 'write-confirm' ? TYPED_CONFIRMED[listing.name] : undefined;
  if (typed !== undefined) return typed(server, listing, params, ctx, runtime, waitSeconds);
  // A rule that asks makes the host's question the call's confirmation, as a write-confirm tool's is (agent-harness §4, Rules). A read
  // is not asked about here: it is refused, since a read saves nothing and the confirmed path saves the folder.
  const asked = listing.risk === 'write-auto' && runtime.session.harness.ruleCheck(listing.name, params).ask !== undefined;
  if (listing.risk === 'write-confirm' || asked) return runConfirmed(server, listing, params, ctx, runtime, waitSeconds);
  const key = listing.risk === 'write-auto' ? idempotencyKeyOf(ctx.mcpReq._meta) : undefined;
  if (key !== undefined) return runKeyed(runtime, key, listing.name, params);
  return (await runDirect(runtime, listing.name, params)).result;
}

/**
 * Registers every exposed harness tool on `server`. Returns the names registered, in table order. `waitSeconds` is the deadline of
 * a confirmation on this server's connection, in whole seconds, when it has one (round.ts); the question says so (confirm.ts).
 */
export function registerRegistryTools(server: McpServer, runtime: ToolRuntime, waitSeconds: number | undefined): readonly string[] {
  const allowWrites = runtime.session.allowWrites;
  const registered: string[] = [];
  for (const listing of runtime.session.harness.tools()) {
    const exposure = mcpExposure(listing);
    if (!exposure.exposed) continue;
    if (OMISSIONS.some((omission) => omission.holds(listing, allowWrites))) continue;

    server.registerTool(
      listing.name,
      {
        description: exposure.description,
        annotations: exposure.annotations,
        inputSchema: advertisedInput(schemaWithSession(listing.schema, allowWrites)),
        ...(listing.resultSchema === undefined ? {} : { outputSchema: advertisedOutput(listing.resultSchema, listing.name) }),
      },
      (args: Structured, ctx: ServerContext): Promise<CallToolResult | InputRequiredResult> =>
        invokeRegistryTool(server, listing, args, ctx, runtime, waitSeconds),
    );
    registered.push(listing.name);
  }
  return registered;
}

/** The registry family's row in the server's tool table. */
export const REGISTRY_FAMILY: ToolFamily = { register: registerRegistryTools };

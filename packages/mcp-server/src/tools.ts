/**
 * The server's tool table: the one list of tool families that `registerCaotangTools` registers, in order.
 *
 * Each family is a module of its own that owns its schemas, its handlers and its registration row:
 *
 *   - `tools/registry.ts` — every exposed harness tool the server can answer, registered under the harness's own name,
 *     description, schema and annotations (`mcpExposure`), minus the names its skip table leaves out.
 *   - `tools/sessions.ts` — the five server-owned agent-session tools (`session.open`, `session.status`,
 *     `session.diff`, `session.commit`, `session.discard`), whose staged overlay belongs to this process rather than to
 *     the project.
 *
 * The pieces the families share live in modules of their own too: `tools/runtime.ts` (`ToolRuntime`, `Structured`,
 * `ToolFamily`), `tools/result.ts` (what a tool answers with, and how a failed save is worded), `tools/schema.ts` (the
 * advertised input and output schemas), `tools/round.ts` (the confirmation round trip and the direct and keyed calls),
 * and `tools/timeline.ts` (`timeline.edit`'s typed outcome and its confirmed runner). This file is also the barrel the
 * rest of the package and its tests import from.
 */

import type { McpServer } from '@modelcontextprotocol/server';

import { AGENT_SESSION_FAMILY, registerAgentSessionTools } from './tools/sessions.js';
import { REGISTRY_FAMILY, registerRegistryTools } from './tools/registry.js';
import { waitSecondsOf } from './tools/round.js';
import type { ToolFamily, ToolRuntime } from './tools/runtime.js';

export type { Structured, ToolFamily, ToolRuntime } from './tools/runtime.js';
export { advertisedInput, advertisedOutput, outputEnvelopeOf, passThrough, resultEnvelope, schemaWithSession } from './tools/schema.js';
export { errorCodeOf, failed, notWritten, refusal, structured, toCallResult } from './tools/result.js';
export {
  confirmRound,
  prepareConfirmed,
  runConfirmed,
  sendProgress,
  waitSecondsOf,
  type ConfirmHooks,
  type ConfirmedRunner,
  type RoundRuntime,
} from './tools/round.js';
export { TIMELINE_READBACK, timelineEditEnvelope } from './tools/timeline.js';
export { AGENT_SESSION_FAMILY, registerAgentSessionTools, REGISTRY_FAMILY, registerRegistryTools };

/** The families `registerCaotangTools` registers, in table order. */
const TOOL_FAMILIES: readonly ToolFamily[] = [REGISTRY_FAMILY, AGENT_SESSION_FAMILY];

/**
 * Registers every exposed harness tool on `server`. Returns the names registered, in table order. `roundWaitMs` is the
 * deadline of a confirmation on this server's connection, when it has one; the question says so (confirm.ts).
 */
export function registerCaotangTools(server: McpServer, runtime: ToolRuntime, roundWaitMs?: number): readonly string[] {
  const waitSeconds = waitSecondsOf(roundWaitMs);
  return TOOL_FAMILIES.flatMap((family) => family.register(server, runtime, waitSeconds));
}

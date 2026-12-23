/**
 * The two types every tool module shares: the runtime a tool runs over (`ToolRuntime`), the shape of a tool's structured
 * content (`Structured`), and one family's row in the server's tool table (`ToolFamily`). This module imports no tool
 * family and no tool schema, so every family and helper can import it without a cycle; `tools.ts` re-exports the names.
 */

import type { McpServer, RequestStateCodec } from '@modelcontextprotocol/server';

import type { ChangeFeed } from '../changes.js';
import type { ConfirmLedger, RoundState } from '../confirm.js';
import type { ReplayCache } from '../replay.js';
import type { ProjectSession } from '../session.js';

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

/** One family of tools the server registers: its registration function, and nothing else — the family's own module owns its schemas and handlers. */
export interface ToolFamily {
  readonly register: (server: McpServer, runtime: ToolRuntime, waitSeconds: number | undefined) => readonly string[];
}

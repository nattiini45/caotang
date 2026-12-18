/**
 * The agent trace — [agent-harness §5.2](docs/architecture/agent-harness.md): what a turn sent, got back, ran and spent, in one
 * ordered record the writer can read and export.
 *
 * `caotang.trace/1` is JSON Lines, one record per line, ordered by `seq`. Two producers write it: the gateway's observer
 * (`traceGateway`: every model call, whoever made it) and the agent loop (the turn, its context, its tools, its cards). They meet at
 * `turnId` and `callIndex`. The model-call fields borrow OpenTelemetry's GenAI names (`gen_ai.request.model`,
 * `gen_ai.usage.input_tokens`) so a writer can map a trace into their own tooling; Caotang ships no exporter.
 *
 * A trace holds the prompts and the manuscript text they carry, which the request log never does, so it has rules of its own:
 *  - **Memory only.** `createTraceStore` keeps records in the tab. Nothing here writes to IndexedDB, a project, a bundle or the
 *    network; the only way out is `toJsonl`, which the writer asks for.
 *  - **Bounded.** The newest 25 turns and 16 MB of JSON, whole turns dropped oldest first. The turn most recently started is never dropped,
 *    so the latest turn can always be read, and no record keeps more than 64 KB (the longest texts in it are cut, and the record says by how much in `truncated`).
 *  - **Scrubbed, best-effort.** The gateway scrubs a call's own secrets before it tells the observer; the store runs the bearer and
 *    `sk-` pattern pass over every string it keeps. Headers are never recorded, and a provider's opaque reasoning payload is kept as
 *    its byte length only. This lowers the chance of a credential in the file. It does not make the file safe to share.
 *  - **Stored once.** A message is kept once per store under an ordinal id (`m1`, `m2`…), and a request lists the ids it was sent.
 *    The id is the position of the message's exact canonical form; there is no hash, so a short line cannot be guessed from it.
 *  - **Not readable by the model.** Nothing in the command bus, the agent's tools or the MCP server reaches a store.
 *
 * `omitText` makes the export meant for a bug report: every text the writer or the model wrote becomes `{omitted:{chars}}`, and a
 * reader should still look at it first. Profile and model names, session and turn ids, tool names, agent paths, risk, outcome, token
 * counts, finish reasons and every timing stay.
 *
 * ## Where the rest lives
 *
 * The module's files live in `trace/`: `records.ts` holds the record shapes and format constants, `cap.ts` the pruning caps
 * and byte arithmetic, `kinds.ts` one row per record kind (its required fields and its `omitText` rule), `omit.ts` the text
 * stubs, `store.ts` the in-memory store, `gateway.ts` the gateway observer and `parse.ts` the reader. This file re-exports
 * the module's public names, so every importer keeps the same path.
 */

export { TRACE_FORMAT, TRACE_REVIEWS, TRACE_VERSION } from './trace/records.js';
export type {
  CardTraceRecord,
  ContextRecord,
  HeaderRecord,
  HookTraceRecord,
  LadderRecord,
  MachineTraceRecord,
  MessageRecord,
  ModelQueuedRecord,
  ModelRequestRecord,
  ModelResponseRecord,
  Omitted,
  RuleApprovalRecord,
  Text,
  ToolCallRecord,
  ToolProgressRecord,
  ToolResultRecord,
  TraceExportOptions,
  TraceInput,
  TraceKind,
  TraceMessage,
  TraceRecord,
  TraceSink,
  TraceStore,
  TraceStoreOptions,
  TraceToolCall,
  TraceTry,
  TraceTurn,
  TurnEndRecord,
  TurnStartRecord,
} from './trace/records.js';

export { TRACE_MAX_BYTES, TRACE_MAX_TURNS, TRACE_RECORD_CAP } from './trace/cap.js';
export { REQUIRED_FIELDS, omitRecord } from './trace/kinds.js';
export { omitMessage } from './trace/omit.js';
export { createTraceStore } from './trace/store.js';
export { traceGateway } from './trace/gateway.js';
export { parseTrace } from './trace/parse.js';

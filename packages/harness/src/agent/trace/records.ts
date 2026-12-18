/**
 * The trace's record shapes — [agent-harness §5.2](docs/architecture/agent-harness.md): the constants that identify a
 * `caotang.trace/1` file and the interface of every record kind the file carries.
 *
 * `trace.ts` re-exports all of these as the module's public names. `trace/kinds.ts` says which fields each kind must
 * carry and how `omitText` stubs its text; `trace/parse.ts` reads a file back; `trace.schema.json` beside `trace.ts`
 * lists the same required fields, and the tests hold the schema and `REQUIRED_FIELDS` together.
 */

import type { CommandError } from '@caotang/bus';
import type { ChatMessage, ChatRole, FinishReason, TaskRole, ThinkingLevel } from '@caotang/gateway';

import type { LanguagePolicy } from '../context.js';
import type { CardRecord, TraceEntry, TurnReport } from '../events.js';
import type { SourcedRule } from '../../rules.js';

export const TRACE_FORMAT = 'caotang.trace/1' as const;
/** The record version every line carries. A reader refuses a trace whose major version it does not know. */
export const TRACE_VERSION = 1;
/** The group the calls made outside any turn (the coherence and encoding reviews) are kept in. */
export const TRACE_REVIEWS = 'reviews';

/** What an `omitText` export leaves where a text was: only how long it was. */
export interface Omitted {
  readonly omitted: { readonly chars: number };
}
export type Text = string | Omitted;

/** A message as recorded: a reasoning block's provider payload is its byte length only. */
export interface TraceMessage {
  readonly role: ChatRole;
  readonly content: Text;
  readonly toolCalls?: readonly { readonly id: string; readonly name: string; readonly argumentsJson: Text }[];
  readonly toolCallId?: string;
  readonly isError?: boolean;
  readonly reasoning?: readonly { readonly text: Text; readonly bytes?: number }[];
}

export interface TraceToolCall {
  readonly id: string;
  readonly name: string;
  readonly argumentsJson: Text;
}

export interface TraceTry {
  readonly attempt: number;
  readonly outcome: string;
  readonly status?: number;
  readonly errorKind?: string;
  readonly at: number;
}

interface Base {
  readonly v: typeof TRACE_VERSION;
  readonly seq: number;
  readonly at: number;
  readonly sessionId: string;
}

export interface HeaderRecord extends Base {
  readonly kind: 'header';
  readonly format: typeof TRACE_FORMAT;
  readonly app: string;
  readonly project: { readonly name: Text };
}
export interface TurnStartRecord extends Base {
  readonly kind: 'turn.start';
  readonly turnId: string;
  readonly intent: Text;
  /** The languages the turn pinned at its start (i18n §6.1), so a replay assembles the same system message. Absent: none were pinned. */
  readonly languages?: LanguagePolicy;
}
export interface MachineTraceRecord extends Base {
  readonly kind: 'machine';
  readonly turnId: string;
  readonly machine: string;
  readonly subjectId?: string;
  readonly from: string;
  readonly event: string;
  readonly to: string;
}
export interface MessageRecord extends Base {
  readonly kind: 'message';
  readonly id: string;
  readonly message: TraceMessage;
  readonly truncated?: { readonly chars: number };
}
export interface ModelRequestRecord extends Base {
  readonly kind: 'model.request';
  /** The gateway's own number for the call; a request and its response share it. */
  readonly callId: number;
  readonly turnId?: string;
  /** Which request of its turn this is (1-based), the key the loop's records use. Absent for a call made outside a turn. */
  readonly callIndex?: number;
  readonly agentPath?: string;
  readonly profileId: string;
  readonly preset?: string;
  readonly 'gen_ai.request.model': string;
  readonly role?: TaskRole;
  readonly thinking?: ThinkingLevel;
  /** The ids of the messages sent, in order (`message` records). */
  readonly messages: readonly string[];
  readonly tools?: readonly { readonly name: string }[];
  readonly responseFormat?: 'text' | 'json';
  /**
   * The JSON schema hint the request carried, so a replay sends the instruction the recording sent rather than a made-up one. Absent
   * when the request was `text`, or when a recording predates this field.
   */
  readonly responseFormatHint?: unknown;
}
export interface ModelResponseRecord extends Base {
  readonly kind: 'model.response';
  readonly callId: number;
  readonly turnId?: string;
  readonly callIndex?: number;
  readonly agentPath?: string;
  readonly firstTokenAt?: number;
  readonly finishedAt: number;
  readonly attempts: number;
  readonly tries: readonly TraceTry[];
  /** Each move to a fallback target, in order: which provider answered, and the fault that ended the attempt before it. */
  readonly fallbacks?: readonly { readonly from: { readonly profileId: string; readonly model: string }; readonly to: { readonly profileId: string; readonly model: string }; readonly reason: string; readonly at: number }[];
  readonly 'gen_ai.response.finish_reasons': readonly FinishReason[];
  readonly content: Text;
  readonly reasoningText?: Text;
  /** Opaque provider reasoning (signed thinking, encrypted content) is never kept, only how large it was. */
  readonly reasoningBlocks?: readonly { readonly bytes: number }[];
  readonly toolCalls?: readonly TraceToolCall[];
  readonly 'gen_ai.usage.input_tokens': number;
  readonly 'gen_ai.usage.output_tokens': number;
  /** Whether the tokens are the provider's or the local `ceil(chars/4)` estimate. */
  readonly usageSource: 'provider' | 'estimate';
  readonly error?: { readonly kind: string; readonly message: Text };
  readonly truncated?: { readonly chars: number };
}
/**
 * A call that ended while it waited for a slot on its profile (provider-gateway §4): nothing was sent and no key was read. It carries
 * no message, tool or text, only which call it was, how long it waited, and whether the caller aborted (`cancelled`) or stopped
 * reading (`abandoned`). No `model.request` or `model.response` shares its `callId`.
 */
export interface ModelQueuedRecord extends Base {
  readonly kind: 'model.queued';
  readonly callId: number;
  readonly turnId?: string;
  readonly callIndex?: number;
  readonly agentPath?: string;
  readonly profileId: string;
  readonly 'gen_ai.request.model': string;
  readonly role?: TaskRole;
  readonly outcome: 'cancelled' | 'abandoned';
  readonly waitedMs: number;
}
export interface ContextRecord extends Base {
  readonly kind: 'context';
  readonly turnId: string;
  /** The request this assembly was for. */
  readonly callIndex: number;
  readonly layers: readonly { readonly id: string; readonly tokens: number }[];
  readonly dropped: readonly Text[];
}
export interface ToolCallRecord extends Base {
  readonly kind: 'tool.call';
  readonly turnId: string;
  readonly callId: string;
  readonly tool: string;
  readonly risk: string;
  readonly agentPath?: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly truncated?: { readonly chars: number };
}
export interface ToolResultRecord extends Base {
  readonly kind: 'tool.result';
  readonly turnId: string;
  readonly callId: string;
  readonly outcome: TraceEntry['outcome'];
  readonly code?: CommandError['code'];
  readonly startedAt?: number;
  readonly finishedAt: number;
  /** The body the model was handed back. Absent for a call whose result went to a delegated agent. */
  readonly body?: unknown;
  readonly truncated?: { readonly chars: number };
}
/** A server's progress report on an external call that was running, cleaned (mcp-client progress.ts). The message is the server's text, so an `omitText` export leaves it out. */
export interface ToolProgressRecord extends Base {
  readonly kind: 'tool.progress';
  readonly turnId: string;
  readonly callId: string;
  readonly progress: number;
  readonly total?: number;
  readonly message?: Text;
}
export interface CardTraceRecord extends Base {
  readonly kind: 'card';
  readonly turnId: string;
  readonly card: CardRecord;
}
export interface RuleApprovalRecord extends Base {
  readonly kind: 'rule.approved';
  readonly turnId: string;
  readonly callId: string;
  readonly tool: string;
  readonly rule: Omit<SourcedRule, 'note'> & { readonly note?: Text };
}
export interface LadderRecord extends Base {
  readonly kind: 'ladder';
  readonly turnId: string;
  readonly callId: string;
  readonly attempt: number;
  readonly reason: Text;
}
/** A hook spoke on a call (hooks.md §7): it warned, it blocked the step, or it added a note for the model. A hook that only allowed writes nothing. */
export interface HookTraceRecord extends Base {
  readonly kind: 'hook';
  readonly turnId: string;
  readonly hookId: string;
  readonly name: Text;
  readonly event: string;
  readonly tool: string;
  readonly callId?: string;
  readonly action: 'warn' | 'block' | 'context';
  /** The reason a warning or a block gave, or the note the model was handed. */
  readonly text: Text;
  readonly ms: number;
  /** The check threw, so the decision is the hook's failure and not a finding. */
  readonly failed?: Text;
}
export interface TurnEndRecord extends Base {
  readonly kind: 'turn.end';
  readonly turnId: string;
  /** The report the turn returned. In an `omitText` export its texts are stubs. */
  readonly report: TurnReport | Readonly<Record<string, unknown>>;
  readonly truncated?: { readonly chars: number };
}

export type TraceRecord =
  | HeaderRecord
  | TurnStartRecord
  | MachineTraceRecord
  | MessageRecord
  | ModelRequestRecord
  | ModelResponseRecord
  | ModelQueuedRecord
  | ContextRecord
  | ToolCallRecord
  | ToolResultRecord
  | ToolProgressRecord
  | CardTraceRecord
  | RuleApprovalRecord
  | LadderRecord
  | HookTraceRecord
  | TurnEndRecord;

export type TraceKind = TraceRecord['kind'];

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type Stamped = 'v' | 'seq' | 'sessionId';

/** What a producer hands the sink: a record without the fields the store stamps. A request carries its messages whole. */
export type TraceInput =
  | (Omit<ModelRequestRecord, Stamped | 'messages'> & { readonly messages: readonly ChatMessage[] })
  | DistributiveOmit<Exclude<TraceRecord, HeaderRecord | MessageRecord | ModelRequestRecord>, Stamped>;

export interface TraceSink {
  write(record: TraceInput): void;
}

export interface TraceTurn {
  /** The turn id, or {@link TRACE_REVIEWS} for the calls made outside a turn. */
  readonly turnId: string;
  readonly intent: string;
  readonly bytes: number;
  readonly records: number;
  readonly startedAt: number;
}

export interface TraceExportOptions {
  /** One turn (or {@link TRACE_REVIEWS}). Absent: every turn the store holds. */
  readonly turnId?: string;
  /** Texts become `{omitted:{chars}}`; structure, timing and counts stay. */
  readonly omitText?: boolean;
}

export interface TraceStore extends TraceSink {
  /** The turns held, oldest first, with the reviews group last when it has records. */
  turns(): readonly TraceTurn[];
  /** One turn's records in `seq` order, or every turn's. Messages are by id: see {@link TraceStore.message}. */
  records(turnId?: string): readonly TraceRecord[];
  /** A message a request lists. Absent when its turn was dropped. */
  message(id: string): TraceMessage | undefined;
  /** The characters cut from a message to keep its record within the cap, or 0 when none were (or the message is gone). */
  messageCut(id: string): number;
  /** The characters cut from the content of a message alone, which a view adds back to the content it shows. 0 when none were (or the message is gone). */
  messageContentCut(id: string): number;
  toJsonl(options?: TraceExportOptions): string;
  clear(): void;
  /** Serialised bytes held now. */
  readonly bytes: number;
  /** Told after every write and clear, so a view can redraw. Returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
}

export interface TraceStoreOptions {
  readonly sessionId: string;
  readonly maxTurns?: number;
  readonly maxBytes?: number;
  readonly recordCap?: number;
  /** Named in the header of an export. */
  readonly app?: string;
  readonly project?: () => string;
}

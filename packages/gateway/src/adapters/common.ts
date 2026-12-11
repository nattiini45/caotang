/**
 * What the three wire adapters share: the auth header a route sends its key in, the reading of a stream event's JSON, the
 * OpenAI usage envelope, the finish-reason tables and the schema hint (provider-gateway §3).
 */

import type { ChatRequest, FinishReason, ModelCaps, ReasoningBlock, ToolCall, Usage } from '../types.js';
import type { AdapterContext, CallSecrets, QuirkFlags } from './types.js';

/** A plain object, or undefined for anything else (null, an array, a primitive). */
export function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/** A token figure that is an amount: a number, finite and not below zero. Anything else is no usage. */
export const isAmount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** The `message` of a wire error object, when it carries a string one. */
export function errorMessage(error: unknown): string | undefined {
  const message = recordOf(error)?.message;
  return typeof message === 'string' ? message : undefined;
}

/** A stream's terminal fields: the tool calls and reasoning blocks it assembled, each only when there is one. */
export function terminalOf(toolCalls: ToolCall[], reasoning: ReasoningBlock[]): { toolCalls?: ToolCall[]; reasoning?: ReasoningBlock[] } {
  return { ...(toolCalls.length > 0 ? { toolCalls } : {}), ...(reasoning.length > 0 ? { reasoning } : {}) };
}

/** One stream event's JSON object, or undefined when the data is not a JSON object (the adapter reports it as malformed). */
export function eventRecord(data: string): Record<string, unknown> | undefined {
  try {
    return recordOf(JSON.parse(data));
  } catch {
    return undefined;
  }
}

type AuthScheme = NonNullable<QuirkFlags['auth']>;

/** The header each auth scheme carries the key in. */
const AUTH_HEADER: Record<AuthScheme, (key: string) => readonly [string, string]> = {
  bearer: (key) => ['authorization', `Bearer ${key}`],
  'x-api-key': (key) => ['x-api-key', key],
  'api-key': (key) => ['api-key', key],
};

/** The preset's protocol-version and static headers. */
export function presetHeaders(ctx: AdapterContext): Record<string, string> {
  return { ...(ctx.quirks.versionHeaders ?? {}), ...(ctx.quirks.extraHeaders ?? {}) };
}

/**
 * `headers`, then the key in the route's auth header (the preset's scheme, else `fallback`), then the profile's custom
 * headers: a generic profile's own headers are the escape hatch and may override any of the others.
 */
export function withAuth(headers: Record<string, string>, ctx: AdapterContext, secrets: CallSecrets, fallback: AuthScheme): Record<string, string> {
  const auth = secrets.apiKey === undefined || secrets.apiKey === '' ? [] : [AUTH_HEADER[ctx.quirks.auth ?? fallback](secrets.apiKey)];
  return { ...headers, ...Object.fromEntries(auth), ...Object.fromEntries((secrets.headers ?? []).map((h) => [h.name, h.value])) };
}

/** The table's own entry for a key off the wire, never one inherited from `Object.prototype`. */
export function ownValue<T>(table: Readonly<Record<string, T>>, key: unknown): T | undefined {
  return typeof key === 'string' && Object.hasOwn(table, key) ? table[key] : undefined;
}

/** A finish-reason reader over a route's table: a string the table does not name is an error, anything else no finish. */
export function finishReader(table: Readonly<Record<string, FinishReason>>): (raw: unknown) => FinishReason | undefined {
  return (raw) => (typeof raw !== 'string' ? undefined : ownValue(table, raw) ?? 'error');
}

/** §5's schema hint: the text a structured request's JSON schema rides in, or undefined for a plain request. */
export function schemaHint(req: Pick<ChatRequest, 'responseFormat'>): string | undefined {
  const format = req.responseFormat;
  return format === undefined || format === 'text' ? undefined : `Respond with JSON matching: ${JSON.stringify(format.jsonSchemaHint)}`;
}

/** The `strict` field a tool declaration carries when the row states one. */
export function strictOf(caps: ModelCaps): { strict?: boolean } {
  return caps.toolStrict === undefined ? {} : { strict: caps.toolStrict };
}

/**
 * A usage with whichever breakdown counts the provider reported, each a count no larger than the total it is part of. A figure
 * that is not a count, or that is larger than its total, is left out rather than trusted.
 */
export function withBreakdown(usage: Usage, raw: { readonly cached?: unknown; readonly written?: unknown; readonly reasoning?: unknown }): Usage {
  const count = (value: unknown, total: number): number | undefined => (isAmount(value) && value <= total ? value : undefined);
  const cached = count(raw.cached, usage.promptTokens);
  const written = count(raw.written, usage.promptTokens);
  const reasoning = count(raw.reasoning, usage.completionTokens);
  return {
    ...usage,
    ...(cached === undefined ? {} : { cachedPromptTokens: cached }),
    ...(written === undefined ? {} : { cacheWritePromptTokens: written }),
    ...(reasoning === undefined ? {} : { reasoningTokens: reasoning }),
  };
}

/** The OpenAI usage names, Chat Completions' first and the Responses format's second; each route reads its own first. */
const USAGE_NAMES = {
  prompt: ['prompt_tokens', 'input_tokens'],
  completion: ['completion_tokens', 'output_tokens'],
  promptDetails: ['prompt_tokens_details', 'input_tokens_details'],
  completionDetails: ['completion_tokens_details', 'output_tokens_details'],
} as const;

/**
 * The usage of an OpenAI-shaped envelope (Chat Completions or Responses). The breakdown is a subset of the two totals (issue
 * #78, step 2); Chat Completions also reads DeepSeek's `prompt_cache_hit_tokens` and OpenRouter's `cost`.
 */
export function openAiUsage(raw: unknown, route: 'chat' | 'responses'): Usage | undefined {
  const record = recordOf(raw);
  if (record === undefined) return undefined;
  const chat = route === 'chat';
  const ordered = (fields: readonly string[]): readonly string[] => (chat ? fields : [...fields].reverse());
  const first = (fields: readonly string[]): unknown => ordered(fields).map((field) => record[field]).find((value) => value !== undefined && value !== null);
  const details = (fields: readonly string[]): Record<string, unknown> | undefined =>
    ordered(fields).map((field) => recordOf(record[field])).find((value) => value !== undefined);
  const prompt = first(USAGE_NAMES.prompt);
  const completion = first(USAGE_NAMES.completion);
  if (!isAmount(prompt) || !isAmount(completion)) return undefined;
  const promptDetails = details(USAGE_NAMES.promptDetails);
  return withBreakdown(
    { promptTokens: prompt, completionTokens: completion, ...(chat && isAmount(record.cost) ? { providerCostUsd: record.cost } : {}) },
    {
      cached: promptDetails?.cached_tokens ?? (chat ? record.prompt_cache_hit_tokens : undefined),
      written: promptDetails?.cache_write_tokens,
      reasoning: details(USAGE_NAMES.completionDetails)?.reasoning_tokens,
    },
  );
}

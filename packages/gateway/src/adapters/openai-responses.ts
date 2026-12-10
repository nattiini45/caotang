/**
 * The `openai-responses` adapter — OpenAI Responses and compatible routes (OpenAI,
 * Meta/Muse, xAI, and gateways that expose the Responses format).
 *
 * The format differs from Chat Completions in every way the adapter owns: messages
 * are `input` items, system text rides in `instructions`, tools are flat
 * `{type:'function'}` entries, tool results are `function_call_output` items, and the
 * stream is named `response.*` events rather than `choices[].delta` chunks.
 *
 * Statefulness is a preset quirk (`quirks.stateless`), not a format assumption. The
 * shipped routes all resend full history: OpenAI and xAI send `store: false`, which
 * makes `previous_response_id` unusable, and Muse replays reasoning through
 * `include: ['reasoning.encrypted_content']`, whose encrypted blocks are stored on
 * `ReasoningBlock.raw` and resent verbatim.
 */

import { tokensForChars } from '@caotang/codex';

import type { SseEvent } from '../sse.js';
import { assertValidMessage, dataUrlOf, imagePartsOf, textOf } from '../parts.js';
import type { FinishReason, ReasoningBlock, ToolCall } from '../types.js';
import { boundaryIndex, partsOf, type CacheSettings } from './cache.js';
import { eventRecord, openAiUsage, ownValue, presetHeaders, recordOf, schemaHint, strictOf, withAuth } from './common.js';
import { applyEffort } from './effort.js';
import { parseModels } from './models.js';
import type { BodyInput, ProviderAdapter, StreamParser, StreamPiece } from './types.js';

/** OpenAI's explicit breakpoint on an `input_text` block (GPT-5.6 and later). The lifetime is the request's, the 30-minute default. */
const BREAKPOINT = { mode: 'explicit' } as const;

/**
 * System messages gather into `instructions`; the rest become input items.
 *
 * Cached (provider-gateway §3), the schema hint moves after the system text, so a structured call and a plain one of the same
 * kind share their prefix. On an `explicit` row the system text cannot stay in `instructions`, which takes no breakpoint: it
 * becomes a developer message of `input_text` parts with a breakpoint on its last part, the hint a second developer message,
 * and the first user message that marks a boundary is sent as parts with a breakpoint on that part. Implicit caching stays on,
 * so the growing thread is cached as well. Each breakpoint is sent only when the prefix it closes reaches the row's minimum.
 */
function wireInput(req: BodyInput['req'], cache?: CacheSettings): { instructions?: string; input: unknown[] } {
  const instructions: string[] = [];
  const input: unknown[] = [];

  const hint = schemaHint(req);
  if (hint !== undefined && cache === undefined) instructions.push(hint);

  const explicit = cache?.style === 'explicit' ? cache : undefined;
  const systems = req.messages.filter((m) => m.role === 'system');
  let prefixChars = 0;
  if (explicit !== undefined && systems.length > 0) {
    const parts = systems.flatMap((m) => partsOf(m));
    prefixChars = parts.reduce((sum, part) => sum + part.text.length, 0);
    const marked = tokensForChars(prefixChars) >= explicit.minTokens;
    input.push({
      role: 'developer',
      content: parts.map((part, index) => ({
        type: 'input_text',
        text: part.text,
        ...(marked && index === parts.length - 1 ? { prompt_cache_breakpoint: BREAKPOINT } : {}),
      })),
    });
  }
  if (hint !== undefined && explicit !== undefined) {
    input.push({ role: 'developer', content: [{ type: 'input_text', text: hint }] });
    prefixChars += hint.length;
  }
  let boundaryPlaced = false;

  for (const m of req.messages) {
    assertValidMessage(m, 'openai-responses');
    if (m.role === 'system') {
      if (explicit === undefined) instructions.push(textOf(m.content));
      continue;
    }
    if (m.role === 'tool') {
      input.push({ type: 'function_call_output', call_id: m.toolCallId, output: textOf(m.content) });
      continue;
    }
    if (m.role === 'assistant') {
      // Reasoning items replay verbatim (encrypted content included) before the message.
      for (const block of m.reasoning ?? []) {
        if (block.raw !== undefined && typeof block.raw === 'object') input.push(block.raw);
      }
      input.push({
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: textOf(m.content) }],
      });
      for (const call of m.toolCalls ?? []) {
        input.push({ type: 'function_call', call_id: call.id, name: call.name, arguments: call.argumentsJson });
      }
      continue;
    }
    // Only a string user message can carry the cache breakpoint; one with image parts goes as its own blocks.
    const parts = explicit === undefined || boundaryPlaced || typeof m.content !== 'string' ? [] : partsOf(m);
    const at = boundaryIndex(parts);
    if (explicit !== undefined && at >= 0) {
      boundaryPlaced = true;
      const chars = prefixChars + parts.slice(0, at + 1).reduce((sum, part) => sum + part.text.length, 0);
      const marked = tokensForChars(chars) >= explicit.minTokens;
      input.push({
        role: 'user',
        content: parts.map((part, index) => ({
          type: 'input_text',
          text: part.text,
          ...(marked && index === at ? { prompt_cache_breakpoint: BREAKPOINT } : {}),
        })),
      });
    } else {
      // A user message's part array becomes the route's input blocks (input_text + input_image);
      // a string, or a text-only array, stays its input_text.
      const images = imagePartsOf(m.content);
      const content =
        typeof m.content === 'string' || images.length === 0
          ? [{ type: 'input_text', text: textOf(m.content) }]
          : m.content.map((part) =>
              part.type === 'text' ? { type: 'input_text', text: part.text } : { type: 'input_image', image_url: dataUrlOf(part) },
            );
      input.push({ role: 'user', content });
    }
    prefixChars += textOf(m.content).length;
  }
  // An automatic row keeps `instructions`, with the hint after the system text rather than before it.
  if (hint !== undefined && cache !== undefined && explicit === undefined) instructions.push(hint);
  return { instructions: instructions.length > 0 ? instructions.join('\n\n') : undefined, input };
}

function responsesStreamParser(): StreamParser {
  const calls = new Map<string, ToolCall>();
  const order: string[] = [];
  const reasoning: ReasoningBlock[] = [];
  let reasoningText = '';

  const recordCall = (item: Record<string, unknown>): void => {
    if (item.type !== 'function_call') return;
    // Deltas accumulate under `item_id`; the call's own id on the wire is `call_id`. Key the map by the item id
    // (the two differ on the real wire — `fc_…` vs `call_…`) and emit `call_id` as the ToolCall's id, since a
    // `function_call_output` reply refers to it.
    const key =
      typeof item.id === 'string' && item.id !== '' ? item.id : typeof item.call_id === 'string' ? item.call_id : undefined;
    if (key === undefined || key === '') return;
    const callId = typeof item.call_id === 'string' && item.call_id !== '' ? item.call_id : key;
    const existing = calls.get(key);
    calls.set(key, {
      id: callId,
      name: typeof item.name === 'string' ? item.name : existing?.name ?? '',
      argumentsJson:
        typeof item.arguments === 'string' && item.arguments !== '' ? item.arguments : (existing?.argumentsJson ?? ''),
    });
    if (!order.includes(key)) order.push(key);
  };

  const recordReasoning = (item: Record<string, unknown>): void => {
    if (item.type !== 'reasoning') return;
    const summary = Array.isArray(item.summary)
      ? item.summary
          .map((s) => (typeof s === 'object' && s !== null ? (s as Record<string, unknown>).text : undefined))
          .filter((t): t is string => typeof t === 'string')
          .join('')
      : '';
    reasoning.push({ text: summary !== '' ? summary : reasoningText, raw: item });
    reasoningText = '';
  };

  const reasoningDelta = (record: Record<string, unknown>): StreamPiece[] => {
    if (typeof record.delta !== 'string' || record.delta === '') return [];
    reasoningText += record.delta;
    return [{ reasoning: record.delta }];
  };
  /** The response ended: its usage, when it reports one, then the finish and the end of the stream. */
  const ended = (record: Record<string, unknown>, finish: FinishReason): StreamPiece[] => {
    const usage = openAiUsage(recordOf(record.response)?.usage, 'responses');
    return [...(usage === undefined ? [] : [{ usage }]), { finish }, { done: true }];
  };
  /** The pieces each named event contributes; an event this table does not name contributes none. */
  const handlers: Readonly<Record<string, (record: Record<string, unknown>, data: string) => StreamPiece[]>> = {
    'response.output_text.delta': (record) => (typeof record.delta === 'string' && record.delta !== '' ? [{ text: record.delta }] : []),
    'response.reasoning_text.delta': reasoningDelta,
    'response.reasoning_summary_text.delta': reasoningDelta,
    'response.function_call_arguments.delta': (record) => {
      const itemId = typeof record.item_id === 'string' ? record.item_id : '';
      const acc = calls.get(itemId) ?? { id: itemId, name: '', argumentsJson: '' };
      acc.argumentsJson += typeof record.delta === 'string' ? record.delta : '';
      calls.set(itemId, acc);
      if (!order.includes(itemId)) order.push(itemId);
      return [];
    },
    'response.output_item.done': (record) => {
      if (typeof record.item === 'object' && record.item !== null) {
        recordCall(record.item as Record<string, unknown>);
        recordReasoning(record.item as Record<string, unknown>);
      }
      return [];
    },
    'response.completed': (record) => ended(record, order.length > 0 ? 'tool_calls' : 'stop'),
    'response.incomplete': (record) => ended(record, 'length'),
    'response.failed': (record) => {
      const message = recordOf(recordOf(record.response)?.error)?.message;
      return [{ error: typeof message === 'string' ? message : 'the response failed' }];
    },
    error: (record, data) => {
      const message = recordOf(record.error)?.message;
      return [{ error: typeof message === 'string' ? message : data }];
    },
  };

  return {
    push(ev: SseEvent): StreamPiece[] {
      const data = ev.data;
      if (data === '[DONE]') return [{ done: true }];
      const record = eventRecord(data);
      if (record === undefined) return [{ malformed: data }];
      return ownValue(handlers, typeof record.type === 'string' ? record.type : ev.event)?.(record, data) ?? [];
    },
    finish() {
      const toolCalls = order.map((id) => calls.get(id)).filter((c): c is ToolCall => c !== undefined && c.id !== '');
      const reasoningOut = [...reasoning];
      if (reasoningText !== '') reasoningOut.push({ text: reasoningText });
      return {
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
        ...(reasoningOut.length > 0 ? { reasoning: reasoningOut } : {}),
      };
    },
  };
}

export const openaiResponsesAdapter: ProviderAdapter = {
  id: 'openai-responses',

  completePath: () => '/responses',
  modelsPath: () => '/models',

  headers(ctx, secrets) {
    return withAuth(presetHeaders(ctx), ctx, secrets, 'bearer');
  },

  buildBody(input: BodyInput): Record<string, unknown> {
    const { req, ctx, temperature, effective } = input;
    const maxTokens = effective.maxTokens;
    const { instructions, input: items } = wireInput(req, input.cache);
    const deny = new Set(ctx.caps.denylist ?? []);
    const body: Record<string, unknown> = {
      model: ctx.model,
      input: items,
      stream: true,
    };
    if (instructions !== undefined) body.instructions = instructions;
    if (maxTokens > 0) body.max_output_tokens = maxTokens;
    if (temperature !== undefined && !deny.has('temperature')) body.temperature = temperature;
    // Responses takes JSON mode as a text format; the schema hint in the input names JSON, which the API requires.
    if (input.jsonObject && ctx.caps.jsonObject === true && !deny.has('text')) body.text = { format: { type: 'json_object' } };
    if (req.tools !== undefined && req.tools.length > 0 && !deny.has('tools')) {
      body.tools = req.tools.map((tool) => ({
        type: 'function',
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
        ...strictOf(ctx.caps),
      }));
      body.tool_choice = req.toolChoice === 'none' ? 'none' : 'auto';
    }
    // A row that caches by itself (before GPT-5.6) is routed to its cache by a stable key: a hash, never a project name.
    if (input.cache?.style === 'automatic') body.prompt_cache_key = input.cache.key;
    if (ctx.quirks.store === true) body.store = false;
    if (ctx.quirks.includeEncryptedReasoning === true) body.include = ['reasoning.encrypted_content'];
    applyEffort(body, ctx.caps.effortStyle, effective.level, ctx.caps, effective.budget);
    return body;
  },

  createStreamParser() {
    return responsesStreamParser();
  },

  parseModels,
};

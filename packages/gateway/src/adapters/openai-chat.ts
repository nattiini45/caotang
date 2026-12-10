/**
 * The `openai-chat` adapter — OpenAI Chat Completions and every compatible route.
 *
 * This is the wire format the gateway has always spoken, so the body's core shape is
 * unchanged: `{model, messages, temperature, <cap field>, stream, stream_options}`.
 * On top of it the adapter adds the fields a preset or capability row asks for:
 * `tools`/`tool_choice` for native function calling, the effort fields `applyEffort`
 * maps per style, and `store`/denylist quirks.
 *
 * Streaming: `choices[0].delta` carries `content` text, `reasoning_content` (and its
 * aliases) thinking text, and `tool_calls` fragments keyed by `index`, assembled into
 * `ToolCall`s at finish. `[DONE]` ends the stream.
 *
 * Replay: an assistant message's `toolCalls` become `tool_calls` wire entries; a `tool`
 * message becomes `{role:'tool', tool_call_id, content}`; reasoning replays per the
 * model's `replayStyle` — `content-field` writes it back as `reasoning_content`,
 * `think-tags` wraps it into the content, `text` drops it (the common compat default).
 */

import type { SseEvent } from '../sse.js';
import { assertValidMessage, dataUrlOf, imagePartsOf, textOf } from '../parts.js';
import type { ChatMessage, ContentPart, ModelCaps, ReasoningBlock, ToolCall } from '../types.js';
import { eventRecord, finishReader, openAiUsage, presetHeaders, recordOf, schemaHint, strictOf, withAuth } from './common.js';
import { applyEffort } from './effort.js';
import { parseModels } from './models.js';
import type { BodyInput, ProviderAdapter, StreamParser, StreamPiece } from './types.js';

export { withBreakdown } from './common.js';

type WireMessage = Record<string, unknown>;

/** §3's mapping, extended: `tool_calls` now reports itself rather than folding into 'stop'. */
export const mapFinishReason = finishReader({ stop: 'stop', function_call: 'stop', tool_calls: 'tool_calls', length: 'length' });

interface ReasoningReplay {
  reasoning_content?: string;
  contentPrefix?: string;
}

/** One assistant message's reasoning as the replay style writes it back onto the wire message. */
function replayReasoning(msg: ChatMessage, style: string | undefined): ReasoningReplay {
  const text = (msg.reasoning ?? []).map((b) => b.text).join('');
  if (text === '') return {};
  if (style === 'content-field') return { reasoning_content: text };
  if (style === 'think-tags') return { contentPrefix: `<think>${text}</think>` };
  return {};
}

/** The messages array, with §5's schema-hint system message appended when one is set. */
export function wireMessages(req: Pick<BodyInput['req'], 'messages' | 'responseFormat'>, caps: { replayStyle?: string }): WireMessage[] {
  const messages: WireMessage[] = req.messages.map((m) => {
    assertValidMessage(m, 'openai-chat');
    const wire: WireMessage = { role: m.role };
    if (m.role === 'tool') {
      wire.tool_call_id = m.toolCallId;
      wire.content = textOf(m.content);
      return wire;
    }
    const replay = m.role === 'assistant' ? replayReasoning(m, caps.replayStyle) : {};
    const prefix = replay.contentPrefix ?? '';
    // A string content is sent as the string it always was; a part array with images becomes the
    // route's content blocks (text + image_url data URLs), a text-only array its joined string.
    wire.content = typeof m.content === 'string' ? prefix + m.content : chatContentOf(m.content, prefix);
    if (replay.reasoning_content !== undefined) wire.reasoning_content = replay.reasoning_content;
    if (m.toolCalls !== undefined && m.toolCalls.length > 0) {
      wire.tool_calls = m.toolCalls.map((call) => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: call.argumentsJson },
      }));
      if (textOf(m.content) === '' && prefix === '') wire.content = null;
    }
    return wire;
  });
  const hint = schemaHint(req);
  if (hint !== undefined) messages.push({ role: 'system', content: hint });
  return messages;
}

/** A part array onto Chat Completions content: blocks when it carries images, else the joined text. */
function chatContentOf(content: readonly ContentPart[], prefix: string): string | unknown[] {
  if (imagePartsOf(content).length === 0) return prefix + textOf(content);
  const blocks: unknown[] = [];
  if (prefix !== '') blocks.push({ type: 'text', text: prefix });
  for (const part of content) {
    blocks.push(part.type === 'text' ? { type: 'text', text: part.text } : { type: 'image_url', image_url: { url: dataUrlOf(part) } });
  }
  return blocks;
}

/** Chat-Completions tools are nested under `function`. */
function wireTools(req: BodyInput['req'], caps: ModelCaps): unknown[] | undefined {
  if (req.tools === undefined || req.tools.length === 0) return undefined;
  return req.tools.map((tool) => ({
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: tool.parameters, ...strictOf(caps) },
  }));
}

function errorText(error: unknown): string {
  if (typeof error === 'string') return error;
  const message = recordOf(error)?.message;
  if (typeof message === 'string') return message;
  return JSON.stringify(error) ?? 'unknown error';
}

/** The reasoning channel's field names across chat-compatible providers. */
const REASONING_FIELDS = ['reasoning_content', 'reasoning'] as const;

interface ToolCallAcc {
  id: string;
  name: string;
  args: string;
}

function chatStreamParser(): StreamParser {
  const calls = new Map<number, ToolCallAcc>();
  let reasoningText = '';

  /** Folds one `tool_calls` fragment into the call at its index. */
  const addFragment = (entry: unknown): void => {
    if (typeof entry !== 'object' || entry === null) return;
    const raw = entry as Record<string, unknown>;
    const index = typeof raw.index === 'number' ? raw.index : 0;
    const acc = calls.get(index) ?? { id: '', name: '', args: '' };
    if (typeof raw.id === 'string' && raw.id !== '') acc.id = raw.id;
    const fn = recordOf(raw.function);
    if (typeof fn?.name === 'string') acc.name += fn.name;
    if (typeof fn?.arguments === 'string') acc.args += fn.arguments;
    calls.set(index, acc);
  };

  return {
    push(ev: SseEvent): StreamPiece[] {
      const data = ev.data;
      if (data === '[DONE]') return [{ done: true }];
      const record = eventRecord(data);
      if (record === undefined) return [{ malformed: data }];
      const pieces: StreamPiece[] = [];

      if (record.error !== undefined && record.error !== null) pieces.push({ error: errorText(record.error) });
      const usage = openAiUsage(record.usage, 'chat');
      if (usage !== undefined) pieces.push({ usage });

      const choice = recordOf(Array.isArray(record.choices) ? record.choices[0] : undefined);
      if (choice === undefined) return pieces;
      const delta = recordOf(choice.delta);
      if (delta !== undefined) {
        if (typeof delta.content === 'string' && delta.content.length > 0) pieces.push({ text: delta.content });
        for (const field of REASONING_FIELDS) {
          const value = delta[field];
          if (typeof value === 'string' && value.length > 0) {
            reasoningText += value;
            pieces.push({ reasoning: value });
          }
        }
        if (Array.isArray(delta.tool_calls)) for (const entry of delta.tool_calls) addFragment(entry);
      }
      const finish = mapFinishReason(choice.finish_reason);
      if (finish !== undefined) pieces.push({ finish });
      return pieces;
    },
    finish() {
      const toolCalls: ToolCall[] = [...calls.entries()]
        .sort(([a], [b]) => a - b)
        .map(([, acc]) => ({ id: acc.id, name: acc.name, argumentsJson: acc.args }));
      const reasoning: ReasoningBlock[] = reasoningText === '' ? [] : [{ text: reasoningText }];
      return {
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
        ...(reasoning.length > 0 ? { reasoning } : {}),
      };
    },
  };
}

export const openaiChatAdapter: ProviderAdapter = {
  id: 'openai-chat',

  completePath: () => '/chat/completions',
  modelsPath: () => '/models',

  headers(ctx, secrets) {
    return withAuth(presetHeaders(ctx), ctx, secrets, 'bearer');
  },

  buildBody({ req, ctx, temperature, effective, jsonObject }): Record<string, unknown> {
    const deny = new Set(ctx.caps.denylist ?? []);
    const body: Record<string, unknown> = {
      model: ctx.model,
      messages: wireMessages(req, ctx.caps),
      stream: true,
    };
    if (!deny.has('stream_options')) body.stream_options = { include_usage: true };
    if (temperature !== undefined && !deny.has('temperature')) body.temperature = temperature;
    const maxTokens = effective.maxTokens;
    if (maxTokens > 0) {
      body[ctx.quirks.maxTokensField ?? (deny.has('max_tokens') ? 'max_completion_tokens' : 'max_tokens')] = maxTokens;
    }
    if (req.stop !== undefined && req.stop.length > 0 && !deny.has('stop')) body.stop = [...req.stop];
    if (jsonObject && ctx.caps.jsonObject !== false) body.response_format = { type: 'json_object' };
    const tools = wireTools(req, ctx.caps);
    if (tools !== undefined && !deny.has('tools')) {
      body.tools = tools;
      body.tool_choice = req.toolChoice === 'none' ? 'none' : 'auto';
    }
    applyEffort(body, ctx.caps.effortStyle, effective.level, ctx.caps, effective.budget);
    return body;
  },

  createStreamParser() {
    return chatStreamParser();
  },

  parseModels,
};

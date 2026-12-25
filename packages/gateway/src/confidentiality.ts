/**
 * Confidentiality mode — [provider-gateway.md §10](docs/architecture/provider-gateway.md): a project's local-only
 * provider lock and its optional pseudonym map, applied by the gateway around every request.
 *
 * The policy is the app's reading of the open project's `confidentiality` hooks (hooks.md §2, §5). The gateway
 * knows nothing of hooks or projects: it asks for the policy before each call. A locked call is refused before the
 * key is revealed or a socket opens unless its target profile is a local model server (or the mock, which makes no
 * network call). On a cloud call each party name in the request is replaced with its pseudonym, and the pseudonyms
 * the reply streams back are restored on their way to the caller; the trace and request log, which sit inside that
 * boundary, see the pseudonymised request and the provider's own pseudonyms. The map itself is never sent, logged
 * or attached to any error.
 */

import { hostOf, isLocalBase } from './base-url.js';
import { EgressDeniedError } from './errors.js';
import { presetForProfile } from './presets/index.js';
import type { ChatChunk, ChatMessage, ChatRequest, ProfileView, ReasoningBlock, ToolCall } from './types.js';

/** Pairs one pseudonym map may hold (hooks.md §5). */
export const PSEUDONYM_PAIRS_MAX = 100;
/** Characters in one side of a pseudonym pair (hooks.md §5). */
export const PSEUDONYM_TEXT_MAX = 120;

/** One entry of the map: the writer's text (`from`) and what a cloud provider sees instead (`to`). */
export interface PseudonymPair {
  readonly from: string;
  readonly to: string;
}

/** What confidentiality mode allows a provider call to do, read from the project's hooks before each call. */
export interface ConfidentialityPolicy {
  /** Refuse every call whose target is not Ollama, LM Studio or llama.cpp on this computer (or the mock provider, which sends nothing). */
  readonly localOnly: boolean;
  /** Party names replaced before a cloud call and restored in its reply. Empty when no map is set. */
  readonly pseudonyms: readonly PseudonymPair[];
}

/** Whether a profile sends nothing to another computer: the mock (no network) and the three local model presets on a loopback address. */
export function isLocalProvider(profile: ProfileView): boolean {
  if (profile.kind === 'mock') return true;
  const preset = presetForProfile(profile);
  return preset?.local !== undefined && isLocalBase(profile.baseUrl);
}

/** The refusal a local-only lock gives for a cloud profile. Names the profile and the local servers that are allowed. */
export function confidentialityRefusal(profile: ProfileView): string {
  const preset = presetForProfile(profile);
  const provider = preset?.local?.product ?? hostOf(profile.baseUrl);
  return `Confidentiality mode is on for this project, so Caotang only sends to Ollama, LM Studio or llama.cpp on this computer. The profile "${profile.name}" uses ${provider}, which is not a local model server. Switch to a local profile in Settings, or turn the confidentiality hook off.`;
}

/** Refuses a call the policy's local-only lock does not allow. Called before the egress check and the key reveal. */
export function assertLocalOnly(policy: ConfidentialityPolicy | undefined, profile: ProfileView): void {
  if (policy?.localOnly !== true || isLocalProvider(profile)) return;
  throw new EgressDeniedError(confidentialityRefusal(profile));
}

interface Mapping {
  readonly match: string;
  readonly write: string;
}

/** One-pass replacement: what a replacement writes is never looked at again, and the longest match wins at one character. */
function replaceMapped(text: string, ordered: readonly Mapping[]): string {
  if (text === '' || ordered.length === 0) return text;
  let out = '';
  let at = 0;
  while (at < text.length) {
    const found = ordered.find((entry) => text.startsWith(entry.match, at));
    if (found === undefined) {
      out += text.charAt(at);
      at += 1;
      continue;
    }
    out += found.write;
    at += found.match.length;
  }
  return out;
}

function ordered(pairs: readonly PseudonymPair[], direction: 'forward' | 'reverse'): readonly Mapping[] {
  const seen = new Set<string>();
  const out: Mapping[] = [];
  for (const pair of pairs) {
    const match = direction === 'forward' ? pair.from : pair.to;
    if (match === '') continue;
    if (seen.has(match)) continue;
    seen.add(match);
    out.push({ match, write: direction === 'forward' ? pair.to : pair.from });
  }
  return out.sort((one, two) => two.match.length - one.match.length);
}

/** `text` with every party name replaced by its pseudonym, longest first, in one pass. */
export function pseudonymiseText(text: string, pairs: readonly PseudonymPair[]): string {
  return replaceMapped(text, ordered(pairs, 'forward'));
}

/** `text` with every pseudonym restored to the party name, longest first, in one pass. */
export function restoreText(text: string, pairs: readonly PseudonymPair[]): string {
  return replaceMapped(text, ordered(pairs, 'reverse'));
}

function restoreToolCalls(toolCalls: readonly ToolCall[], pairs: readonly PseudonymPair[]): ToolCall[] {
  return toolCalls.map((call) => ({ ...call, argumentsJson: restoreText(call.argumentsJson, pairs) }));
}

function restoreReasoning(reasoning: readonly ReasoningBlock[], pairs: readonly PseudonymPair[]): ReasoningBlock[] {
  return reasoning.map((block) => ({ ...block, text: restoreText(block.text, pairs) }));
}

/** The request as a cloud provider sees it under the map: message text, parts, assistant tool-call arguments and reasoning display text. */
export function pseudonymiseMessages(messages: readonly ChatMessage[], pairs: readonly PseudonymPair[]): ChatMessage[] {
  if (pairs.length === 0) return [...messages];
  return messages.map((message) => {
    const content = typeof message.content === 'string'
      ? pseudonymiseText(message.content, pairs)
      : message.content.map((part) => (part.type === 'text' ? { ...part, text: pseudonymiseText(part.text, pairs) } : part));
    const parts = message.parts?.map((part) => ({ ...part, text: pseudonymiseText(part.text, pairs) }));
    const toolCalls = message.toolCalls?.map((call) => ({ ...call, argumentsJson: pseudonymiseText(call.argumentsJson, pairs) }));
    const reasoning = message.reasoning?.map((block) => ({ ...block, text: pseudonymiseText(block.text, pairs) }));
    return {
      ...message,
      content,
      ...(parts === undefined ? {} : { parts }),
      ...(toolCalls === undefined ? {} : { toolCalls }),
      ...(reasoning === undefined ? {} : { reasoning }),
    };
  });
}

/** A request with its messages pseudonymised; every other field is unchanged. */
export function pseudonymiseRequest(req: ChatRequest, pairs: readonly PseudonymPair[]): ChatRequest {
  return pairs.length === 0 ? req : { ...req, messages: pseudonymiseMessages(req.messages, pairs) };
}

interface Restorer {
  push(text: string): string;
  flush(): string;
}

/**
 * Buffers only the tail that could be the start of a pseudonym split across streaming chunks, so a restored name can
 * span a chunk boundary and ordinary text is not delayed by more than the longest pseudonym.
 */
function createRestorer(pairs: readonly PseudonymPair[]): Restorer {
  const mappings = ordered(pairs, 'reverse');
  const longest = mappings.reduce((max, entry) => Math.max(max, entry.match.length), 0);
  let carry = '';
  return {
    push(text: string): string {
      if (mappings.length === 0 || text === '') return restoreText(text, pairs);
      const work = carry + text;
      let keep = 0;
      if (longest > 1) {
        const upper = Math.min(longest - 1, work.length);
        for (const entry of mappings) {
          for (let len = Math.min(entry.match.length - 1, upper); len > keep; len -= 1) {
            if (entry.match.startsWith(work.slice(work.length - len))) {
              keep = len;
              break;
            }
          }
        }
      }
      carry = keep === 0 ? '' : work.slice(work.length - keep);
      return restoreText(keep === 0 ? work : work.slice(0, work.length - keep), pairs);
    },
    flush(): string {
      const out = restoreText(carry, pairs);
      carry = '';
      return out;
    },
  };
}

/** Restores the provider's pseudonyms in a streaming reply on its way to the caller. */
export interface RestoreStream {
  /** One provider chunk as zero or one restored chunk (plus a flushed tail appended to its terminal chunk). */
  step(chunk: ChatChunk): ChatChunk;
  /** The held tail at the end of a stream that ended without a terminal chunk; undefined when nothing is held. */
  end(): ChatChunk | undefined;
}

export function createRestoreStream(pairs: readonly PseudonymPair[]): RestoreStream {
  const text = createRestorer(pairs);
  const reasoning = createRestorer(pairs);
  return {
    step(chunk: ChatChunk): ChatChunk {
      const out: ChatChunk = { ...chunk };
      if (chunk.delta !== undefined) out.delta = text.push(chunk.delta);
      if (chunk.reasoningDelta !== undefined) out.reasoningDelta = reasoning.push(chunk.reasoningDelta);
      if (chunk.toolCalls !== undefined) out.toolCalls = restoreToolCalls(chunk.toolCalls, pairs);
      if (chunk.reasoning !== undefined) out.reasoning = restoreReasoning(chunk.reasoning, pairs);
      if (chunk.finishReason !== undefined) {
        const tail = text.flush();
        if (tail !== '') out.delta = (out.delta ?? '') + tail;
        const other = reasoning.flush();
        if (other !== '') out.reasoningDelta = (out.reasoningDelta ?? '') + other;
      }
      return out;
    },
    end(): ChatChunk | undefined {
      const tail = text.flush();
      const other = reasoning.flush();
      if (tail === '' && other === '') return undefined;
      return { ...(tail === '' ? {} : { delta: tail }), ...(other === '' ? {} : { reasoningDelta: other }) };
    },
  };
}

/**
 * Confidentiality mode — [provider-gateway.md §10](docs/architecture/provider-gateway.md): a project's local-only
 * provider lock and its optional pseudonym map, applied by the gateway around every request.
 *
 * The policy is the app's reading of the open project's `confidentiality` hooks (hooks.md §2, §5). The gateway
 * knows nothing of hooks or projects: it asks for the policy before each call. A locked call is refused before the
 * key is revealed or a socket opens unless its target profile is a local model server (or the mock, which makes no
 * network call). On a cloud call the map is applied around the request and the reply: party names are replaced before
 * the request leaves and the provider's pseudonyms are restored on their way back, while the trace and request log,
 * which sit inside that boundary, see only pseudonyms.
 *
 * Matching follows the codex and pattern-hook rule (`@caotang/codex` canonical form and simple case folding): a name
 * in any capitalisation and in NFC or NFD matches its map entry. A name whose edges are word-like needs a word
 * boundary on each side, with a character of an unsegmented script (Han, Hiragana, Katakana, Thai, Lao, Khmer,
 * Myanmar) beside it counting as a boundary; a name in such a script has no boundary to test and matches anywhere.
 * The map itself is never sent, logged or attached to an error.
 */

import { caseFold } from '@caotang/codex';
import { hostOf, isLocalBase } from './base-url.js';
import { EgressDeniedError } from './errors.js';
import { presetForProfile } from './presets/index.js';
import type { ChatChunk, ChatMessage, ChatRequest, ContentPart, ProfileView, ReasoningBlock, ToolCall, ToolDef } from './types.js';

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

/* ------------------------------------------------------------------ *
 * Matching: canonical form, case fold, word boundaries
 * ------------------------------------------------------------------ */

/** Canonical form of a name or pseudonym, folded the way codex and pattern hooks match text. */
function foldTerm(term: string): string {
  return caseFold(term.normalize('NFC').replace(/[‘’ʼ]/g, "'"));
}

/**
 * The searchable copy of a text: NFC, typographic apostrophes folded to a straight one, then simple case folding.
 * Both steps are length-preserving in UTF-16 code units after NFC, so an index in `search` is an index in `nfc`.
 */
function prepare(text: string): { readonly nfc: string; readonly search: string } {
  const nfc = text.normalize('NFC');
  return { nfc, search: caseFold(nfc.replace(/[‘’ʼ]/g, "'")) };
}

const WORD_CHAR = /^[\p{L}\p{Nd}\p{M}]$/u;
/** Scripts written without spaces: a name in one has no word boundary to look for. */
const UNSEGMENTED = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]$/u;

const isLow = (unit: number): boolean => unit >= 0xdc00 && unit <= 0xdfff;
const isHigh = (unit: number): boolean => unit >= 0xd800 && unit <= 0xdbff;

function pointBefore(text: string, at: number): number | undefined {
  if (at <= 0) return undefined;
  const unit = text.charCodeAt(at - 1);
  if (isLow(unit) && at >= 2 && isHigh(text.charCodeAt(at - 2))) return text.codePointAt(at - 2);
  return unit;
}

function pointAt(text: string, at: number): number | undefined {
  if (at >= text.length) return undefined;
  return text.codePointAt(at);
}

function edgeOpen(inside: number, outside: number | undefined): boolean {
  if (outside === undefined) return true;
  const outward = String.fromCodePoint(outside);
  const inward = String.fromCodePoint(inside);
  if (!WORD_CHAR.test(outward) || !WORD_CHAR.test(inward)) return true;
  return UNSEGMENTED.test(outward) || UNSEGMENTED.test(inward);
}

/**
 * Whether a match of `needle` at `at` in the folded text is a whole word: both edges sit on a boundary, or beside a
 * character of a script written without spaces (so "Elena在" and "AI in 我用AI写作" both match, while "Ann" does not
 * match inside "Annabel" and "X" does not match inside "XML").
 */
function wholeWordAt(text: string, at: number, needle: string): boolean {
  if (isLow(text.charCodeAt(at)) && at > 0 && isHigh(text.charCodeAt(at - 1))) return false;
  const end = at + needle.length;
  if (end < text.length && isLow(text.charCodeAt(end)) && isHigh(text.charCodeAt(end - 1))) return false;
  const first = needle.codePointAt(0) as number;
  const last = pointBefore(needle, needle.length) as number;
  return edgeOpen(first, pointBefore(text, at)) && edgeOpen(last, pointAt(text, end));
}

interface MatchRule {
  /** Canonical, folded form searched for. */
  readonly needle: string;
  /** What the match is replaced with. */
  readonly write: string;
}

function rulesOf(pairs: readonly PseudonymPair[], direction: 'forward' | 'reverse'): readonly MatchRule[] {
  const seen = new Set<string>();
  const out: MatchRule[] = [];
  for (const pair of pairs) {
    const term = direction === 'forward' ? pair.from : pair.to;
    if (term === '') continue;
    const needle = foldTerm(term);
    if (needle === '' || seen.has(needle)) continue;
    seen.add(needle);
    out.push({ needle, write: direction === 'forward' ? pair.to : pair.from });
  }
  // The longest match wins where several start at one character.
  return out.sort((one, two) => two.needle.length - one.needle.length || (one.needle < two.needle ? -1 : 1));
}

function hitAt(search: string, at: number, rules: readonly MatchRule[]): MatchRule | undefined {
  for (const rule of rules) {
    if (search.startsWith(rule.needle, at) && wholeWordAt(search, at, rule.needle)) return rule;
  }
  return undefined;
}

/** Applies `rules` across a whole text in one pass; what a replacement writes is never looked at again. */
function rewriteAll(text: string, rules: readonly MatchRule[]): string {
  if (text === '' || rules.length === 0) return text;
  const { nfc, search } = prepare(text);
  let possible = false;
  for (const rule of rules) {
    if (search.includes(rule.needle)) {
      possible = true;
      break;
    }
  }
  if (!possible) return text;
  let out = '';
  let copied = 0;
  let at = 0;
  while (at < search.length) {
    const hit = hitAt(search, at, rules);
    if (hit === undefined) {
      at += 1;
      continue;
    }
    out += nfc.slice(copied, at) + hit.write;
    at += hit.needle.length;
    copied = at;
  }
  if (copied === 0) return text;
  return out + nfc.slice(copied);
}

/** `text` with every party name replaced by its pseudonym, case- and composition-insensitively. */
export function pseudonymiseText(text: string, pairs: readonly PseudonymPair[]): string {
  return rewriteAll(text, rulesOf(pairs, 'forward'));
}

/** `text` with every pseudonym restored to the party name, case- and composition-insensitively. */
export function restoreText(text: string, pairs: readonly PseudonymPair[]): string {
  return rewriteAll(text, rulesOf(pairs, 'reverse'));
}

/* ------------------------------------------------------------------ *
 * Messages, tools and the rest of a request
 * ------------------------------------------------------------------ */

function restoreToolCalls(toolCalls: readonly ToolCall[], pairs: readonly PseudonymPair[]): ToolCall[] {
  return toolCalls.map((call) => ({ ...call, argumentsJson: restoreText(call.argumentsJson, pairs) }));
}

function restoreReasoning(reasoning: readonly ReasoningBlock[], pairs: readonly PseudonymPair[]): ReasoningBlock[] {
  return reasoning.map((block) => ({ ...block, text: restoreText(block.text, pairs) }));
}

function mapContent(content: string | readonly ContentPart[], pairs: readonly PseudonymPair[]): string | readonly ContentPart[] {
  if (typeof content === 'string') return pseudonymiseText(content, pairs);
  return content.map((part) => {
    if (part.type === 'text') return { ...part, text: pseudonymiseText(part.text, pairs) };
    return part.caption === undefined ? part : { ...part, caption: pseudonymiseText(part.caption, pairs) };
  });
}

/**
 * The request as a cloud provider sees it under the map: every message's text, text parts, image captions, cache
 * parts, assistant tool-call arguments and reasoning display text. Opaque `reasoning.raw` is checked by the caller.
 */
export function pseudonymiseMessages(messages: readonly ChatMessage[], pairs: readonly PseudonymPair[]): ChatMessage[] {
  if (pairs.length === 0) return [...messages];
  return messages.map((message) => {
    const content = mapContent(message.content, pairs);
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

/** Whether any string in a plain value (keys included) would change under the map. */
function holdsPartyName(value: unknown, pairs: readonly PseudonymPair[]): boolean {
  if (typeof value === 'string') return pseudonymiseText(value, pairs) !== value;
  if (Array.isArray(value)) return value.some((item: unknown) => holdsPartyName(item, pairs));
  if (value !== null && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).some(([key, item]) => pseudonymiseText(key, pairs) !== key || holdsPartyName(item, pairs));
  }
  return false;
}

/** Rewrites every string and object key of a JSON-shaped value through the map. */
function pseudonymiseJson(value: unknown, pairs: readonly PseudonymPair[]): unknown {
  if (typeof value === 'string') return pseudonymiseText(value, pairs);
  if (Array.isArray(value)) return value.map((item) => pseudonymiseJson(item, pairs));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[pseudonymiseText(key, pairs)] = pseudonymiseJson(item, pairs);
    return out;
  }
  return value;
}

function pseudonymiseTools(tools: readonly ToolDef[], pairs: readonly PseudonymPair[]): ToolDef[] {
  return tools.map((tool) => {
    if (pseudonymiseText(tool.name, pairs) !== tool.name) {
      throw new EgressDeniedError(
        `Confidentiality mode cannot send the tool "${tool.name}": its name carries a party name from the map, and rewriting a tool name would break the tool call. Rename the tool or remove that name from the party map.`,
      );
    }
    return { ...tool, description: pseudonymiseText(tool.description, pairs), parameters: pseudonymiseJson(tool.parameters, pairs) };
  });
}

/**
 * A request ready for a cloud provider under the map. Text that can be rewritten is rewritten; a tool name or opaque
 * `reasoning.raw` block that carries a party name is refused with an `EgressDeniedError` rather than sent.
 */
export function pseudonymiseRequest(req: ChatRequest, pairs: readonly PseudonymPair[]): ChatRequest {
  if (pairs.length === 0) return req;
  for (const message of req.messages) {
    for (const block of message.reasoning ?? []) {
      if (holdsPartyName(block.raw, pairs)) {
        throw new EgressDeniedError(
          'Confidentiality mode cannot send the recorded provider reasoning in this conversation: it carries a party name, and that opaque part cannot be rewritten without breaking it. Start a new conversation or turn the party map off.',
        );
      }
    }
  }
  const tools = req.tools === undefined ? undefined : pseudonymiseTools(req.tools, pairs);
  const responseFormat = typeof req.responseFormat === 'object'
    ? { jsonSchemaHint: pseudonymiseJson(req.responseFormat.jsonSchemaHint, pairs) as object }
    : req.responseFormat;
  const stop = req.stop?.map((sequence) => pseudonymiseText(sequence, pairs));
  return {
    ...req,
    messages: pseudonymiseMessages(req.messages, pairs),
    ...(tools === undefined ? {} : { tools }),
    ...(responseFormat === undefined ? {} : { responseFormat }),
    ...(stop === undefined ? {} : { stop }),
  };
}

/* ------------------------------------------------------------------ *
 * Streaming restoration of the provider's reply
 * ------------------------------------------------------------------ */

interface Restorer {
  push(text: string): string;
  flush(): string;
}

function rewriteStreaming(nfc: string, search: string, safeStart: number, rules: readonly MatchRule[]): { readonly emit: string; readonly rest: string } {
  let out = '';
  let copied = 0;
  let at = 0;
  while (at < safeStart) {
    const hit = hitAt(search, at, rules);
    if (hit === undefined) {
      at += 1;
      continue;
    }
    out += nfc.slice(copied, at) + hit.write;
    at += hit.needle.length;
    copied = at;
  }
  const emitEnd = Math.max(safeStart, copied);
  out += nfc.slice(copied, emitEnd);
  return { emit: out, rest: nfc.slice(emitEnd) };
}

/**
 * Buffers a tail long enough to hold a pseudonym split across streaming chunks (with room for decomposed characters),
 * so a restored name can span a chunk boundary. Only the held tail is delayed; the rest is restored as it arrives.
 */
function createRestorer(pairs: readonly PseudonymPair[]): Restorer {
  const rules = rulesOf(pairs, 'reverse');
  if (rules.length === 0) return { push: (text) => text, flush: () => '' };
  const longest = pairs.reduce((max, pair) => Math.max(max, foldTerm(pair.to).length), 0);
  const hold = longest * 4 + 16;
  let carry = '';
  return {
    push(text: string): string {
      if (text === '') return '';
      const nfc = (carry + text).normalize('NFC');
      if (nfc.length <= hold) {
        carry = nfc;
        return '';
      }
      let safeStart = nfc.length - hold;
      // Never split a surrogate pair between what is emitted and what is held.
      if (safeStart > 0 && isLow(nfc.charCodeAt(safeStart)) && isHigh(nfc.charCodeAt(safeStart - 1))) safeStart += 1;
      const { search } = prepare(nfc);
      const { emit, rest } = rewriteStreaming(nfc, search, safeStart, rules);
      carry = rest;
      return emit;
    },
    flush(): string {
      const out = rewriteAll(carry, rules);
      carry = '';
      return out;
    },
  };
}

/** Restores the provider's pseudonyms in a streaming reply on its way to the caller. */
export interface RestoreStream {
  /** One provider chunk with its text and reasoning deltas restored (the terminal chunk also flushes the held tail). */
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

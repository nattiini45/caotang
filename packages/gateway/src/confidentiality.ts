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
 * Matching normalises each base-character-and-combining-mark cluster to NFC and folds it to lower case (with the codex
 * apostrophe and final-sigma folds), so a name matches in any capitalisation and in NFC or NFD, and "İ" matches
 * "i" plus a combining dot. A name whose edges are word-like needs a word boundary on each side using the pattern
 * hook's character classes (letters, numbers, marks, underscore), with a character of an unsegmented script (Han,
 * Hiragana, Katakana, Thai, Lao, Khmer, Myanmar) beside it counting as a boundary; a name in such a script has no
 * boundary to test and matches anywhere. Matches are located in the folded search view and cut from the original
 * text, so text with no match passes through unchanged. The map itself is never sent, logged or attached to an error.
 */

import { containsIdentifierName, containsWholeWord, foldForMatch, wholeWordInFolded } from '@caotang/i18n';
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
  /**
   * Set when the merged policy cannot be used for a cloud call (two entries fold to the same side); a fixed sentence that
   * names no party. A local server call is not affected.
   */
  readonly refusal?: string;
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

/** Refuses a cloud call when the project's merged party map is unusable (two entries fold to the same side). Names no party. */
export function assertPolicyUsable(policy: ConfidentialityPolicy | undefined, profile: ProfileView): void {
  if (policy?.refusal === undefined || isLocalProvider(profile)) return;
  throw new EgressDeniedError(policy.refusal);
}

/* ------------------------------------------------------------------ *
 * Matching: canonical form, case fold, word boundaries
 * ------------------------------------------------------------------ */

/** A combining mark; kept with its base character in one cluster. */
const MARK = /^\p{M}$/u;
/** Hangul jamo take part in NFC composition with one another; keep a run of them in one cluster. */
const HANGUL_JAMO = /^[\u1100-\u11FF\uA960-\uA97F\uD7B0-\uD7FF]$/u;
/** A trailing-consonant jamo that composes onto a preceding LV Hangul syllable (가 + ᆨ = 각). */
const HANGUL_TRAILING_JAMO = /^[\u11A8-\u11C2]$/u;

/** Whether a code point is a precomposed Hangul LV syllable (a syllable with no trailing consonant). */
function isHangulLvSyllable(cp: number): boolean {
  return cp >= 0xac00 && cp <= 0xd7a3 && (cp - 0xac00) % 28 === 0;
}

/** Folds one term or cluster with the shared complete Unicode case fold and NFC normalisation. */
function foldSearch(text: string): string {
  return foldForMatch(text);
}

/** Canonical folded form of a name or pseudonym, matched the same way as text and validated the same way in hooks. */
function foldTerm(term: string): string {
  return foldSearch(term);
}

const isLow = (unit: number): boolean => unit >= 0xdc00 && unit <= 0xdfff;
const isHigh = (unit: number): boolean => unit >= 0xd800 && unit <= 0xdbff;

/**
 * The end of the cluster beginning at `start`: one base code point plus its combining marks, an LV Hangul syllable
 * with its following composable trailing jamo (가 + ᆨ = 각), and a Hangul jamo run (L + V + T). Kept in one cluster so
 * NFC composes canonically equivalent Korean the same way and the original span stays intact.
 */
function clusterEnd(text: string, start: number): number {
  const first = text.codePointAt(start) as number;
  let at = start + (first > 0xffff ? 2 : 1);
  const jamo = HANGUL_JAMO.test(String.fromCodePoint(first));
  let canTakeTrailing = isHangulLvSyllable(first);
  while (at < text.length) {
    const cp = text.codePointAt(at) as number;
    const ch = String.fromCodePoint(cp);
    let join = false;
    if (MARK.test(ch)) join = true;
    else if (jamo && HANGUL_JAMO.test(ch)) join = true;
    else if (canTakeTrailing && HANGUL_TRAILING_JAMO.test(ch)) {
      join = true;
      canTakeTrailing = false;
    }
    if (!join) break;
    at += cp > 0xffff ? 2 : 1;
  }
  return at;
}

interface Segment {
  readonly origStart: number;
  readonly origEnd: number;
  readonly searchStart: number;
  readonly searchEnd: number;
}

interface Prepared {
  readonly original: string;
  /** The folded search view: every cluster NFC-normalised and folded, concatenated. */
  readonly search: string;
  readonly segments: readonly Segment[];
}

function prepare(text: string): Prepared {
  const segments: Segment[] = [];
  let search = '';
  let origAt = 0;
  while (origAt < text.length) {
    const origEnd = clusterEnd(text, origAt);
    const folded = foldSearch(text.slice(origAt, origEnd).normalize('NFC'));
    const searchStart = search.length;
    search += folded;
    segments.push({ origStart: origAt, origEnd, searchStart, searchEnd: search.length });
    origAt = origEnd;
  }
  return { original: text, search, segments };
}

/** Whether a match of `needle` at `at` in the folded search text is a whole word (shared folded matcher). */
function wholeWordAt(text: string, at: number, needle: string): boolean {
  return wholeWordInFolded(text, at, needle);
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

interface Rewritten {
  /** The rewritten text from the start of the original through `emitEnd`. */
  readonly emit: string;
  /** Original code-unit index the emitted text ends at; the caller carries `original.slice(emitEnd)`. */
  readonly emitEnd: number;
}

/**
 * Rewrites the matches whose original start lies in [startOriginal, limitOriginal), cutting from the original text so
 * unmatched text is passed through unchanged. A match may extend past the limit (its whole original span is emitted).
 * The characters before startOriginal are left context only: they are never emitted or rewritten, but a match at
 * startOriginal sees its left neighbour there (the stream restorer passes the preceding character this way).
 */
function rewritePrepared(prepared: Prepared, rules: readonly MatchRule[], limitOriginal: number, startOriginal = 0): Rewritten {
  const { original, search, segments } = prepared;
  const limit = Math.min(limitOriginal, original.length);
  const start = Math.min(startOriginal, original.length);
  let out = '';
  let copied = start;
  let cursor = 0;
  while (cursor < segments.length && segments[cursor]!.origEnd <= start) cursor += 1;
  let at = cursor < segments.length ? segments[cursor]!.searchStart : search.length;
  while (at < search.length && cursor < segments.length) {
    while (cursor < segments.length && segments[cursor]!.searchEnd <= at) cursor += 1;
    if (cursor >= segments.length) break;
    const first = segments[cursor]!;
    if (first.origStart >= limit) break;
    const hit = hitAt(search, at, rules);
    if (hit === undefined) {
      at += 1;
      continue;
    }
    const end = at + hit.needle.length;
    // A replacement replaces whole clusters: a match that starts or ends inside one cannot be cut safely.
    if (at !== first.searchStart) {
      at += 1;
      continue;
    }
    let last = cursor;
    while (last < segments.length && segments[last]!.searchEnd < end) last += 1;
    if (last >= segments.length || segments[last]!.searchEnd !== end) {
      at += 1;
      continue;
    }
    const origStart = first.origStart;
    const origEnd = segments[last]!.origEnd;
    if (origStart >= limit) break;
    out += original.slice(copied, origStart) + hit.write;
    copied = origEnd;
    at = end;
    cursor = last + 1;
  }
  const emitEnd = Math.max(limit, copied);
  out += original.slice(copied, emitEnd);
  return { emit: out, emitEnd };
}

/** Applies `rules` across a whole text in one pass; what a replacement writes is never looked at again. */
function rewriteAll(text: string, rules: readonly MatchRule[]): string {
  if (text === '' || rules.length === 0) return text;
  const prepared = prepare(text);
  let possible = false;
  for (const rule of rules) {
    if (prepared.search.includes(rule.needle)) {
      possible = true;
      break;
    }
  }
  if (!possible) return text;
  return rewritePrepared(prepared, rules, text.length).emit;
}

/**
 * Refuses a forward rewrite whose result still contains a protected name: a replacement can form another protected name
 * with the text beside it (Jane → Alice beside "Smith" where "Alice Smith" is protected). The message names no party.
 */
function assertNoProtectedName(text: string, pairs: readonly PseudonymPair[]): void {
  for (const pair of pairs) {
    if (pair.from !== '' && containsWholeWord(text, pair.from)) {
      throw new EgressDeniedError(
        'Confidentiality mode cannot send this text: replacing a protected name would form another protected name with the text beside it. Change the party map or rephrase the text; it was not sent.',
      );
    }
  }
}

/** `text` with every party name replaced by its pseudonym, case- and composition-insensitively; other text is untouched. */
export function pseudonymiseText(text: string, pairs: readonly PseudonymPair[]): string {
  const out = rewriteAll(text, rulesOf(pairs, 'forward'));
  // Checked after a forward substitution only; reverse restoration is never guarded (a real name may contain an alias).
  if (out !== text) assertNoProtectedName(out, pairs);
  return out;
}

/** `text` with every pseudonym restored to the party name, case- and composition-insensitively; other text is untouched. */
export function restoreText(text: string, pairs: readonly PseudonymPair[]): string {
  return rewriteAll(text, rulesOf(pairs, 'reverse'));
}

/* ------------------------------------------------------------------ *
 * Messages, tools and the rest of a request
 * ------------------------------------------------------------------ */

/**
 * Rewrites every string value of a JSON-shaped schema or argument object; a key that would change is refused, because
 * changing a key drops or merges properties (and a case- or pseudonym-collision would do so silently).
 */
/**
 * Whether an identifier (a tool name, a schema or argument key) carries a party name. Underscores outside the candidate
 * are boundaries (so `mcp__Acme__read` and `Elena_1` are caught) while underscores inside a protected name stay literal
 * (so `Acme_Corp` is caught in `mcp__Acme_Corp__read`). Applies to tool names and JSON keys alike.
 */
function identifierHoldsName(identifier: string, pairs: readonly PseudonymPair[]): boolean {
  return pairs.some((pair) => containsIdentifierName(identifier, pair.from));
}

function rewriteJsonValue(value: unknown, pairs: readonly PseudonymPair[], site: string): unknown {
  if (typeof value === 'string') return pseudonymiseText(value, pairs);
  if (Array.isArray(value)) return value.map((item) => rewriteJsonValue(item, pairs, site));
  if (value !== null && typeof value === 'object') {
    // Null prototype so a member literally named __proto__ stays an own data property (and is kept by JSON.stringify).
    const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (identifierHoldsName(key, pairs) || pseudonymiseText(key, pairs) !== key) {
        // Never echo the key or the name: this message is stored on the turn and rendered into a later request.
        throw new EgressDeniedError(
          `Confidentiality mode cannot send ${site}: one of its keys carries a party name (or would collide with another key after replacement), and rewriting a key would drop data. Rename the key or remove that name from the party map.`,
        );
      }
      out[key] = rewriteJsonValue(item, pairs, site);
    }
    return out;
  }
  return value;
}

interface JsonTextRewrite {
  readonly value: (decoded: string) => string;
  readonly key?: (decoded: string) => void;
  readonly duplicate?: (key: string) => void;
}

/** Walks valid JSON text, rewriting decoded string values and preserving every other token (numbers included) verbatim. */
function rewriteJsonTokens(text: string, rewrite: JsonTextRewrite): string {
  const out: string[] = [];
  let i = 0;
  const skipSpace = (): void => {
    while (i < text.length) {
      const ch = text[i];
      if (ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t') {
        out.push(ch);
        i += 1;
      } else break;
    }
  };
  const readRawString = (): string => {
    const start = i;
    i += 1;
    while (i < text.length) {
      const ch = text[i];
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '"') {
        i += 1;
        return text.slice(start, i);
      }
      i += 1;
    }
    return text.slice(start);
  };
  const value = (): void => {
    skipSpace();
    const ch = text[i];
    if (ch === '{') {
      i += 1;
      out.push('{');
      skipSpace();
      if (text[i] === '}') {
        i += 1;
        out.push('}');
        return;
      }
      const keys = new Set<string>();
      for (;;) {
        skipSpace();
        const rawKey = readRawString();
        const key = JSON.parse(rawKey) as string;
        if (keys.has(key)) rewrite.duplicate?.(key);
        else keys.add(key);
        rewrite.key?.(key);
        out.push(rawKey);
        skipSpace();
        if (text[i] === ':') {
          out.push(':');
          i += 1;
        }
        value();
        skipSpace();
        if (text[i] === ',') {
          out.push(',');
          i += 1;
          continue;
        }
        if (text[i] === '}') {
          i += 1;
          out.push('}');
        }
        return;
      }
    }
    if (ch === '[') {
      i += 1;
      out.push('[');
      skipSpace();
      if (text[i] === ']') {
        i += 1;
        out.push(']');
        return;
      }
      for (;;) {
        value();
        skipSpace();
        if (text[i] === ',') {
          out.push(',');
          i += 1;
          continue;
        }
        if (text[i] === ']') {
          i += 1;
          out.push(']');
        }
        return;
      }
    }
    if (ch === '"') {
      const raw = readRawString();
      const decoded = JSON.parse(raw) as string;
      const next = rewrite.value(decoded);
      out.push(next === decoded ? raw : JSON.stringify(next));
      return;
    }
    // Number, true, false or null: copied verbatim so numeric literals keep their exact value and spelling.
    const start = i;
    while (i < text.length) {
      const c = text[i];
      if (c === ',' || c === '}' || c === ']' || c === ' ' || c === '\n' || c === '\r' || c === '\t') break;
      i += 1;
    }
    out.push(text.slice(start, i));
  };
  value();
  skipSpace();
  return out.join('');
}

/**
 * Escape-aware rewrite of JSON text (tool-call arguments): validate JSON and repeated members, rewrite only decoded
 * string values (object keys must not carry a party name), and preserve every other token — numeric literals,
 * whitespace, true/false/null and object keys — verbatim.
 */
function pseudonymiseJsonText(text: string, pairs: readonly PseudonymPair[], site: string): string {
  try {
    JSON.parse(text);
  } catch {
    throw new EgressDeniedError(
      `Confidentiality mode cannot send ${site}: the recorded JSON text cannot be parsed, so it cannot be rewritten safely.`,
    );
  }
  return rewriteJsonTokens(text, {
    value: (decoded) => pseudonymiseText(decoded, pairs),
    key: (key) => {
      if (identifierHoldsName(key, pairs) || pseudonymiseText(key, pairs) !== key) {
        throw new EgressDeniedError(
          `Confidentiality mode cannot send ${site}: one of its keys carries a party name (or would collide with another key after replacement), and rewriting a key would drop data. Rename the key or remove that name from the party map.`,
        );
      }
    },
    duplicate: () => {
      throw new EgressDeniedError(
        `Confidentiality mode cannot send ${site}: the recorded JSON text repeats a member name, so it cannot be checked and rewritten safely.`,
      );
    },
  });
}

/** Restores string values inside JSON text with every other token (numbers, keys, literals) preserved verbatim. */
function restoreJsonText(text: string, pairs: readonly PseudonymPair[]): string {
  try {
    JSON.parse(text);
  } catch {
    return text;
  }
  return rewriteJsonTokens(text, { value: (decoded) => restoreText(decoded, pairs) });
}

function restoreToolCalls(toolCalls: readonly ToolCall[], pairs: readonly PseudonymPair[]): ToolCall[] {
  return toolCalls.map((call) => ({ ...call, argumentsJson: restoreJsonText(call.argumentsJson, pairs) }));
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
 * A tool message's string content: native tool results are serialized JSON, sometimes with an appended envelope after
 * its first line. A JSON header is rewritten through the token walker so decoded string values match (a newline in a
 * value is `\n` on the wire, not a boundary for prose matching); anything after the header, and any plain-text result,
 * is rewritten as ordinary prose.
 */
function mapToolResultContent(content: string, pairs: readonly PseudonymPair[]): string {
  if (content.startsWith('{') || content.startsWith('[')) {
    const newline = content.indexOf('\n');
    const header = newline < 0 ? content : content.slice(0, newline);
    let parsed: unknown;
    try {
      parsed = JSON.parse(header);
    } catch {
      parsed = undefined;
    }
    if (parsed !== null && typeof parsed === 'object') {
      const rewrittenHeader = rewriteJsonTokens(header, {
        value: (decoded) => pseudonymiseText(decoded, pairs),
        key: (key) => {
          if (identifierHoldsName(key, pairs) || pseudonymiseText(key, pairs) !== key) {
            throw new EgressDeniedError(
              'Confidentiality mode cannot send a tool result: one of its keys carries a party name (or would collide with another key after replacement). Rename the key or remove that name from the party map.',
            );
          }
        },
      });
      if (newline < 0) return rewrittenHeader;
      return `${rewrittenHeader}\n${pseudonymiseText(content.slice(newline + 1), pairs)}`;
    }
  }
  return pseudonymiseText(content, pairs);
}

/**
 * Refuses a tool name that carries a party name: a tool name is wire plumbing and cannot be rewritten. The message never
 * echoes the name, because a refusal is stored on the turn and rendered into a later request.
 */
function checkToolName(name: string, pairs: readonly PseudonymPair[], where: 'tool' | 'history'): void {
  if (!identifierHoldsName(name, pairs) && pseudonymiseText(name, pairs) === name) return;
  const subject = where === 'history' ? 'a history tool call' : 'a tool definition';
  throw new EgressDeniedError(
    `Confidentiality mode cannot send ${subject}: its name carries a redacted party, and rewriting a tool name would break the tool call. Rename it or remove that name from the party map.`,
  );
}

/**
 * The request as a cloud provider sees it under the map: every message's text, text parts, image captions, cache
 * parts, assistant tool-call arguments (escape-aware JSON) and reasoning display text. A history tool-call name that
 * carries a party name is refused. Opaque `reasoning.raw` is checked by the caller.
 */
export function pseudonymiseMessages(messages: readonly ChatMessage[], pairs: readonly PseudonymPair[]): ChatMessage[] {
  if (pairs.length === 0) return [...messages];
  return messages.map((message) => {
    const content = message.role === 'tool' && typeof message.content === 'string'
      ? mapToolResultContent(message.content, pairs)
      : mapContent(message.content, pairs);
    const parts = message.parts?.map((part) => ({ ...part, text: pseudonymiseText(part.text, pairs) }));
    const toolCalls = message.toolCalls?.map((call) => {
      checkToolName(call.name, pairs, 'history');
      return { ...call, argumentsJson: pseudonymiseJsonText(call.argumentsJson, pairs, "a recorded tool call's arguments") };
    });
    const reasoning = message.reasoning?.map((block) => ({ ...block, text: pseudonymiseText(block.text, pairs) }));
    if (reasoning !== undefined && reasoning.length > 1) {
      // Concatenating replay styles join block texts with nothing between them: joining the rewritten blocks must not
      // reassemble a protected name that no single block contained.
      const joined = reasoning.map((block) => block.text).join('');
      if (pseudonymiseText(joined, pairs) !== joined) {
        throw new EgressDeniedError(
          'Confidentiality mode cannot send the recorded reasoning in this conversation: joining its blocks would expose a party that no single block contained. Start a new conversation or turn the party map off.',
        );
      }
    }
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

function pseudonymiseTools(tools: readonly ToolDef[], pairs: readonly PseudonymPair[]): ToolDef[] {
  return tools.map((tool) => {
    checkToolName(tool.name, pairs, 'tool');
    return {
      ...tool,
      description: pseudonymiseText(tool.description, pairs),
      // No tool name in the site: a refusal is stored on the turn and can be rendered into a later request.
      parameters: rewriteJsonValue(tool.parameters, pairs, 'a tool parameter schema'),
    };
  });
}

/**
 * A request ready for a cloud provider under the map. Text that can be rewritten is rewritten (messages, parts,
 * captions, tool descriptions, schema values, response-format values, stop sequences, tool-call arguments as JSON); a
 * tool name, a schema or argument key that would change, unparseable tool-call arguments, or opaque `reasoning.raw`
 * carrying a party name is refused with an `EgressDeniedError` rather than sent.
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
    ? { jsonSchemaHint: rewriteJsonValue(req.responseFormat.jsonSchemaHint, pairs, 'the response format schema') as object }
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

/** Original code units of source text before the carry, kept only as left context for the held tail's first character. */
const STREAM_CONTEXT_KEEP = 8;

/**
 * Buffers a tail long enough to hold a pseudonym split across streaming chunks (with room for decomposed characters),
 * so a restored name can span a chunk boundary. Only the held tail is delayed; unmatched text is emitted as it
 * arrived, unchanged. The last emitted characters are kept as non-emitting left context, so a match at the start of
 * the held tail still sees the word boundary it had in the whole text ("AX" held as "X" is not restored as "AElena").
 */
function createRestorer(pairs: readonly PseudonymPair[]): Restorer {
  const rules = rulesOf(pairs, 'reverse');
  if (rules.length === 0) return { push: (text) => text, flush: () => '' };
  const longest = pairs.reduce((max, pair) => Math.max(max, foldTerm(pair.to).length, pair.to.length), 0);
  const hold = longest * 4 + 16;
  let carry = '';
  let context = '';
  return {
    push(text: string): string {
      if (text === '') return '';
      const work = carry + text;
      if (work.length <= hold) {
        carry = work;
        return '';
      }
      let safeStart = work.length - hold;
      // Never split a surrogate pair between what is emitted and what is held.
      if (safeStart > 0 && isLow(work.charCodeAt(safeStart)) && isHigh(work.charCodeAt(safeStart - 1))) safeStart += 1;
      const prefixLength = context.length;
      const result = rewritePrepared(prepare(context + work), rules, prefixLength + safeStart, prefixLength);
      const emitted = result.emit;
      const carryStart = result.emitEnd - prefixLength;
      // The left context is the provider's source text before the new carry, never the restored output: a replacement
      // can end in a different kind of character than the pseudonym it replaced (e.g. "X." → "Elena").
      context = (context + work.slice(0, carryStart)).slice(-STREAM_CONTEXT_KEEP);
      carry = work.slice(carryStart);
      return emitted;
    },
    flush(): string {
      const prefixLength = context.length;
      const prepared = prepare(context + carry);
      const result = rewritePrepared(prepared, rules, prepared.original.length, prefixLength);
      carry = '';
      context = '';
      return result.emit;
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

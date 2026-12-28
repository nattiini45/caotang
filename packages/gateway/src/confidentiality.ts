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

/** A forward match that starts or ends inside one cluster cannot be replaced safely: refuse rather than let it through. */
function refuseUncuttableMatch(): never {
  throw new EgressDeniedError(
    'Confidentiality mode cannot send this text: a protected name matches inside a character whose case-folded form has several characters, so the match cannot be cut at character boundaries. Change the party map or rephrase the text; it was not sent.',
  );
}

/**
 * Rewrites the matches whose original start lies in [startOriginal, limitOriginal), cutting from the original text so
 * unmatched text is passed through unchanged. A match may extend past the limit (its whole original span is emitted).
 * The characters before startOriginal are left context only: they are never emitted or rewritten, but a match at
 * startOriginal sees its left neighbour there (the stream restorer passes the preceding character this way). With
 * `refuseUncuttable`, a whole-word match that begins or ends inside one cluster (a fold expansion such as ŉ → ʼn)
 * refuses the text instead of skipping the match, so a protected name can never pass unreplaced.
 */
function rewritePrepared(prepared: Prepared, rules: readonly MatchRule[], limitOriginal: number, startOriginal = 0, refuseUncuttable = false): Rewritten {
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
      if (refuseUncuttable) refuseUncuttableMatch();
      at += 1;
      continue;
    }
    let last = cursor;
    while (last < segments.length && segments[last]!.searchEnd < end) last += 1;
    if (last >= segments.length || segments[last]!.searchEnd !== end) {
      if (refuseUncuttable) refuseUncuttableMatch();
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
function rewriteAll(text: string, rules: readonly MatchRule[], refuseUncuttable = false): string {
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
  return rewritePrepared(prepared, rules, text.length, 0, refuseUncuttable).emit;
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
  // Forward matching refuses a protected match it cannot cut at cluster boundaries, rather than skipping it.
  const out = rewriteAll(text, rulesOf(pairs, 'forward'), true);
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

/** Whether `text` is one complete JSON value (object, array or other), as JSON.parse reads it. */
function isJsonText(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Rewrites a JSON value in a tool result or a JSON-mode message through the token walker: decoded string values are
 * pseudonymised (so a name after an escaped newline matches), keys that carry a party name are refused, a repeated
 * member is refused, and every other token — numbers, whitespace, keys, true/false/null — is preserved verbatim.
 */
function mapJsonResult(text: string, pairs: readonly PseudonymPair[], site: string): string {
  return rewriteJsonTokens(text, {
    value: (decoded) => pseudonymiseText(decoded, pairs),
    key: (key) => {
      if (identifierHoldsName(key, pairs) || pseudonymiseText(key, pairs) !== key) {
        throw new EgressDeniedError(
          `Confidentiality mode cannot send ${site}: one of its keys carries a party name (or would collide with another key after replacement). Rename the key or remove that name from the party map.`,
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

interface EnvelopeOpen {
  readonly source: string;
  readonly id: string;
}

interface EnvelopeClose {
  readonly id: string;
}

/**
 * Parses the complete opening marker an envelope generator writes (context/untrusted.ts openingOf):
 * `<<untrusted source="…" id="…">>`. The source label holds no quote, angle bracket, backslash, control character or
 * surrounding whitespace, and the id is letters and digits; labelOf writes at most 121 code units (120, or 121 when a
 * surrogate pair crosses the bound). Anything else — extra fields, missing fields, a malformed value or trailing text —
 * is not a marker and is handled as prose, never copied as a marker.
 */
function parseEnvelopeOpen(line: string): EnvelopeOpen | undefined {
  const match = /^<<untrusted source="([^"<>\\]+)" id="([A-Za-z0-9]+)">>$/.exec(line.trim());
  if (match === null) return undefined;
  const source = match[1]!;
  if (source.length > 121 || source !== source.trim()) return undefined;
  for (let i = 0; i < source.length; i += 1) {
    const code = source.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return undefined;
  }
  return { source, id: match[2]! };
}

/** Parses the complete closing marker `<</untrusted id="…">>`; anything else is prose. */
function parseEnvelopeClose(line: string): EnvelopeClose | undefined {
  const match = /^<<\/untrusted id="([A-Za-z0-9]+)">>$/.exec(line.trim());
  if (match === null) return undefined;
  return { id: match[1]! };
}

/**
 * Refuses a recognized envelope marker whose preserved fields carry a party name. A source label is filled from a
 * connector, hook, file or record name (context/untrusted.ts sourceLabel), and both marker lines are copied verbatim;
 * rewriting a field could break the envelope (a pseudonym may hold a quote or a newline) and copying it would leak the
 * name. Refused, never echoed.
 */
function checkEnvelopeField(field: string, pairs: readonly PseudonymPair[], where: 'source label' | 'id'): void {
  if (!identifierHoldsName(field, pairs) && pseudonymiseText(field, pairs) === field) return;
  throw new EgressDeniedError(
    `Confidentiality mode cannot send this message: an envelope marker's ${where} carries a redacted party, and rewriting the marker would break the envelope. Rename the source, tool or file, or remove that name from the party map.`,
  );
}

/**
 * A line that ends in a serialized JSON Schema (`params: {…}`, as loadedToolsMessage and the JSON wire's tool lines
 * write it) is decoded too, so a name after an escaped newline in the schema is matched.
 */
function schemaSuffixOf(line: string): { readonly prefix: string; readonly json: string } | undefined {
  const marker = 'params: ';
  let from = 0;
  for (;;) {
    const at = line.indexOf(marker, from);
    if (at < 0) return undefined;
    const json = line.slice(at + marker.length);
    const trimmed = json.trim();
    if ((trimmed.startsWith('{') || trimmed.startsWith('[')) && isJsonText(json)) return { prefix: line.slice(0, at + marker.length), json };
    from = at + 1;
  }
}

/** The characters a backslash may escape inside a JSON string. */
const JSON_ESCAPES = new Set(['"', '\\', '/', 'b', 'f', 'n', 'r', 't', 'u']);
/** What may follow an inch mark (a quote after a digit): whitespace, a closing or separating mark, or the times sign. */
const INCH_MARK_AFTER = /[\s)\]},.;:×x-]/;

/**
 * Whether bracket- or brace-container text holds a JSON string escape: a double-quoted run with a valid JSON escape
 * (`\n`, `\"`, `\u…`) inside it. A quote right after a digit and before a delimiter is an inch mark (`12" screen`), so
 * ordinary quoted annotations and inch marks hold no JSON string escape and stay on the prose path, where names are
 * matched directly; a serialized string such as `"First line\nElena"` holds one, and prose matching could miss the
 * escaped text. Malformed JSON-shaped text is refused instead.
 */
function hasJsonStringEscape(text: string): boolean {
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) {
        if (JSON_ESCAPES.has(ch)) return true;
        escaped = false;
      } else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      const before = i > 0 ? text[i - 1]! : '';
      const after = i + 1 < text.length ? text[i + 1]! : '';
      if (/\d/.test(before) && (after === '' || INCH_MARK_AFTER.test(after))) continue;
      inString = true;
    }
  }
  return false;
}

interface MarkdownLinkAt {
  /** Index after the opening `[` (the start of the label). */
  readonly labelStart: number;
  /** Index of the closing `]` of the label. */
  readonly labelEnd: number;
  /** Index immediately after the closing `)` of the destination. */
  readonly end: number;
}

interface MarkdownLinkIndex {
  /** The closing bracket for every opener whose brackets balance on its line (backslash escapes, line-bounded). */
  readonly closeBracket: ReadonlyMap<number, number>;
  /** The matching outer closing parenthesis for every opener whose parentheses balance on its line. */
  readonly closeParen: ReadonlyMap<number, number>;
  /** For a complete angle destination's opening parenthesis, the destination's closing parenthesis. */
  readonly angleDestinationEnd: ReadonlyMap<number, number>;
  /** For the `<` opener of a Markdown angle destination, the destination's closing parenthesis. */
  readonly angleOpenEnd: ReadonlyMap<number, number>;
  /** For every complete angle destination's `<` opener, the destination's closing parenthesis. */
  readonly angleCompleteEnds: ReadonlyMap<number, number>;
}

/** The destination's closing parenthesis after a confirmed title's closing delimiter, or undefined. */
function titleDestinationEnd(text: string, closeQuote: number | undefined): number | undefined {
  if (closeQuote === undefined) return undefined;
  let at = closeQuote + 1;
  while (at < text.length) {
    const ch = text[at]!;
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      at += 1;
      continue;
    }
    return ch === ')' ? at : undefined;
  }
  return undefined;
}

/** Whether a confirmed title's closing quote is followed only by spaces before the destination's closing parenthesis. */
function titleEndsDestination(text: string, closeQuote: number | undefined): boolean {
  return titleDestinationEnd(text, closeQuote) !== undefined;
}

/** The closing parenthesis after an angle destination's `>`, its optional whitespace and optional complete title. */
function angleSuffixEnd(
  text: string,
  gt: number,
  quoteClose: ReadonlyMap<number, number>,
  titleParenClose: ReadonlyMap<number, number>,
): number | undefined {
  let at = gt + 1;
  while (at < text.length) {
    const ch = text[at]!;
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      at += 1;
      continue;
    }
    break;
  }
  if (at >= text.length) return undefined;
  const ch = text[at]!;
  if (ch === ')') return at;
  if (at === gt + 1) return undefined;
  if (ch === '"' || ch === "'") return titleDestinationEnd(text, quoteClose.get(at));
  if (ch === '(') return titleDestinationEnd(text, titleParenClose.get(at));
  return undefined;
}

/**
 * One bounded pass over plain text for Markdown inline links: pairs each opening bracket with its closing bracket on
 * the same line (nested brackets allowed; a backslash skips the next character; a line end clears the stacks) and
 * pairs destination parentheses on the same line. Parentheses inside an angle-bracketed URL (from `<` to its first
 * unescaped `>`) are ignored; a quoted title (a quote after whitespace on a destination frame) only hides
 * parentheses when it has a matching unescaped quote followed by the destination's `)`, so an unfinished quote is
 * ordinary text and cannot mask later links. Destination matching then finds the outer close after balanced URL
 * parentheses, keeping a following title inside the link span. An unmatched bracket or parenthesis costs one map
 * lookup instead of a scan.
 */
function indexMarkdownLinks(text: string): MarkdownLinkIndex {
  const closeBracket = new Map<number, number>();
  const bracketCloses = new Set<number>();
  const closeParen = new Map<number, number>();
  const quoteClose = new Map<number, number>();
  const angleClose = new Map<number, number>();
  const angleCompleteEnds = new Map<number, number>();
  const angleDestinationEnd = new Map<number, number>();
  const angleOpenEnd = new Map<number, number>();
  const titleParenClose = new Map<number, number>();
  {
    // Pre-index, per line, the next unescaped quote of the same kind after each quote, the matching close for each
    // unescaped parenthesis (parenthesized titles), and the next unescaped `>` after each `<`, so a title or angle
    // destination is confirmed in constant time and an unfinished one masks nothing.
    const doubles: number[] = [];
    const singles: number[] = [];
    const angles: number[] = [];
    const angleCloses: number[] = [];
    const markerBrackets: number[] = [];
    const linkMarkers: number[] = [];
    const titleParens: number[] = [];
    const flushLine = (): void => {
      for (let k = 0; k + 1 < doubles.length; k += 1) quoteClose.set(doubles[k]!, doubles[k + 1]!);
      for (let k = 0; k + 1 < singles.length; k += 1) quoteClose.set(singles[k]!, singles[k + 1]!);
      const completeEnds = new Map<number, number>();
      for (const close of angleCloses) {
        const end = angleSuffixEnd(text, close, quoteClose, titleParenClose);
        if (end !== undefined) completeEnds.set(close, end);
      }
      let cursor = 0;
      let markerCursor = 0;
      for (let k = 0; k < angles.length; k += 1) {
        const open = angles[k]!;
        while (cursor < angleCloses.length && angleCloses[cursor]! <= open) cursor += 1;
        if (cursor >= angleCloses.length) break;
        const close = angleCloses[cursor]!;
        const nextOpen = k + 1 < angles.length ? angles[k + 1]! : close;
        if (nextOpen < close) continue;
        const destinationEnd = completeEnds.get(close);
        if (destinationEnd === undefined) continue;
        // Keep every complete angle destination's end; the main scanner associates it with the destination opener.
        angleCompleteEnds.set(open, destinationEnd);
        // An angle destination that spans another label's `](` would hide that link from the bracket index.
        while (markerCursor < linkMarkers.length && linkMarkers[markerCursor]! <= open) markerCursor += 1;
        if (markerCursor < linkMarkers.length && linkMarkers[markerCursor]! < close) continue;
        angleClose.set(open, close);
      }
      doubles.length = 0;
      singles.length = 0;
      angles.length = 0;
      angleCloses.length = 0;
      markerBrackets.length = 0;
      linkMarkers.length = 0;
      titleParens.length = 0;
    };
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i]!;
      if (ch === '\n') {
        flushLine();
        continue;
      }
      if (ch === '\\') {
        if (i + 1 < text.length && text[i + 1] !== '\n') i += 1;
        continue;
      }
      if (ch === '"') doubles.push(i);
      else if (ch === "'") singles.push(i);
      else if (ch === '<') angles.push(i);
      else if (ch === '>') angleCloses.push(i);
      else if (ch === '[') markerBrackets.push(i);
      else if (ch === ']') {
        const open = markerBrackets.pop();
        if (open !== undefined && i + 1 < text.length && text[i + 1] === '(') linkMarkers.push(i);
      } else if (ch === '(') titleParens.push(i);
      else if (ch === ')') {
        const open = titleParens.pop();
        if (open !== undefined) titleParenClose.set(open, i);
      }
    }
    flushLine();
  }
  const bracketStack: number[] = [];
  const parenStack: number[] = [];
  const parenDestination: boolean[] = [];
  let quote = '';
  let expectAngle = false;
  let angleEnd = -1;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === '\n') {
      bracketStack.length = 0;
      parenStack.length = 0;
      parenDestination.length = 0;
      quote = '';
      expectAngle = false;
      angleEnd = -1;
      continue;
    }
    if (angleEnd >= 0) {
      if (i === angleEnd) angleEnd = -1;
      continue;
    }
    if (ch === '\\') {
      if (i + 1 < text.length && text[i + 1] !== '\n') i += 1;
      continue;
    }
    if (quote !== '') {
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '[') bracketStack.push(i);
    else if (ch === ']') {
      const open = bracketStack.pop();
      if (open !== undefined) {
        closeBracket.set(open, i);
        bracketCloses.add(i);
      }
    }
    if (ch === '(' && bracketCloses.has(i - 1)) {
      parenStack.push(i);
      parenDestination.push(true);
      expectAngle = true;
      continue;
    }
    if (parenStack.length === 0) continue;
    if (expectAngle) {
      if (ch === ' ' || ch === '\t') continue;
      expectAngle = false;
      if (ch === '<') {
        const completeAngleEnd = angleCompleteEnds.get(i);
        if (completeAngleEnd !== undefined) {
          const opener = parenStack[parenStack.length - 1];
          if (opener !== undefined) angleDestinationEnd.set(opener, completeAngleEnd);
          angleOpenEnd.set(i, completeAngleEnd);
        }
        const closeAngle = angleClose.get(i);
        if (closeAngle !== undefined) {
          angleEnd = closeAngle;
          continue;
        }
      }
    }
    const destinationFrame = parenDestination[parenDestination.length - 1] === true;
    if (
      destinationFrame &&
      (ch === '"' || ch === "'") &&
      i > 0 &&
      (text[i - 1] === ' ' || text[i - 1] === '\t') &&
      titleEndsDestination(text, quoteClose.get(i))
    ) {
      quote = ch;
      continue;
    }
    if (ch === '(') {
      parenStack.push(i);
      parenDestination.push(false);
    } else if (ch === ')') {
      const open = parenStack.pop();
      parenDestination.pop();
      if (open !== undefined) closeParen.set(open, i);
      if (parenStack.length === 0) expectAngle = false;
    }
  }
  return { closeBracket, closeParen, angleDestinationEnd, angleOpenEnd, angleCompleteEnds };
}

/**
 * A complete Markdown inline link starting at `start` on the line ending before `lineEnd`: `[label](destination)`,
 * with the label's brackets balanced (nested brackets allowed; a backslash skips the next character) and a `(` right
 * after the closing bracket whose matching outer `)` is on the same line (balanced URL parentheses and quoted titles
 * included). Label text may hold quotes and inch marks; this recognizer never balances JSON quotes, and is separate
 * from whether the label is a JSON array candidate. Uses the pre-indexed pairs so unmatched brackets or destinations
 * never rescan the rest of the line.
 */
function markdownLinkAt(text: string, start: number, lineEnd: number, index: MarkdownLinkIndex): MarkdownLinkAt | undefined {
  const close = index.closeBracket.get(start);
  if (close === undefined || text[close + 1] !== '(') return undefined;
  const parenClose = index.closeParen.get(close + 1);
  if (parenClose === undefined || parenClose >= lineEnd) return undefined;
  return { labelStart: start + 1, labelEnd: close, end: parenClose + 1 };
}

interface JsonStructureIndex {
  /** The matching closing delimiter for every opener that closes, by same-kind nesting. */
  readonly match: ReadonlyMap<number, number>;
  /** Positions of JSON string escape characters inside open containers, ascending. */
  readonly escapes: readonly number[];
  /** Positions of any backslash followed by a JSON escape character in the text, ascending. */
  readonly escapeSequences: readonly number[];
  /**
   * Openers that were the innermost open container when a JSON string escape occurred inside them. A truncated
   * container with its own escape is refused even when ordinary prose precedes the opener on the line.
   */
  readonly escapedOpeners: ReadonlySet<number>;
}

/**
 * One bounded pass over plain text: indexes each `[`/`]` and `{`/`}` pair (same-kind nesting; quote and backslash
 * escape aware inside open containers; a quote after a digit before a delimiter is an inch mark; string state resets
 * at a newline because JSON strings cannot span lines) and the positions of JSON string escapes inside quoted runs.
 * Quotes outside any open container are prose and never start a JSON string, so an unbalanced prose quote before a
 * JSON object cannot hide its opener or its escapes. This lets the cursor consume valid JSON containers anywhere —
 * single- or multiline, including after a citation — without rescanning the rest of the text for each unmatched
 * opener.
 */
/** Whether a non-whitespace character (and what follows it) can begin a JSON array value. */
function startsArrayJsonValue(text: string, at: number, ch: string): boolean {
  if (ch === '"' || ch === '{' || ch === '[' || ch === ']' || ch === '}' || ch === '-') return true;
  if (ch >= '0' && ch <= '9') return true;
  if (ch === 't') return text.startsWith('true', at);
  if (ch === 'f') return text.startsWith('false', at);
  if (ch === 'n') return text.startsWith('null', at);
  return false;
}

function indexJsonStructure(text: string): JsonStructureIndex {
  const match = new Map<number, number>();
  const squares: number[] = [];
  const squareCandidates: Array<boolean | undefined> = [];
  const braces: number[] = [];
  const escapes: number[] = [];
  const escapeSequences: number[] = [];
  const escapedOpeners = new Set<number>();
  const recordEscape = (at: number): void => {
    if (escapes[escapes.length - 1] === at) return;
    escapes.push(at);
    const topSquare = squares.length > 0 ? squares[squares.length - 1]! : -1;
    const topBrace = braces.length > 0 ? braces[braces.length - 1]! : -1;
    const inner = topSquare > topBrace ? topSquare : topBrace;
    if (inner >= 0) escapedOpeners.add(inner);
  };
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    // A JSON string escape is any backslash before an escape character. Record it whenever a container is open,
    // independently of quote parity, so an unmatched quote in prose or a bracket label cannot hide an escape (and a
    // hard-wrapped string still records escapes on its next line).
    if (ch === '\\' && i + 1 < text.length && JSON_ESCAPES.has(text[i + 1]!)) {
      escapeSequences.push(i);
      if (squares.length > 0 || braces.length > 0) recordEscape(i + 1);
    }
    if (ch === '\n') {
      inString = false;
      escaped = false;
      continue;
    }
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    const topSquare = squares.length > 0 ? squares[squares.length - 1]! : -1;
    const topBrace = braces.length > 0 ? braces[braces.length - 1]! : -1;
    if (topSquare > topBrace && squareCandidates[squareCandidates.length - 1] === undefined && ch !== ' ' && ch !== '\t' && ch !== '\r') {
      squareCandidates[squareCandidates.length - 1] = startsArrayJsonValue(text, i, ch);
    }
    const candidate = topBrace > topSquare || (topSquare >= 0 && squareCandidates[squareCandidates.length - 1] === true);
    if (ch === '[') {
      squares.push(i);
      squareCandidates.push(undefined);
    } else if (ch === ']') {
      const open = squares.pop();
      squareCandidates.pop();
      if (open !== undefined) match.set(open, i);
    } else if (ch === '{') braces.push(i);
    else if (ch === '}') {
      const open = braces.pop();
      if (open !== undefined) match.set(open, i);
    } else if (ch === '"') {
      // Only inside a JSON candidate container may a quote start a JSON string; a prose quote is ignored.
      if (!candidate) continue;
      const before = i > 0 ? text[i - 1]! : '';
      const after = i + 1 < text.length ? text[i + 1]! : '';
      if (/\d/.test(before) && (after === '' || INCH_MARK_AFTER.test(after))) continue;
      inString = true;
    }
  }
  return { match, escapes, escapeSequences, escapedOpeners };
}

/** Whether `positions` (ascending) holds a position in [start, end]. */
function positionBetween(positions: readonly number[], start: number, end: number): boolean {
  let low = 0;
  let high = positions.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (positions[mid]! < start) low = mid + 1;
    else high = mid;
  }
  return low < positions.length && positions[low]! <= end;
}

/**
 * A loaded tool's descriptor envelope content: the tool description, then the generated final `params: {…}` schema
 * line. Split at the last line when that line is a `params:` JSON schema, so a JSON-looking description is rewritten
 * as text and only the schema is decoded as JSON; the description itself keeps its newlines.
 */
function descriptorParamsOf(inner: string): { readonly description: string; readonly prefix: string; readonly json: string } | undefined {
  const newline = inner.lastIndexOf('\n');
  if (newline < 0) return undefined;
  const line = inner.slice(newline + 1);
  if (!line.startsWith('params: ')) return undefined;
  const schema = schemaSuffixOf(line);
  if (schema === undefined || schema.prefix !== 'params: ') return undefined;
  return { description: inner.slice(0, newline), prefix: schema.prefix, json: schema.json };
}

/** Refuses text shaped like JSON that cannot be parsed, naming no content. */
function refuseUndecodableJson(): never {
  throw new EgressDeniedError(
    'Confidentiality mode cannot send this text: part of it looks like JSON but cannot be decoded safely, so it cannot be checked for protected names. Change the text or remove that name from the party map, or turn the party map off.',
  );
}

/**
 * The text inside an untrusted envelope: a loaded tool descriptor is split into its description and `params:` schema
 * first; serialized MCP content blocks (a whole JSON array or object) are rewritten through the token walker so
 * decoded strings match; a descriptor's `params:` schema is decoded the same way; any other envelope text (a hook
 * note, an external server's plain reply) shares the message line mapping, without recognizing nested markers.
 * Bracket- or brace-opening text is JSON-shaped when it holds JSON string escapes: valid JSON is decoded, a valid
 * JSON-shaped Markdown label is decoded in place, and anything else that cannot be parsed is refused rather than
 * matched as prose, where an escape could hide a protected name.
 */
function mapEnvelopeContent(inner: string, pairs: readonly PseudonymPair[], site: string, source: string): string {
  if (source.startsWith('mcp-description:')) {
    const descriptor = descriptorParamsOf(inner);
    if (descriptor !== undefined) {
      return `${mapTextLines(descriptor.description, pairs, site, false)}\n${pseudonymiseText(descriptor.prefix, pairs)}${mapJsonResult(descriptor.json, pairs, site)}`;
    }
    // A descriptor whose final params line is JSON-shaped but does not parse is still refused.
    const newline = inner.lastIndexOf('\n');
    const last = newline < 0 ? inner : inner.slice(newline + 1);
    if (last.startsWith('params: ')) {
      const rest = last.slice('params: '.length);
      const trimmedRest = rest.trim();
      if ((trimmedRest.startsWith('{') || trimmedRest.startsWith('[')) && !isJsonText(rest)) refuseUndecodableJson();
    }
  }
  const trimmed = inner.trim();
  if ((trimmed.startsWith('{') || trimmed.startsWith('[')) && isJsonText(inner)) return mapJsonResult(inner, pairs, site);
  // Other envelope text (a string MCP reply, a hook note) shares the message line mapping — complete JSON lines
  // decoded through the token walker and consecutive prose kept together — but a marker inside an envelope is
  // not recognized as a nested envelope.
  return mapTextLines(inner, pairs, site, false);
}

/**
 * Text that mixes ordinary prose with structured tool results: a tool message's JSON result and any appended
 * envelope, or a JSON-mode message. An untrusted envelope is recognized only when its opening and closing markers
 * have the complete marker grammar and the same id; its preserved fields are checked and its content is decoded when
 * it is serialized JSON (MCP content blocks) and rewritten as prose otherwise. A JSON line is rewritten through the
 * token walker, so a name after an escaped newline still matches — any complete JSON object or array line on every
 * role; a `params:` schema suffix is decoded the same way; every other line is ordinary prose. Unmatched text passes
 * through byte for byte. With `recognizeEnvelopes` false — envelope content mapped as text — a marker inside the text
 * is not recognized as a nested envelope, while complete JSON lines and prose are mapped the same way.
 */
function mapTextLines(text: string, pairs: readonly PseudonymPair[], site: string, recognizeEnvelopes: boolean): string {
  if (text === '') return text;
  if (!recognizeEnvelopes) return mapPlainText(text, pairs, site);
  const lines = text.split('\n');
  const out: string[] = [];
  // Index every closing marker by id once, with a cursor per id that only moves forward as `i` does: an unmatched
  // opening line costs one lookup, never a rescan of the rest of the text.
  const closesById = new Map<string, number[]>();
  const nextClose = new Map<string, number>();
  for (let index = 0; index < lines.length; index += 1) {
    const close = parseEnvelopeClose(lines[index]!);
    if (close === undefined) continue;
    const list = closesById.get(close.id);
    if (list === undefined) closesById.set(close.id, [index]);
    else list.push(index);
  }
  let plainStart = -1;
  let i = 0;
  const flushPlain = (end: number): void => {
    if (plainStart < 0) return;
    out.push(mapPlainText(lines.slice(plainStart, end).join('\n'), pairs, site));
    plainStart = -1;
  };
  while (i < lines.length) {
    const line = lines[i]!;
    const open = parseEnvelopeOpen(line);
    if (open !== undefined) {
      const list = closesById.get(open.id);
      let at = nextClose.get(open.id) ?? 0;
      while (list !== undefined && at < list.length && (list[at] as number) <= i) at += 1;
      nextClose.set(open.id, at);
      const close = list !== undefined && at < list.length ? (list[at] as number) : undefined;
      if (close !== undefined) {
        const closing = parseEnvelopeClose(lines[close]!)!;
        checkEnvelopeField(open.source, pairs, 'source label');
        checkEnvelopeField(open.id, pairs, 'id');
        checkEnvelopeField(closing.id, pairs, 'id');
        flushPlain(i);
        out.push(line);
        out.push(mapEnvelopeContent(lines.slice(i + 1, close).join('\n'), pairs, site, open.source));
        out.push(lines[close]!);
        i = close + 1;
        continue;
      }
    }
    if (plainStart < 0) plainStart = i;
    i += 1;
  }
  flushPlain(lines.length);
  return out.join('\n');
}

/**
 * Maps plain text with no envelope recognition: a cursor walks the text once (with bounded pre-passes indexing
 * delimiter pairs, JSON string escapes and Markdown link brackets), consuming complete JSON containers (single- or
 * multiline, including after a citation), then Markdown links, and `params: {…}` schema suffixes; everything else
 * accumulates as prose and is pseudonymised together. A complete JSON array at the cursor is decoded before a
 * competing Markdown link prefix, a quote in preceding prose never hides a JSON opener, and an unmatched opener whose
 * own string carried a JSON escape is refused wherever it sits on the line. Cumulative JSON parse work is capped so
 * deeply nested invalid candidates cannot stall the request. Nothing recurses, so adjacent JSON values and long runs
 * of unmatched brackets stay iterative and linear.
 */
function mapPlainText(text: string, pairs: readonly PseudonymPair[], site: string): string {
  if (text === '') return text;
  const { match, escapes, escapeSequences, escapedOpeners } = indexJsonStructure(text);
  const links = indexMarkdownLinks(text);
  const starts: number[] = [0];
  for (let at = 0; at < text.length; at += 1) if (text[at] === '\n') starts.push(at + 1);
  const lineIndexOf = (offset: number): number => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid]! <= offset) low = mid;
      else high = mid - 1;
    }
    return low;
  };
  const out: string[] = [];
  let prose = '';
  const flushProse = (): void => {
    if (prose === '') return;
    out.push(pseudonymiseText(prose, pairs));
    prose = '';
  };
  let parseWork = 0;
  const parseBudget = Math.max(4096, text.length * 4);
  const parsesAsJson = (candidate: string): boolean => {
    parseWork += candidate.length;
    if (parseWork > parseBudget) refuseUndecodableJson();
    return isJsonText(candidate);
  };
  // A span holds a JSON escape when a recorded escape or any backslash escape sequence lies inside it. Both lookups
  // are binary searches over precomputed positions, so overlapping destinations never rescan their contents.
  const spanHoldsEscape = (start: number, endExclusive: number): boolean =>
    positionBetween(escapes, start, endExclusive - 1) || positionBetween(escapeSequences, start, endExclusive - 1);
  let pos = 0;
  let lineEnd = text.indexOf('\n');
  if (lineEnd < 0) lineEnd = text.length;
  const resyncLine = (): void => {
    const lineIdx = lineIndexOf(pos);
    lineEnd = lineIdx + 1 < starts.length ? starts[lineIdx + 1]! - 1 : text.length;
  };
  while (pos < text.length) {
    const ch = text[pos]!;
    if (ch === '{' || ch === '[') {
      const close = match.get(pos);
      if (close !== undefined) {
        const span = text.slice(pos, close + 1);
        if (parsesAsJson(span)) {
          flushProse();
          out.push(mapJsonResult(span, pairs, site));
          pos = close + 1;
          if (pos > lineEnd) resyncLine();
          if (text[pos] === '(') {
            // A JSON container used as a Markdown label still has a destination: an escape in it is refused too.
            // A multiline label is outside the line-local Markdown index, so also check a complete angle destination
            // directly from the angle index after optional horizontal whitespace.
            let angleStart = pos + 1;
            while (angleStart < lineEnd && (text[angleStart] === ' ' || text[angleStart] === '\t')) angleStart += 1;
            if (text[angleStart] === '<') {
              const angleEnd = links.angleCompleteEnds.get(angleStart);
              if (angleEnd !== undefined && spanHoldsEscape(angleStart, angleEnd + 1)) refuseUndecodableJson();
            }
            const angleEnd = links.angleDestinationEnd.get(pos);
            if (angleEnd !== undefined && spanHoldsEscape(pos, angleEnd + 1)) refuseUndecodableJson();
            const parenClose = links.closeParen.get(pos);
            if (parenClose !== undefined && spanHoldsEscape(pos, parenClose + 1)) refuseUndecodableJson();
          }
          continue;
        }
        if (spanHoldsEscape(pos, close + 1)) refuseUndecodableJson();
      } else if (escapedOpeners.has(pos)) {
        refuseUndecodableJson();
      }
    }
    if (ch === '[') {
      const link = markdownLinkAt(text, pos, lineEnd, links);
      if (link !== undefined) {
        // The full destination may extend past a shorter closing parenthesis the URL itself contains.
        const destinationOpen = link.labelEnd + 1;
        const angleEnd = links.angleDestinationEnd.get(destinationOpen);
        if (angleEnd !== undefined && spanHoldsEscape(destinationOpen, angleEnd + 1)) refuseUndecodableJson();
        const label = text.slice(link.labelStart, link.labelEnd);
        if (hasJsonStringEscape(label)) {
          const array = `[${label}]`;
          if (!parsesAsJson(array)) refuseUndecodableJson();
          if (spanHoldsEscape(link.labelEnd + 1, link.end)) refuseUndecodableJson();
          flushProse();
          out.push(mapJsonResult(array, pairs, site));
          pos = link.labelEnd + 1;
          continue;
        }
        if (spanHoldsEscape(pos, link.end)) refuseUndecodableJson();
        prose += text.slice(pos, link.end);
        pos = link.end;
        continue;
      }
    }
    if (ch === '<') {
      // A Markdown angle destination is checked even when its brackets had to be scanned for a later link.
      const destinationEnd = links.angleOpenEnd.get(pos);
      if (destinationEnd !== undefined && spanHoldsEscape(pos, destinationEnd + 1)) refuseUndecodableJson();
    }
    if (text.startsWith('params: ', pos)) {
      const markerEnd = pos + 'params: '.length;
      if (markerEnd <= lineEnd) {
        const json = text.slice(markerEnd, lineEnd);
        const trimmed = json.trim();
        if ((trimmed.startsWith('{') || trimmed.startsWith('[')) && parsesAsJson(json)) {
          flushProse();
          out.push(`${pseudonymiseText('params: ', pairs)}${mapJsonResult(json, pairs, site)}`);
          pos = lineEnd;
          continue;
        }
      }
    }
    prose += ch;
    pos += 1;
    if (ch === '\n') {
      lineEnd = text.indexOf('\n', pos);
      if (lineEnd < 0) lineEnd = text.length;
    }
  }
  flushProse();
  return out.join('');
}

/** Text that may hold untrusted envelopes: envelope markers are recognized and mapped, and other lines share the line mapping. */
function mapMixedText(text: string, pairs: readonly PseudonymPair[], site: string): string {
  return mapTextLines(text, pairs, site, true);
}

/**
 * The end of a complete JSON value at the start of `text` when a tool result is a (possibly pretty-printed) JSON value
 * followed by an appended note or envelope: the end of the line holding the closing delimiter, when only JSON
 * whitespace follows it on that line and the candidate parses. Scans nesting, strings and escapes once and validates
 * the one candidate; undefined when the text does not begin with a JSON object or array, has no closing delimiter, or
 * the candidate does not parse.
 */
function leadingJsonEnd(text: string): number | undefined {
  const trimmed = text.trimStart();
  if (!(trimmed.startsWith('{') || trimmed.startsWith('['))) return undefined;
  let i = text.length - trimmed.length;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{' || ch === '[') depth += 1;
    else if (ch === '}' || ch === ']') {
      depth -= 1;
      if (depth === 0) break;
      if (depth < 0) return undefined;
    }
  }
  if (depth !== 0) return undefined;
  let lineEnd = i + 1;
  while (lineEnd < text.length && text[lineEnd] !== '\n') {
    if (text[lineEnd] !== ' ' && text[lineEnd] !== '\t' && text[lineEnd] !== '\r') return undefined;
    lineEnd += 1;
  }
  return isJsonText(text.slice(0, lineEnd)) ? lineEnd : undefined;
}

/**
 * A tool message's text: a leading JSON result (compact, pretty-printed, or followed by an appended note or envelope)
 * is split off and rewritten through the token walker, and whatever follows it goes through the mixed-text mapper; a
 * result that does not begin with JSON is mixed text throughout.
 */
function mapToolResultText(content: string, pairs: readonly PseudonymPair[]): string {
  const end = leadingJsonEnd(content);
  if (end === undefined) return mapMixedText(content, pairs, 'a tool result');
  const head = mapJsonResult(content.slice(0, end), pairs, 'a tool result');
  const rest = content.slice(end);
  return rest === '' ? head : head + mapMixedText(rest, pairs, 'a tool result');
}

/**
 * The JSON-aware mapping a message's text gets, by role: a tool message's text is a tool result (a leading JSON value
 * decoded), and every other message decodes each complete JSON object or array line. Cache parts get the same mapping
 * as the message's content.
 */
function mapMessageText(text: string, pairs: readonly PseudonymPair[], role: ChatMessage['role']): string {
  if (role === 'tool') return mapToolResultText(text, pairs);
  return mapMixedText(text, pairs, 'a conversation message');
}

function mapMessageContent(content: string | readonly ContentPart[], pairs: readonly PseudonymPair[], role: ChatMessage['role']): string | readonly ContentPart[] {
  if (typeof content === 'string') return mapMessageText(content, pairs, role);
  return content.map((part) => {
    if (part.type === 'text') return { ...part, text: mapMessageText(part.text, pairs, role) };
    return part.caption === undefined ? part : { ...part, caption: pseudonymiseText(part.caption, pairs) };
  });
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
    const content = mapMessageContent(message.content, pairs, message.role);
    const parts = message.parts?.map((part) => ({ ...part, text: mapMessageText(part.text, pairs, message.role) }));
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

/** Options for restoring a provider's reply. */
export interface RestoreStreamOptions {
  /**
   * The reply is a structured JSON document (the request named a `responseFormat` schema). Its text is then held to
   * the terminal chunk and restored inside its JSON string values, so a restored name holding quotes, backslashes or
   * line breaks stays validly escaped and a pseudonym the provider escaped (`Party \"B\"`) still matches.
   */
  readonly structured?: boolean;
}

/**
 * A structured reply wrapped in one Markdown code fence (``` or ```json, the shape the harness strips with
 * `stripJsonCodeFence`): the text through the opening fence, the body, and the closing fence with anything after it.
 */
interface JsonFence {
  readonly open: string;
  readonly body: string;
  readonly close: string;
}

function splitJsonFence(text: string): JsonFence | undefined {
  const trimmed = text.trim();
  if (!trimmed.startsWith('```') || !trimmed.endsWith('```') || trimmed.length < 6) return undefined;
  const start = text.indexOf('```');
  const hasLanguage = text.startsWith('json', start + 3);
  const openEnd = start + 3 + (hasLanguage ? 4 : 0);
  const closeAt = text.lastIndexOf('```');
  if (closeAt <= openEnd) return undefined;
  return { open: text.slice(0, openEnd), body: text.slice(openEnd, closeAt), close: text.slice(closeAt) };
}

export function createRestoreStream(pairs: readonly PseudonymPair[], options: RestoreStreamOptions = {}): RestoreStream {
  const text = createRestorer(pairs);
  const reasoning = createRestorer(pairs);
  const structured = options.structured === true;
  let heldStructured = '';
  /**
   * The structured reply's whole text restored as JSON string values — inside its fence when the model wrapped the
   * JSON in a Markdown code fence — or as prose when the reply is neither bare nor fenced valid JSON.
   */
  const restoreStructuredTail = (): string => {
    const whole = heldStructured;
    heldStructured = '';
    if (whole === '') return '';
    if (isJsonText(whole)) return restoreJsonText(whole, pairs);
    const fence = splitJsonFence(whole);
    if (fence !== undefined && isJsonText(fence.body)) return `${fence.open}${restoreJsonText(fence.body, pairs)}${fence.close}`;
    return restoreText(whole, pairs);
  };
  return {
    step(chunk: ChatChunk): ChatChunk {
      const out: ChatChunk = { ...chunk };
      if (structured) {
        // Held to the terminal chunk: restoring inside streamed JSON text would insert unescaped names.
        delete out.delta;
        if (chunk.delta !== undefined) heldStructured += chunk.delta;
        if (chunk.finishReason !== undefined) {
          const restored = restoreStructuredTail();
          if (restored !== '') out.delta = restored;
        }
      } else if (chunk.delta !== undefined) {
        out.delta = text.push(chunk.delta);
      }
      if (chunk.reasoningDelta !== undefined) out.reasoningDelta = reasoning.push(chunk.reasoningDelta);
      if (chunk.toolCalls !== undefined) out.toolCalls = restoreToolCalls(chunk.toolCalls, pairs);
      if (chunk.reasoning !== undefined) out.reasoning = restoreReasoning(chunk.reasoning, pairs);
      if (chunk.finishReason !== undefined) {
        if (!structured) {
          const tail = text.flush();
          if (tail !== '') out.delta = (out.delta ?? '') + tail;
        }
        const other = reasoning.flush();
        if (other !== '') out.reasoningDelta = (out.reasoningDelta ?? '') + other;
      }
      return out;
    },
    end(): ChatChunk | undefined {
      const tail = structured ? restoreStructuredTail() : text.flush();
      const other = reasoning.flush();
      if (tail === '' && other === '') return undefined;
      return { ...(tail === '' ? {} : { delta: tail }), ...(other === '' ? {} : { reasoningDelta: other }) };
    },
  };
}

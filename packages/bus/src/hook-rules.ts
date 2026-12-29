/**
 * Hooks: the shape and the structural rules both the bus and the store state — [command-bus.md §9](../../../docs/architecture/command-bus.md),
 * [project-format.md §2](../../../docs/architecture/project-format.md), [hooks.md](../../../docs/architecture/hooks.md).
 *
 * A hook is a writer-authored check the harness runs at a point of the agent's turn. It is data, never code: the only handler a project
 * file may carry is the pure `check` kind, so a hook read from a shared folder can at worst warn, block or add a labelled note, and never
 * runs anything. The bus owns this module because `hook.save` has to refuse a malformed hook before any effect, and the store (which
 * depends on the bus) reads the same checks when it loads `agent.hooks`. The checks that need the coherence module (that a check id
 * exists) and the project (that a status is in the vocabulary) are the harness's, at the time the hook runs.
 */

import { containsWholeWord, foldForMatch } from '@caotang/i18n';

import { codePoints, invalid } from './params.js';
import { ok, type CommandError, type Result } from './result.js';
import { isCrockfordId, isPlainObject, unknownKeyOf } from './rule-shape.js';

/** Hooks in one project. */
export const HOOKS_MAX = 20;
export const HOOK_NAME_MAX = 60;
/** Patterns in one `pattern` check. */
export const HOOK_PATTERNS_MAX = 50;
/** One pattern and one message, in characters. */
export const HOOK_TEXT_MAX = 300;
export const HOOK_LIST_MAX = 30;
export const HOOK_TOOLS_MAX = 50;
export const HOOK_TOOL_NAME_MAX = 200;
export const HOOK_STATUS_MAX = 60;
export const HOOK_WORDS_MAX = 1_000_000;
/** Pairs in one pseudonym map (hooks.md §5). */
export const HOOK_PSEUDONYMS_MAX = 100;
/** Characters in one side of a pseudonym pair. */
export const HOOK_PSEUDONYM_MAX = 120;

/** Every lifecycle event a hook may name (hooks.md §2). */
export const HOOK_EVENTS = ['tool.before', 'tool.after', 'export.before', 'export.after', 'project.save', 'turn.submit', 'turn.end', 'provider.before'] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];

/** The events this build runs. */
export const HOOK_EVENTS_RUN: readonly HookEvent[] = HOOK_EVENTS;

export const HOOK_ISSUERS = ['agent', 'user', 'any'] as const;
export const HOOK_SEVERITIES = ['error', 'warning', 'info'] as const;

export interface HookMatcher {
  /** Registry or qualified external tool names, or globs with `*` as a rule's tool takes (`notes.*`). Absent means every call. */
  readonly tools?: readonly string[];
  /** Absent means `agent` for a tool event. */
  readonly issuedBy?: (typeof HOOK_ISSUERS)[number];
}

/** One pair of a pseudonym map: a party's real wording and what a cloud provider sees instead. */
export interface PseudonymPair {
  readonly from: string;
  readonly to: string;
}

/**
 * The pure checks. A pattern is a literal, whole-word text: no regular expression is stored or run. `confidentiality` is
 * the one check at `provider.before`: it can refuse a non-local provider call and carry the party pseudonym map.
 */
export type HookCheck =
  | { readonly kind: 'coherence'; readonly checks: readonly string[]; readonly severityAtLeast?: (typeof HOOK_SEVERITIES)[number] }
  | { readonly kind: 'pattern'; readonly patterns: readonly { readonly match: string; readonly message: string }[] }
  | { readonly kind: 'status'; readonly allowed: readonly string[] }
  | { readonly kind: 'words'; readonly min?: number; readonly max?: number; readonly limits?: true }
  | { readonly kind: 'deny'; readonly reason: string }
  | { readonly kind: 'confidentiality'; readonly localOnly?: boolean; readonly pseudonyms?: readonly PseudonymPair[] };

export interface ProjectHook {
  /** "h_" + 10 Crockford base32, minted once. */
  readonly id: string;
  /** Shown on cards and in reports: `No “suddenly”`. */
  readonly name: string;
  readonly event: HookEvent;
  readonly matcher?: HookMatcher;
  /** The only handler kind a project file may hold. */
  readonly handler: { readonly kind: 'check'; readonly check: HookCheck };
  /** What a failed check does at `tool.before`: `block` refuses the step, `warn` (the default) only says so. */
  readonly onBlock?: 'block' | 'warn';
  /** A hook that errors warns by default; with this it blocks. */
  readonly failClosed?: boolean;
  readonly enabled: boolean;
  /**
   * The hall that wrote this hook, as `hall:<id>@<version>` ([halls.md §5.1](docs/architecture/halls.md)). Absent for a hook the writer
   * made; `hall.apply` stamps it on every hook it writes, `hook.save` keeps it through an edit, and Project details offers a hook whose
   * origin names a hall other than the project's current one for removal, one at a time, kept by default.
   */
  readonly origin?: string;
}

/**
 * The fixed refusal for a merged map whose entries collide under the matching fold (two names, or two pseudonyms, that
 * fold to the same text). It names no party and no identifier, because a refusal is stored on the turn and can be
 * rendered into a later request.
 */
export const CONFIDENTIALITY_MAP_CONFLICT =
  'Confidentiality mode cannot send to a cloud provider: the project’s party map has two entries that become the same name or pseudonym after case folding, so a reply could be restored to the wrong party. Make each name and each pseudonym distinct in Settings › Hooks.';

/**
 * The confidentiality policy a project's hooks give the gateway (provider-gateway.md §10): `localOnly` when an enabled
 * `provider.before` hook with a `confidentiality` check sets it (whatever `onBlock` says — the lock does not soften),
 * and the pseudonym pairs every enabled `provider.before` confidentiality hook carries. Entries are compared after the
 * same folding the gateway matches with, so case- or composition-equivalent duplicates are caught; a collision between
 * entries sets `refusal`, and the gateway refuses cloud calls rather than silently dropping one side. Undefined when
 * the project has none, which is mode off.
 */
export function confidentialityPolicyOf(
  hooks: readonly ProjectHook[] | undefined,
): { readonly localOnly: boolean; readonly pseudonyms: readonly PseudonymPair[]; readonly refusal?: string } | undefined {
  let localOnly = false;
  const pseudonyms: PseudonymPair[] = [];
  const seenFrom = new Set<string>();
  const seenTo = new Set<string>();
  let conflict = false;
  for (const hook of hooks ?? []) {
    if (!hook.enabled || hook.event !== 'provider.before') continue;
    const check = hook.handler.check;
    if (check.kind !== 'confidentiality') continue;
    // The lock is the check's own meaning: localOnly refuses a non-local call whatever onBlock says.
    if (check.localOnly === true) localOnly = true;
    for (const pair of check.pseudonyms ?? []) {
      const fromKey = foldForMatch(pair.from);
      const toKey = foldForMatch(pair.to);
      // A pseudonym may not be another protected name (in either direction), and a pair may not map a side to itself.
      if (fromKey === toKey || seenFrom.has(fromKey) || seenTo.has(toKey) || seenTo.has(fromKey) || seenFrom.has(toKey)) {
        conflict = true;
        continue;
      }
      seenFrom.add(fromKey);
      seenTo.add(toKey);
      pseudonyms.push({ from: pair.from, to: pair.to });
    }
  }
  if (!conflict) {
    // An alias (pseudonym) must not contain a protected name as a whole word: the wire text would carry that name.
    for (const pair of pseudonyms) {
      if (pseudonyms.some((other) => containsWholeWord(pair.to, other.from))) {
        conflict = true;
        break;
      }
    }
  }
  if (!localOnly && pseudonyms.length === 0 && !conflict) return undefined;
  return { localOnly, pseudonyms, ...(conflict ? { refusal: CONFIDENTIALITY_MAP_CONFLICT } : {}) };
}

/** A hook as `hook.save` takes it: the store mints the id when there is none. */
export type HookDraft = Omit<ProjectHook, 'id'> & { readonly id?: string };

const HOOK_KEYS = ['id', 'name', 'event', 'matcher', 'handler', 'onBlock', 'failClosed', 'enabled', 'origin'] as const;

/**
 * A hook's provenance tag: the hall that wrote it and the definition version, as `hall:study@1`. A hall id this build does not know is
 * kept as written, the same posture as an unknown `hall.id` (halls.md §4.1), so a project made by a newer build keeps its tag.
 */
export function isHookOrigin(value: unknown): value is string {
  return typeof value === 'string' && /^hall:[a-z][a-z0-9-]{1,39}@[1-9][0-9]*$/.test(value);
}

/** Whether `value` is a hook id: `h_` and ten Crockford characters. Scanned, not matched by a pattern. */
export function isHookId(value: unknown): value is string {
  return isCrockfordId(value, 'h_');
}

/** A check id (`pov.coverage`): lower-case words joined by dots and hyphens. Whether the coherence module has it is the harness's check. */
export function isHookCheckId(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 60) return false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    const allowed = (code >= 97 && code <= 122) || code === 46 || code === 45;
    if (!allowed) return false;
  }
  return true;
}

/** A closed key set: the first key outside `allowed` is the refusal, with the hook's own hint for `regex`. */
const unknownKey = (value: Record<string, unknown>, allowed: readonly string[], at: string): Result<never, CommandError> | undefined =>
  unknownKeyOf(value, allowed, at, 'hook', (key) => (key === 'regex' ? 'a pattern is a literal word or phrase; regular expressions are not supported' : undefined));

const SECRET_LIKE = /\bsk-[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._~+/=-]+/i;

/** Whether a map entry has the shape of a credential: the map holds names only (hooks.md §5). */
function secretLike(value: string): boolean {
  return SECRET_LIKE.test(value);
}

function textField(value: unknown, at: string, max: number, what: string): Result<string, CommandError> {
  if (typeof value !== 'string' || value.trim() === '') return invalid(`${at} must be non-blank text`, `give the hook ${what}`, at);
  if (codePoints(value) > max) return invalid(`${at} is over ${max} characters`, `shorten it to ${max} characters or fewer`, at);
  return ok(value);
}

function stringList(value: unknown, at: string, max: number, itemMax: number, valid: (item: string) => boolean, what: string): Result<string[], CommandError> {
  if (!Array.isArray(value) || value.length === 0) return invalid(`${at} must be a list with at least one ${what}`, `name at least one ${what}`, at);
  if (value.length > max) return invalid(`${at} lists more than ${max} items`, `keep it to ${max} or fewer`, at);
  const out: string[] = [];
  for (const [index, item] of (value as unknown[]).entries()) {
    if (typeof item !== 'string' || item.trim() === '' || codePoints(item) > itemMax || !valid(item)) {
      return invalid(`${at}[${index}] is not a valid ${what}`, `each ${what} is non-blank text of at most ${itemMax} characters`, `${at}[${index}]`);
    }
    out.push(item);
  }
  return ok(out);
}

function readMatcher(raw: unknown): Result<HookMatcher, CommandError> {
  if (!isPlainObject(raw)) return invalid('hook.matcher must be an object', 'give { "tools": [...] } or leave the matcher out', 'matcher');
  const stray = unknownKey(raw, ['tools', 'issuedBy'], 'matcher');
  if (stray !== undefined) return stray;
  const out: { tools?: string[]; issuedBy?: (typeof HOOK_ISSUERS)[number] } = {};
  if (raw['tools'] !== undefined) {
    const tools = stringList(raw['tools'], 'matcher.tools', HOOK_TOOLS_MAX, HOOK_TOOL_NAME_MAX, () => true, 'tool name');
    if (!tools.ok) return tools;
    out.tools = tools.value;
  }
  if (raw['issuedBy'] !== undefined) {
    if (!(HOOK_ISSUERS as readonly unknown[]).includes(raw['issuedBy'])) return invalid('matcher.issuedBy must be agent, user or any', 'use one of agent, user, any', 'matcher.issuedBy');
    out.issuedBy = raw['issuedBy'] as (typeof HOOK_ISSUERS)[number];
  }
  return ok(out);
}

function readWords(raw: Record<string, unknown>): Result<HookCheck, CommandError> {
  const bound = (key: 'min' | 'max'): Result<number | undefined, CommandError> => {
    const value = raw[key];
    if (value === undefined) return ok(undefined);
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > HOOK_WORDS_MAX) {
      return invalid(`check.${key} must be a whole number from 0 to ${HOOK_WORDS_MAX}`, 'give a word count', `check.${key}`);
    }
    return ok(value);
  };
  const min = bound('min');
  if (!min.ok) return min;
  const max = bound('max');
  if (!max.ok) return max;
  const limits = raw['limits'];
  if (limits !== undefined && limits !== true) {
    return invalid('check.limits must be true when given', 'pass true, or leave limits out', 'check.limits');
  }
  if (min.value === undefined && max.value === undefined && limits !== true) {
    return invalid('a words check needs a min, a max or limits', 'give min, max or limits: true', 'check');
  }
  if (min.value !== undefined && max.value !== undefined && min.value > max.value) return invalid('check.min is above check.max', 'swap them, or lower min', 'check.min');
  return ok({
    kind: 'words',
    ...(min.value === undefined ? {} : { min: min.value }),
    ...(max.value === undefined ? {} : { max: max.value }),
    ...(limits === true ? { limits: true } : {}),
  });
}

function readCheck(raw: unknown): Result<HookCheck, CommandError> {
  if (!isPlainObject(raw)) return invalid('handler.check must be an object', 'give { "kind": "pattern" | "coherence" | "status" | "words" | "deny", ... }', 'check');
  switch (raw['kind']) {
    case 'coherence': {
      const stray = unknownKey(raw, ['kind', 'checks', 'severityAtLeast'], 'check');
      if (stray !== undefined) return stray;
      const checks = stringList(raw['checks'], 'check.checks', HOOK_LIST_MAX, 60, isHookCheckId, 'check id');
      if (!checks.ok) return checks;
      if (raw['severityAtLeast'] !== undefined && !(HOOK_SEVERITIES as readonly unknown[]).includes(raw['severityAtLeast'])) {
        return invalid('check.severityAtLeast must be error, warning or info', 'use one of error, warning, info', 'check.severityAtLeast');
      }
      return ok({ kind: 'coherence', checks: checks.value, ...(raw['severityAtLeast'] === undefined ? {} : { severityAtLeast: raw['severityAtLeast'] as (typeof HOOK_SEVERITIES)[number] }) });
    }
    case 'pattern': {
      const stray = unknownKey(raw, ['kind', 'patterns'], 'check');
      if (stray !== undefined) return stray;
      const list = raw['patterns'];
      if (!Array.isArray(list) || list.length === 0) return invalid('check.patterns must list at least one pattern', 'give { "match": "word", "message": "why" }', 'check.patterns');
      if (list.length > HOOK_PATTERNS_MAX) return invalid(`check.patterns lists more than ${HOOK_PATTERNS_MAX} patterns`, `keep it to ${HOOK_PATTERNS_MAX} or fewer`, 'check.patterns');
      const patterns: { match: string; message: string }[] = [];
      for (const [index, item] of (list as unknown[]).entries()) {
        const at = `check.patterns[${index}]`;
        if (!isPlainObject(item)) return invalid(`${at} must be an object`, 'give { "match": "word", "message": "why" }', at);
        const bad = unknownKey(item, ['match', 'message'], at);
        if (bad !== undefined) return bad;
        const match = textField(item['match'], `${at}.match`, HOOK_TEXT_MAX, 'the word or phrase to look for');
        if (!match.ok) return match;
        const message = textField(item['message'], `${at}.message`, HOOK_TEXT_MAX, 'a message that says why');
        if (!message.ok) return message;
        patterns.push({ match: match.value, message: message.value });
      }
      return ok({ kind: 'pattern', patterns });
    }
    case 'status': {
      const stray = unknownKey(raw, ['kind', 'allowed'], 'check');
      if (stray !== undefined) return stray;
      const allowed = stringList(raw['allowed'], 'check.allowed', HOOK_LIST_MAX, HOOK_STATUS_MAX, () => true, 'status');
      return allowed.ok ? ok({ kind: 'status', allowed: allowed.value }) : allowed;
    }
    case 'words': {
      const stray = unknownKey(raw, ['kind', 'min', 'max', 'limits'], 'check');
      return stray ?? readWords(raw);
    }
    case 'deny': {
      const stray = unknownKey(raw, ['kind', 'reason'], 'check');
      if (stray !== undefined) return stray;
      const reason = textField(raw['reason'], 'check.reason', HOOK_TEXT_MAX, 'a reason that says why the call is refused');
      return reason.ok ? ok({ kind: 'deny', reason: reason.value }) : reason;
    }
    case 'confidentiality': {
      const stray = unknownKey(raw, ['kind', 'localOnly', 'pseudonyms'], 'check');
      if (stray !== undefined) return stray;
      const localOnly = raw['localOnly'];
      if (localOnly !== undefined && typeof localOnly !== 'boolean') return invalid('check.localOnly must be true or false', 'use true or false', 'check.localOnly');
      const list = raw['pseudonyms'];
      const pseudonyms: PseudonymPair[] = [];
      if (list !== undefined) {
        if (!Array.isArray(list)) return invalid('check.pseudonyms must be a list of { "from", "to" } pairs', 'give a list of pairs the map holds, or leave it out', 'check.pseudonyms');
        if (list.length > HOOK_PSEUDONYMS_MAX) return invalid(`check.pseudonyms lists more than ${HOOK_PSEUDONYMS_MAX} pairs`, `keep it to ${HOOK_PSEUDONYMS_MAX} or fewer`, 'check.pseudonyms');
        const seenFrom = new Set<string>();
        const seenTo = new Set<string>();
        for (const [index, item] of (list as unknown[]).entries()) {
          const at = `check.pseudonyms[${index}]`;
          if (!isPlainObject(item)) return invalid(`${at} must be an object`, 'give { "from": "legal name", "to": "pseudonym" }', at);
          const bad = unknownKey(item, ['from', 'to'], at);
          if (bad !== undefined) return bad;
          const from = textField(item['from'], `${at}.from`, HOOK_PSEUDONYM_MAX, 'the name to replace');
          if (!from.ok) return from;
          const to = textField(item['to'], `${at}.to`, HOOK_PSEUDONYM_MAX, 'the pseudonym a cloud provider sees');
          if (!to.ok) return to;
          if (secretLike(from.value) || secretLike(to.value)) return invalid(`${at} looks like a key or token`, 'the map holds names only; keys and tokens never go into a project', at);
          // Compare the way the gateway matches: case- and composition-insensitively with full case folding.
          const fromKey = foldForMatch(from.value);
          const toKey = foldForMatch(to.value);
          if (fromKey === toKey || seenFrom.has(fromKey) || seenTo.has(toKey)) return invalid(`${at} repeats a name or a pseudonym`, 'each name and each pseudonym appears once, ignoring case and Unicode composition', at);
          // A pseudonym may not be another protected name, and a name may not be another entry’s pseudonym: either would disclose a name or silently replace an identity.
          if (seenTo.has(fromKey)) return invalid(`${at}.from is already used as a pseudonym`, 'a pseudonym must not be another entry’s protected name', at);
          if (seenFrom.has(toKey)) return invalid(`${at}.to is another protected name`, 'a pseudonym must not be another entry’s protected name', at);
          seenFrom.add(fromKey);
          seenTo.add(toKey);
          pseudonyms.push({ from: from.value, to: to.value });
        }
      }
      // An alias (pseudonym) must not contain any protected name as a whole word (its own included): the cloud would
      // receive that name inside the pseudonym. Checked after all names are known, against the shared folded matcher.
      for (const [index, pair] of pseudonyms.entries()) {
        if (pseudonyms.some((other) => containsWholeWord(pair.to, other.from))) {
          return invalid(`check.pseudonyms[${index}].to contains a protected name`, 'a pseudonym must not contain any protected name as a whole word; choose an alias that repeats no name in the map', `check.pseudonyms[${index}].to`);
        }
      }
      if (localOnly !== true && pseudonyms.length === 0) {
        return invalid('a confidentiality check needs localOnly: true, a pseudonym map, or both', 'set localOnly to true, give a pseudonym map, or both', 'check');
      }
      return ok({ kind: 'confidentiality', ...(localOnly === undefined ? {} : { localOnly }), ...(pseudonyms.length === 0 ? {} : { pseudonyms }) });
    }
    default:
      return invalid(`check.kind ${typeof raw['kind'] === 'string' ? `"${raw['kind']}"` : 'is missing, and'} is not a check this build has`, 'use coherence, pattern, status, words, deny or confidentiality', 'check.kind');
  }
}

/**
 * Reads one hook, as the bus and the store's load both read it. `requireId` is the load's: a stored hook has its id, while a draft
 * may leave it for the store to mint. The result is a new object holding only the fields a hook has, so no extra key is carried along.
 */
export function readHook(raw: unknown, requireId: boolean): Result<HookDraft, CommandError> {
  if (!isPlainObject(raw)) return invalid('hook must be an object', 'give { name, event, handler, enabled }', 'hook');
  const stray = unknownKey(raw, HOOK_KEYS, 'hook');
  if (stray !== undefined) return stray;
  if (raw['id'] === undefined ? requireId : !isHookId(raw['id'])) {
    return invalid('hook.id must be h_ followed by 10 base32 characters', requireId ? 'a stored hook has an id' : 'leave the id out of a new hook; it is minted', 'hook.id');
  }
  const name = textField(raw['name'], 'hook.name', HOOK_NAME_MAX, 'a name');
  if (!name.ok) return name;
  if (!(HOOK_EVENTS as readonly unknown[]).includes(raw['event'])) {
    return invalid(`hook.event ${typeof raw['event'] === 'string' ? `"${raw['event']}"` : 'is missing, and'} is not a hook event`, `use one of: ${HOOK_EVENTS.join(', ')}`, 'hook.event');
  }
  const handler = raw['handler'];
  if (!isPlainObject(handler)) return invalid('hook.handler must be an object', 'give { "kind": "check", "check": { ... } }', 'hook.handler');
  if (handler['kind'] !== 'check') {
    return invalid(
      `hook.handler.kind ${typeof handler['kind'] === 'string' ? `"${handler['kind']}"` : 'is missing, and'} is not allowed in a project file`,
      'a project file holds only "check" hooks; anything that runs code or calls a model stays out of a folder that others can open',
      'hook.handler.kind',
    );
  }
  const bad = unknownKey(handler, ['kind', 'check'], 'handler');
  if (bad !== undefined) return bad;
  const check = readCheck(handler['check']);
  if (!check.ok) return check;
  const event = raw['event'] as HookEvent;
  // The provider event runs only the confidentiality check, and that check runs only there: no other kind is inert or half-run.
  if (event === 'provider.before' && check.value.kind !== 'confidentiality') {
    return invalid('a provider.before hook must use the confidentiality check', 'use { "kind": "confidentiality", ... } at provider.before; other check kinds run on tool, turn, save and export events', 'check.kind');
  }
  if (check.value.kind === 'confidentiality' && event !== 'provider.before') {
    return invalid('a confidentiality check runs only at provider.before', 'set hook.event to "provider.before"', 'hook.event');
  }
  const matcher = raw['matcher'] === undefined ? undefined : readMatcher(raw['matcher']);
  if (matcher !== undefined && !matcher.ok) return matcher;
  if (raw['onBlock'] !== undefined && raw['onBlock'] !== 'block' && raw['onBlock'] !== 'warn') return invalid('hook.onBlock must be block or warn', 'use block or warn', 'hook.onBlock');
  if (raw['failClosed'] !== undefined && typeof raw['failClosed'] !== 'boolean') return invalid('hook.failClosed must be true or false', 'use true or false', 'hook.failClosed');
  if (raw['enabled'] !== undefined && typeof raw['enabled'] !== 'boolean') return invalid('hook.enabled must be true or false', 'use true or false', 'hook.enabled');
  if (raw['origin'] !== undefined && !isHookOrigin(raw['origin'])) return invalid('hook.origin must be hall:<id>@<version>', 'leave origin out, or tag a hall hook as hall:study@1', 'hook.origin');
  return ok({
    ...(raw['id'] === undefined ? {} : { id: raw['id'] as string }),
    name: name.value,
    event: raw['event'] as HookEvent,
    ...(matcher === undefined ? {} : { matcher: matcher.value }),
    handler: { kind: 'check', check: check.value },
    ...(raw['onBlock'] === undefined ? {} : { onBlock: raw['onBlock'] as 'block' | 'warn' }),
    ...(raw['failClosed'] === undefined ? {} : { failClosed: raw['failClosed'] as boolean }),
    enabled: raw['enabled'] !== false,
    ...(raw['origin'] === undefined ? {} : { origin: raw['origin'] as string }),
  });
}

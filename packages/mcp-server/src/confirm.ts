/**
 * Write-confirm across the MCP boundary — extensibility.md §9, and the MRTR shape of
 * the 2026-07-28 revision.
 *
 * A write-confirm tool is run only after the user has accepted a confirmation in the
 * host's own dialog. The server cannot draw that dialog. It asks for one by returning
 * an `input_required` result with an embedded elicitation whose schema is exactly
 * `{ confirmed: boolean }`, and the host renders it. The host answers, and retries
 * the call with the answer in `inputResponses` and the server's `requestState` echoed
 * back. Three things make the retry safe to act on:
 *
 *   - **The state is sealed.** `requestState` is an HMAC-SHA256 envelope from the
 *     SDK's codec, with an expiry. The server verifies it before the handler runs,
 *     and a tampered, expired or foreign state (one sealed by an earlier process)
 *     is refused with `-32602`. It is signed, not
 *     encrypted, so it carries no secret: the tool, a digest of the arguments, the
 *     turn and call ids, and a nonce.
 *   - **The answer is bound to the arguments.** The state holds a digest of the
 *     tool name and arguments the confirmation was asked for. A retry that changes
 *     the arguments is asked again, and the old answer is not applied to them.
 *   - **A confirmed call runs once.** The nonce is remembered for the state's
 *     lifetime. A replay of an accepted retry returns the first answer and writes
 *     nothing again, so a host that resends a request cannot double a write.
 *
 * What the server cannot do is check that a human clicked accept. The answer is
 * whatever the calling host reports, and that is what the bearer token is for: it
 * is the boundary, and the dialog is the host's promise to the user. The README says
 * so, and the elicitation text names the change in words, so the dialog is honest.
 *
 * The confirmation text never carries a document body, a description or an alias: a summary
 * of the change, the titles and names it touches, and for a document import its title and word
 * count (extensibility §9: an elicitation form never carries long private content).
 */

import { createHash, randomBytes } from 'node:crypto';

import type { CallToolResult } from '@modelcontextprotocol/server';
import { createRequestStateCodec, type InputResponseView, type RequestStateCodec } from '@modelcontextprotocol/server';
import { assertNever, defineMachine, type MachineTable } from '@caotang/machine';
import { parseDeriveReply } from '@caotang/harness';
import { parseSynopsisReply } from '@caotang/harness/synopsis-external';
import { countBody, type ProjectState } from '@caotang/store';

import { createTtlMap } from './ttl-map.js';

/** The key the confirmation is requested under, and read back from `inputResponses`. */
export const CONFIRM_KEY = 'confirm';

/** How long a confirmation may stay open. A person answering a dialog is slower than a model. */
export const ROUND_TTL_SECONDS = 1800;

/** What the sealed `requestState` carries from one round of a confirmation to the next. */
export interface RoundState {
  readonly v: 1;
  readonly tool: string;
  readonly digest: string;
  readonly turnId: string;
  readonly callId: string;
  readonly nonce: string;
}

export type ConfirmationRoundState =
  | { readonly kind: 'unasked' }
  | { readonly kind: 'asked'; readonly round: RoundState }
  | { readonly kind: 'accepted'; readonly round: RoundState }
  | { readonly kind: 'declined'; readonly round: RoundState }
  | { readonly kind: 'cancelled'; readonly round: RoundState }
  | { readonly kind: 'not-confirmed'; readonly round: RoundState };

export type ConfirmationRoundEvent =
  | { readonly type: 'ask'; readonly round: RoundState }
  | { readonly type: 'answer'; readonly reply: InputResponseView };

export const confirmationRoundTable: MachineTable<ConfirmationRoundState, ConfirmationRoundEvent> = {
  id: 'mcp.confirmation-round',
  initial: 'unasked',
  final: ['accepted', 'declined', 'cancelled', 'not-confirmed'],
  on: {
    unasked: { ask: ['asked'] },
    asked: { answer: ['asked', 'accepted', 'declined', 'cancelled', 'not-confirmed'] },
    accepted: {},
    declined: {},
    cancelled: {},
    'not-confirmed': {},
  },
};

export function stepConfirmationRound(state: ConfirmationRoundState, event: ConfirmationRoundEvent): ConfirmationRoundState {
  switch (state.kind) {
    case 'unasked':
      return event.type === 'ask' ? { kind: 'asked', round: event.round } : state;
    case 'asked': {
      if (event.type !== 'answer' || event.reply.kind !== 'elicit') return state;
      const reply = event.reply;
      if (reply.action === 'accept' && reply.content?.['confirmed'] === true) return { kind: 'accepted', round: state.round };
      if (reply.action === 'decline') return { kind: 'declined', round: state.round };
      if (reply.action === 'cancel') return { kind: 'cancelled', round: state.round };
      return { kind: 'not-confirmed', round: state.round };
    }
    case 'accepted':
    case 'declined':
    case 'cancelled':
    case 'not-confirmed':
      return state;
    default:
      return assertNever(state);
  }
}

export const confirmationRoundMachine = defineMachine(confirmationRoundTable, stepConfirmationRound);

/** A canonical JSON text: object keys sorted at every depth, so one value has one spelling. */
export function stableJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) out[key] = sortKeys((value as Record<string, unknown>)[key]);
    return out;
  }
  return value;
}

/** The digest a confirmation is bound to: the tool name and its exact arguments. */
export function argsDigest(name: string, args: unknown): string {
  return createHash('sha256').update(stableJson({ name, args })).digest('base64url');
}

function clip(text: string, max = 120): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

/** The title of a node the change names, by its id, or `undefined` when the project does not hold it. */
export type TitleOf = (id: string) => string | undefined;

/** The title of a binder node in the project, for a confirmation that names a node. */
export function titleOfNode(state: ProjectState, id: string): string | undefined {
  return state.manifest.tree.find((node) => node.id === id)?.title;
}

/** How many items a confirmation lists before it says how many more there are. The dialog is short, and the list is for a glance. */
const LISTED = 3;

/** The first few items, joined, with how many more there are. */
function listedOf(items: readonly string[]): string {
  const shown = items.slice(0, LISTED);
  const more = items.length - shown.length;
  return more > 0 ? `${shown.join(', ')}, and ${more} more` : shown.join(', ');
}

/** A count and its noun, singular or plural. */
function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** A word-count change with its sign: `+120`, `-8`, `0`. */
function signed(delta: number): string {
  return delta > 0 ? `+${delta}` : `${delta}`;
}

/** A value a confirmation quotes, clipped, or `undefined` when there is nothing to quote. */
function quotedOf(value: unknown, max = 60): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? `"${clip(value, max)}"` : undefined;
}

/** A list of records under a key, or none when the key holds no list. */
function recordsOf(params: Readonly<Record<string, unknown>>, key: string): Record<string, unknown>[] {
  return Array.isArray(params[key]) ? (params[key] as Record<string, unknown>[]) : [];
}

/** One binder operation, in words: what it does, and the node or parent it names by title. */
function binderOperationOf(op: Record<string, unknown>, named: (id: unknown) => string): string {
  if (op['action'] === 'create') {
    const kind = op['type'] === 'folder' ? 'folder' : 'document';
    const title = quotedOf(op['title']);
    return `add a ${kind}${title === undefined ? '' : ` ${title}`} under ${named(op['parent'])}`;
  }
  if (op['action'] === 'move') return `move ${named(op['node'])} under ${named(op['newParent'])}`;
  if (op['action'] === 'rename') return `rename ${named(op['node'])} to ${quotedOf(op['title']) ?? 'a new title'}`;
  return 'a binder change';
}

/**
 * One codex entry, in words: its name and type when it is made or imported, and its name when it is changed. An update names the entry
 * by its id, so the name comes from the project (`nameOfEntry`); an update that does not hold the id names the entry it repeats, if any.
 */
function codexEntryOf(entry: Record<string, unknown>, nameOfEntry: TitleOf): string {
  if (entry['action'] === 'update') {
    const id = typeof entry['id'] === 'string' ? entry['id'] : '';
    const held = nameOfEntry(id);
    return `change ${(held === undefined ? quotedOf(entry['name']) : quotedOf(held)) ?? 'an entry'}`;
  }
  const type = typeof entry['type'] === 'string' ? ` (${clip(entry['type'], 24)})` : '';
  return `add ${quotedOf(entry['name']) ?? 'an entry'}${type}`;
}

/** The name of a codex entry in the project, by its id, or `undefined` when the project does not hold it. */
export function codexEntryNameOf(state: ProjectState, id: string): string | undefined {
  return state.manifest.codex?.find((entry) => entry.id === id)?.name;
}

/** The scene fields a timeline edit can change, in the words the writer knows them by. */
const TIMELINE_FIELD_WORDS: Readonly<Record<string, string>> = {
  dayOffset: 'day',
  durationDays: 'duration',
  timelineMode: 'mode',
  pov: 'point of view',
  storyPart: 'story part',
  mainStory: 'main-story mark',
  after_add: '“after” links',
  after_remove: '“after” links',
};

/** One timeline op, in words: the scene it changes and which fields, where it goes, or how many days a shift moves. */
function timelineOpWords(op: Record<string, unknown>, named: (id: unknown) => string): string {
  if (op['op'] === 'move') return `move ${named(op['nodeId'])} under ${named(op['newParentId'])}`;
  if (op['op'] === 'shift') {
    const scenes = Array.isArray(op['nodeIds']) ? op['nodeIds'].length : 0;
    const delta = typeof op['delta'] === 'number' ? op['delta'] : 0;
    return `move ${counted(scenes, 'scene', 'scenes')} by ${counted(Math.abs(delta), 'day', 'days')} ${delta < 0 ? 'earlier' : 'later'}`;
  }
  const patch = (op['patch'] ?? {}) as Record<string, unknown>;
  const fields = Object.keys(patch).map((key) => TIMELINE_FIELD_WORDS[key] ?? key);
  const cleared = Array.isArray(patch['clear']) ? (patch['clear'] as string[]).map((key) => TIMELINE_FIELD_WORDS[key] ?? key) : [];
  const words = [...new Set([...fields, ...cleared.map((field) => `${field} (cleared)`)])];
  return `change ${words.length === 0 ? 'a scene' : listedOf(words)} of ${named(op['nodeId'])}`;
}

/**
 * The change, in words, for the dialog. It names what the change touches: the titles of the nodes and the names and types of the
 * entries, the first few of each, and the export's selection and format. It never carries a body, a description or an alias. A tool
 * it does not know gets its name, and nothing else. `titleOf` and `entryNameOf` look up a node's title and a codex entry's name by
 * id, so an update names the entry it changes.
 */
export function confirmationSummary(
  name: string,
  params: Readonly<Record<string, unknown>>,
  titleOf: TitleOf = () => undefined,
  entryNameOf: TitleOf = () => undefined,
): string {
  // An id the project holds is named by its title. One it does not hold is quoted as given, so the dialog never hides what it names.
  const named = (id: unknown): string => (typeof id === 'string' ? `"${clip(titleOf(id) ?? id, 60)}"` : 'an item');

  switch (name) {
    case 'doc.import': {
      const title = typeof params['title'] === 'string' ? clip(params['title']) : '';
      const parent = typeof params['parent'] === 'string' ? named(params['parent']) : '""';
      const words = typeof params['body'] === 'string' ? countBody(params['body']).words : 0;
      return `import "${title}" (${words} words) under ${parent}`;
    }
    case 'binder.restructure': {
      const ops = recordsOf(params, 'ops');
      const head = `apply ${counted(ops.length, 'binder operation', 'binder operations')}`;
      const described = ops.map((op) => binderOperationOf(op, named));
      return described.length === 0 ? head : `${head}: ${listedOf(described)}`;
    }
    case 'codex.write': {
      const entries = recordsOf(params, 'entries');
      const head = `write ${counted(entries.length, 'codex entry', 'codex entries')}`;
      const described = entries.map((entry) => codexEntryOf(entry, entryNameOf));
      return described.length === 0 ? head : `${head}: ${listedOf(described)}`;
    }
    case 'timeline.edit': {
      const ops = recordsOf(params, 'ops');
      const head = `change the timeline in ${counted(ops.length, 'edit', 'edits')}`;
      const described = ops.map((op) => timelineOpWords(op, named));
      return described.length === 0 ? head : `${head}: ${listedOf(described)}`;
    }
    case 'codex.import': {
      const entries = recordsOf(params, 'entries');
      const head = `import ${counted(entries.length, 'codex entry', 'codex entries')}`;
      const described = entries.map((entry) => codexEntryOf(entry, entryNameOf));
      return described.length === 0 ? head : `${head}: ${listedOf(described)}`;
    }
    case 'scene.apply': {
      // The text is this call's arguments, and the dialog names the document and the change in words only (extensibility §9).
      const text = typeof params['text'] === 'string' ? params['text'] : '';
      const selected = params['mode'] === 'rewrite_selection' ? (params['selection'] as { exact?: unknown } | undefined)?.exact : undefined;
      const delta = countBody(text).words - (typeof selected === 'string' ? countBody(selected).words : 0);
      const verb = params['mode'] === 'rewrite_selection' ? 'rewrite a passage of' : params['mode'] === 'continue' ? 'continue' : 'write a draft into';
      return `${verb} ${named(params['doc'])} (${signed(delta)} ${Math.abs(delta) === 1 ? 'word' : 'words'})`;
    }
    case 'synopsis.apply': {
      const reply = typeof params['reply'] === 'string' ? params['reply'] : '';
      const maxWords = typeof params['max_words'] === 'number' ? params['max_words'] : 50;
      const parsed = parseSynopsisReply(reply, maxWords);
      const refs = Array.isArray(params['docs']) ? params['docs'].filter((doc): doc is string => typeof doc === 'string') : [];
      const count = parsed.ok ? parsed.value.items.length : 0;
      if (count === 0 || refs.length === 0) return 'apply a synopsis reply';
      return `write ${counted(count, 'synopsis', 'synopses')} for ${listedOf(refs.map(named))}`;
    }
    case 'shots.apply': {
      const reply = typeof params['reply'] === 'string' ? params['reply'] : '';
      const parsed = parseDeriveReply(reply);
      const shots = parsed.ok ? parsed.value.shots.length : 0;
      return shots === 0 ? `apply a storyboard reply for ${named(params['doc'])}` : `create ${counted(shots, 'storyboard shot', 'storyboard shots')} for ${named(params['doc'])}`;
    }
    case 'prompt.apply': {
      const vendor = typeof params['vendor'] === 'string' ? clip(params['vendor'], 32) : 'the vendor';
      const variation = typeof params['variation'] === 'string' ? clip(params['variation'], 32) : undefined;
      return variation === undefined ? `write the ${vendor} video prompt for ${named(params['shot'])}` : `write the ${variation} variant of the ${vendor} video prompt for ${named(params['shot'])}`;
    }
    case 'dialogue.apply': {
      const words = typeof params['ink'] === 'string' ? countBody(params['ink']).words : 0;
      return `add dialogue to ${named(params['doc'])} (${signed(words)} ${words === 1 ? 'word' : 'words'})`;
    }
    case 'export.compile': {
      const format = typeof params['format'] === 'string' ? clip(params['format'], 16) : 'a file';
      const recipe = quotedOf(params['recipeName']);
      const withRecipe = recipe === undefined ? '' : ` with the recipe ${recipe}`;
      const selection = params['selection'] as { root?: unknown; includeSubtrees?: unknown } | undefined;
      if (selection === undefined) return `compile ${recipe === undefined ? 'the manuscript' : `the recipe ${recipe}`} to ${format}`;
      if (selection.root === 'manuscript') return `compile the manuscript to ${format}${withRecipe}`;
      const alone = selection.includeSubtrees === false ? ' alone' : ' with everything under it';
      return `compile ${named(selection.root)}${alone} to ${format}${withRecipe}`;
    }
    default:
      return `run ${clip(name, 64)}`;
  }
}

/**
 * The question a host shows. `waitSeconds` is how long a 2025-era connection holds the question open (server.ts,
 * LEGACY_ROUND_TIMEOUT_MS), given only when this server has such a deadline: the 2026-07-28 path holds nothing open.
 */
export function confirmationMessage(summary: string, waitSeconds?: number): string {
  const head = `Caotang needs your confirmation to ${summary}. Nothing changes unless you accept.`;
  if (waitSeconds === undefined) return head;
  return `${head} This question waits ${waitSeconds} seconds; after that the call fails, nothing changes, and the call can be made again.`;
}

/** The embedded form: one boolean, named in its own schema, so a host can render it as a plain yes or no. */
export const CONFIRMATION_SCHEMA = {
  type: 'object' as const,
  properties: {
    confirmed: {
      type: 'boolean' as const,
      title: 'Make this change',
      description: 'Accept to let Caotang make this change. Decline, or cancel, and the project stays as it is.',
    },
  },
  required: ['confirmed'],
};

/**
 * The answer to a confirmation the server has run or is running, kept for its nonce's lifetime so that a
 * replay gets that answer and no second write. What is kept is the answer's promise, stored before the
 * write's save is awaited: a second accept that arrives while the first is still being saved gets the same
 * answer (command-bus §6: a confirmed call runs once).
 */
export interface ConfirmLedger {
  recall(nonce: string, now: number): Promise<CallToolResult> | undefined;
  remember(nonce: string, answer: Promise<CallToolResult>, expiresAt: number, now: number): void;
}

export function createConfirmLedger(): ConfirmLedger {
  const answers = createTtlMap<Promise<CallToolResult>>();
  return {
    recall: (nonce, now) => answers.get(nonce, now),
    remember: (nonce, answer, expiresAt, now) => answers.set(nonce, answer, expiresAt, now),
  };
}

/**
 * The codec that seals the round state. The key is random per process unless one is passed (a test passes one
 * to seal with and to refuse a foreign seal). Nothing is persisted, by decision: a server restart ends every
 * open confirmation, and a re-asked change writes nothing twice. A confirmation the server cannot verify, whether
 * it expired, was altered or was sealed by another process, is never acted on. The SDK answers every refused
 * state with one `-32602` "Invalid or expired requestState" and gives the server no seam to word it, so the
 * README names the restart as one cause.
 */
export function createRoundCodec(key: Uint8Array = randomBytes(32)): RequestStateCodec<RoundState> {
  return createRequestStateCodec<RoundState>({ key, ttlSeconds: ROUND_TTL_SECONDS });
}

/**
 * `codex.upsert` and `codex.attach` (codex.md §2, §7) and the codex limits the store's manifest validator quotes.
 *
 * The batch validator checks each op as the batch sees it so far — names, types, references and relations
 * seeded from the project and updated by earlier ops — and returns every failure per op (`batchRefusal`),
 * never a silently narrowed value. The applies and the op narrowing the apply does are the store's.
 */

import { ok, type CommandError, type PerOpFailure, type Result } from './result.js';
import { CITATION_AUTHORS_MAX, CITATION_FIELDS, CITATION_ITEM_TYPES, CITATION_YEAR_MAX, CITATION_YEAR_MIN } from './codex-citation.js';
import {
  CODEX_DETAIL_FIELDS_MAX,
  CODEX_DETAIL_FIELDS_PER_TYPE_MAX,
  CODEX_DETAIL_TEXT_MAX,
  isCodexDetailObject,
  matchesCodexDetail,
  readCodexDetailField,
  type CodexDetailField,
} from './codex-details.js';
import { CODEX_REFERENCE_MAX, codexReferenceId, referenceEditProblem } from './codex-references.js';
import { CODEX_RELATION_MAX, codexRelationId, relationEditProblem } from './codex-relations.js';
import type {
  CodexAttachParams,
  CodexUpsertOp,
  CodexUpsertParams,
  ValidationSnapshot,
} from './command.js';
import {
  HINT_READ_TREE,
  batchRefusal,
  invalid,
  isRecord,
  limitExceeded,
  need,
  notFound,
  notFoundError,
  defineCommand,
  requireString,
  requireStringArray,
  showValue,
  toPerOpFailure,
} from './params.js';
import { CODEX_POLICIES, CODEX_TYPES } from './codex-enums.js';

export const KEYWORDS_MAX = 32;
export const KEYWORD_CHARS_MAX = 64;
const CODEX_BATCH_MAX = 20;

/**
 * codex.md §2's limits, **exported**.
 *
 * These numbers are quoted from the spec in two packages: here, where §7
 * refuses a batch that would produce an entry breaking them, and in
 * `@caotang/store`'s `validate.ts`, where §2's load-time contracts report the
 * same violations on a manifest that arrived from a hand edit, a sync conflict
 * or a foreign writer. `store` depends on `bus` and never the reverse, so this
 * is the only direction in which one of them can read the other — and one
 * constant is the whole point: two records of a limit is the drift species this
 * repo has paid for repeatedly (the docs/decisions.md harm; the `@likecoin` five-record
 * split; §9's Params column versus the accepted-key lists).
 *
 * `CODEX_TYPES` and `CODEX_POLICIES` are **not** re-exported from here and stay
 * local to each package (`codex-enums.ts` in this one): they are enum *membership*, and §2's answer to an
 * unknown member is a coercion that differs per surface — a refusal at the
 * command boundary, a coerced value on load. Same members, deliberately not the
 * same record, and the enum test in `packages/store/test/commands-codex-import.test.ts`
 * holds the two member lists together.
 */
export const CODEX_NAME_MAX = 120;
export const CODEX_ALIASES_MAX = 10;
export const CODEX_ALIAS_CHARS_MAX = 64;
export const CODEX_DESCRIPTION_MAX = 2000;
export const CODEX_EXCLUDE_MAX = 20;
export const CODEX_EXCLUDE_CHARS_MAX = 64;
export const CODEX_SOURCES_MAX = 5;
/** codex.md §2: a citation's quote is a verbatim slice of at most 300 characters. */
export const CODEX_SOURCE_QUOTE_MAX = 300;
/**
 * video-prompt-pack.md §3 and A5: the visual references one entry carries. A command-side limit only: the loader keeps a
 * longer list, the same rule as `attachments`, so a hand-edited manifest is never refused for its length.
 */
export const CODEX_VISUAL_REFS_MAX = 10;
/**
 * The shape of an asset id (storyboard's `isAssetId`, and `ASSET_ID_PATTERN` in descriptors-project.ts). Repeated here
 * rather than imported: descriptors-project.ts imports this module, so the import would be a cycle.
 */
const VISUAL_REF_PATTERN = /^a_[0-9A-HJKMNP-TV-Z]{10}$/;

/** csl.md §14: a key a `[@key]` can name, which is the character set the bracket syntax reads. */
const CITATION_KEY_PATTERN = /^[A-Za-z0-9_:.#$%&+?<>~/-]+$/;

/**
 * `CodexUpsertOp`'s own fields, and nothing else.
 *
 * `codex.upsert` used to hand back the caller's array unchanged behind an
 * `as CodexUpsertOp[]` cast, so a `validate` that *accepted* an op could return
 * one carrying `origin`, `sources` or `updatedAt` — fields the type forbids and
 * no check reads. Every other descriptor builds its `ok` payload from named
 * fields; this narrows the same way, so the returned value is provably a
 * `CodexUpsertOp` rather than asserted to be one.
 *
 * `origin` is the load-bearing one: codex.md §2 makes provenance
 * harness-owned and ranks hand-authored above agent-inferred, so an agent must
 * not be able to stamp its own provenance by naming the field.
 *
 * **The field is *refused*, not dropped** — and this is the difference
 * the whole slice is about. `narrowCodexOp` was the last silent drop in the
 * package: an agent passing `origin: 'agent'` got back `ok` carrying an entry
 * stamped from `context.issuedBy`, i.e. a command that *reported success on a
 * provenance it did not set*. The refusal below replaces it. `narrowCodexOp`
 * survives as the narrowing it was written for — a defence in depth against a
 * `validateCodexOp` that forgot a field, not the thing enforcing the set.
 */
const CODEX_OP_KEYS = [
  'action',
  'id',
  'name',
  'aliases',
  'type',
  'description',
  'includePolicy',
  'caseSensitive',
  'exclude',
  'attachTo',
  'detachFrom',
  'keywords',
  // Citations, not provenance: the harness supplies the extraction's record of
  // where an entry's content came from (codex.md §2). `origin` stays refused.
  'sources',
  // The asset ids an entry's pack references carry (video-prompt-pack.md §3, A5). An update replaces the list, as `aliases` does.
  'visualRefs',
  // The bibliography line a `source` entry is cited by (halls.md §4.3, csl.md §14): one `[@key]` resolves to it.
  'citation',
  'details',
  'referenceEdits',
  'relationEdits',
] as const;

function narrowCodexOp(op: Record<string, unknown>): CodexUpsertOp {
  const out: Record<string, unknown> = {};
  for (const key of CODEX_OP_KEYS) {
    if (op[key] !== undefined) out[key] = op[key];
  }
  return out as CodexUpsertOp;
}

/** node, doc — anything that must resolve before an op counts as valid. */
function existingNodeIds(snapshot: ValidationSnapshot): Set<string> {
  return new Set(snapshot.manifest.tree.map((n) => n.id));
}

function existingCodexIds(snapshot: ValidationSnapshot): Set<string> {
  return new Set((snapshot.manifest.codex ?? []).map((e) => e.id));
}

/** Resolve a batch's node-id lists (attachTo / detachFrom) against the tree. */
function checkNodeIdList(
  snapshot: ValidationSnapshot,
  ids: string[],
  failures: PerOpFailure[],
  target: string,
): void {
  const known = existingNodeIds(snapshot);
  for (const id of ids) {
    if (!known.has(id)) {
      failures.push(toPerOpFailure(target, notFoundError(`no node with id "${id}"`, HINT_READ_TREE, id)));
    }
  }
}

/** The live ids and the count of an entry's references or relations, as the batch's earlier ops leave them. */
type HeldEdits = { ids: string[]; count: number };

/**
 * What a batch has seen so far, seeded from the project, so each op is checked against the ones before it: "no case-insensitive name
 * collisions within batch **or project**", the type an update gives an entry, and the references and relations it holds.
 */
interface CodexBatch {
  readonly names: Map<string, { name: string; id: string }>;
  readonly entryTypes: Map<string, string | undefined>;
  readonly detailFields: readonly CodexDetailField[];
  readonly references: Map<string, HeldEdits>;
  readonly relations: Map<string, HeldEdits>;
}

type Push = (refusal: Result<unknown, CommandError>) => void;

/**
 * One op's `referenceEdits` or `relationEdits`, checked edit by edit against what the entry holds, and what it holds after them. The cap
 * is the batch's net effect, so a create may precede the remove that makes room for it.
 */
function checkEdits(
  key: 'referenceEdits' | 'relationEdits',
  edits: unknown,
  max: number,
  current: HeldEdits | undefined,
  problemOf: (edit: unknown, held: HeldEdits, remaining: number) => string | undefined,
  push: Push,
): HeldEdits | undefined {
  if (!Array.isArray(edits) || edits.length === 0 || edits.length > max) {
    push(invalid(`${key} must have between 1 and ${max} operations`, undefined, key));
    return undefined;
  }
  const held = { ids: [...(current?.ids ?? [])], count: current?.count ?? 0 };
  // The cap is the batch's net effect, so a create may precede the remove that makes room for it.
  const removes = edits.filter((edit) => isCodexDetailObject(edit) && edit['action'] === 'remove').length;
  let remaining = max - held.count + removes;
  for (const [i, edit] of edits.entries()) {
    const problem = problemOf(edit, held, remaining);
    if (problem !== undefined) {
      push(invalid(`${key}[${i}] ${problem}`, undefined, `${key}[${i}]`));
      continue;
    }
    if (edit.action === 'create') {
      held.count += 1;
      remaining -= 1;
    }
    if (edit.action === 'remove') {
      held.count -= 1;
      held.ids = held.ids.filter((candidate) => candidate !== edit.id);
    }
  }
  return held;
}

/** A refusal for a list entry whose length is outside `min`–`max` characters. */
function charsBetween(min: number, max: number) {
  return (item: string, at: string): Result<never, CommandError> | undefined => {
    const length = [...item].length;
    return length < min || length > max ? invalid(`${at} is ${length} characters, must be ${min}–${max}`, undefined, at) : undefined;
  };
}

/* ------------------------------------------------------------------ *
 * §9 — codex
 * ------------------------------------------------------------------ */

/**
 * One op of a `codex.write` batch. codex.md §7: the batch is "validated as a
 * whole **before** execution (all ids resolve, no case-insensitive name
 * collisions within batch or project, type enum valid)", and §7's error rule
 * is "Errors name the next corrective tool (unknown id → 'use `codex.read` with
 * query'; collision → names the existing entry)".
 *
 * The description limit is codex.md §2's **field contract** ("≤ 2000 chars"),
 * enforced here as a hard refusal. §7 also says an over-long description gets a
 * truncation "proposed in the card" — that rule is about the *card*, and this
 * slice's contract (§2's "a command that passes validation cannot fail
 * mid-apply") is that the value either validates or is refused, never silently
 * trimmed..
 */
function validateCodexOp(snapshot: ValidationSnapshot, op: unknown, target: string, failures: PerOpFailure[], batch: CodexBatch): void {
  const { names: projectNames, entryTypes, detailFields, references, relations } = batch;
  const push: Push = (refusal) => {
    if (!refusal.ok) failures.push(toPerOpFailure(target, refusal.error));
  };

  if (!isRecord(op)) {
    push(invalid(`entry must be an object, got ${op === undefined ? 'nothing' : typeof op}`));
    return;
  }
  // The op's closed key set, refused rather than narrowed away. Checked
  // **first**, before `action`, for the reason `requireDeclaredParams` documents:
  // an op carrying a misspelled key is told the misspelling, not walked through
  // the field errors of an op that was never valid.
  //
  // **It is a per-op failure, not a top-level refusal**, because codex.md §7
  // validates the batch as a whole and lists failures per-op — so a five-entry
  // batch with one bad key reports that key and the four good ops are named in
  // the same round trip, rather than the model discovering them one call at a
  // time.
  const undeclared = Object.keys(op).filter((key) => !(CODEX_OP_KEYS as readonly string[]).includes(key));
  if (undeclared.length > 0) {
    // **Pushed directly, not through `push`.** `push` stamps every failure with
    // the op index alone (`entries[0]`), which is right for a field failure and
    // wrong here: two undeclared keys on the same op are the same op, so the
    // target has to name the key to stay distinguishable — and it is also the
    // only way a caller learns *which* key on that op to delete.
    //
    // Note what this costs: `batchRefusal`'s own `correctiveHint` is generic on
    // purpose ("fix every listed op and resend the whole batch"), so the
    // specific one has to live on the per-op failure or it never reaches the
    // model. That is the shape §2 asks for, not a workaround.
    const r = invalid(
      `${undeclared.map((key) => `"${key}"`).join(', ')} ${undeclared.length === 1 ? 'is' : 'are'} not ${undeclared.length === 1 ? 'a field' : 'fields'} a codex.upsert entry carries`,
      // `origin` is named explicitly rather than lumped in with the rest: an
      // agent reaching for it is trying to stamp provenance, and codex.md §2 makes that
      // harness-owned. Saying so is the difference between a correction and a
      // retry.
      undeclared.includes('origin')
        ? `origin is set by the harness from who issued the command, not by the caller — an entry's fields are: ${CODEX_OP_KEYS.join(', ')}`
        : `an entry carries only: ${CODEX_OP_KEYS.join(', ')}`,
      undeclared[0],
    );
    if (!r.ok) failures.push(toPerOpFailure(`${target}.${undeclared[0]}`, r.error));
    return;
  }
  /** A string list within `maxItems`, each entry checked by `problem` against its own `key[i]` target. */
  const eachListed = (key: string, maxItems: number, problem: (item: string, at: string) => Result<never, CommandError> | undefined): void => {
    if (op[key] === undefined) return;
    const list = requireStringArray(op, key, { maxItems });
    if (!list.ok) return push(list);
    list.value.forEach((item, i) => {
      const refused = problem(item, `${key}[${i}]`);
      if (refused !== undefined) push(refused);
    });
  };
  const action = op['action'];
  if (action !== 'create' && action !== 'update') {
    push(invalid(`action must be "create" or "update", got ${showValue(action)}`, 'pass action: "create" for a new entry, "update" with its id for an existing one', 'action'));
    return;
  }
  const id = op['id'];
  if (action === 'update') {
    if (typeof id !== 'string' || id.length === 0) {
      push(invalid('an update needs the id of the entry it updates', 'use codex.read with a query to find the id', 'id'));
      return;
    }
    if (!existingCodexIds(snapshot).has(id)) {
      push(notFound(`no codex entry with id "${id}"`, 'use codex.read with a query to find the entry', id));
      return;
    }
  } else if (id !== undefined) {
    // A create mints its own id (the store does, from the same generator as
    // every node and codex id). An id the caller sends on a create was accepted
    // and then dropped, which is the silent drop the closed params surface refuses for every other
    // field; so it is refused, and the message says which of the two cases it is.
    const taken = typeof id === 'string' ? snapshot.manifest.codex?.find((entry) => entry.id === id) : undefined;
    push(taken !== undefined
      ? invalid(
        `id "${id}" is already taken by "${taken.name}" — a create cannot reuse an existing entry's id`,
        `to change "${taken.name}", send action "update" with its id; a create takes no id`,
        'id',
      )
      : invalid(
        'a create mints its own id, so an id on a create is refused rather than dropped',
        'drop the id, or send action "update" with it to change an existing entry',
        'id',
      ));
  }

  const name = op['name'];
  if (name === undefined && action === 'create') {
    // codex.md §2, verbatim: "**Required, non-empty after trim.**" Without this branch the
    // op validator checked the length ceiling and the case-insensitive
    // collision map but never this half, so an entry could be created with a
    // blank name and the map would treat it as a name like any other. The
    // per-op failure rather than a throw is §2's "list failures per-op".
    push(invalid(
      'name is required on create — codex.md §2 requires a non-empty name, and an entry without one cannot be found',
      'pass a name for the new entry',
      'name',
    ));
  }
  if (name !== undefined) {
    if (typeof name !== 'string') {
      push(invalid(`name must be a string, got ${typeof name}`));
    } else if (name.trim().length === 0) {
      // codex.md §2: "Required, non-empty after trim."
      push(invalid(
        'name must not be blank',
        'codex.md §2 requires a non-empty name after trim — an entry is looked up by its name, and a blank one names nothing',
        'name',
      ));
    } else if ([...name].length > CODEX_NAME_MAX) {
      push(limitExceeded(`name is ${[...name].length} characters, limit ${CODEX_NAME_MAX}`, `shorten the name to ${CODEX_NAME_MAX} characters`, 'name'));
    } else {
      const key = name.toLowerCase();
      const existing = projectNames.get(key);
      if (existing !== undefined && existing.id !== id) {
        // codex.md §7: "collision → names the existing entry". Both the name and
        // the id: the model has to pick a new name, and the id is what makes the
        // collision unambiguous when two entries differ only in case.
        push(invalid(
          `name "${name}" collides with the existing entry "${existing.name}" (${existing.id}), case-insensitively`,
          'pick a name that is unique across the project — codex entry names are case-insensitively unique',
          'name',
        ));
      } else {
        projectNames.set(key, { name: existing?.name ?? name, id: typeof id === 'string' ? id : `pending:${target}` });
      }
    }
  }

  eachListed('aliases', CODEX_ALIASES_MAX, charsBetween(1, CODEX_ALIAS_CHARS_MAX));

  const type = op['type'];
  if (type !== undefined && !CODEX_TYPES.includes(type as string) && !detailFields.some((field) => field.type === type)) {
    push(invalid(`type must be one of ${CODEX_TYPES.join(', ')}, got ${showValue(type)}`, 'v0.1 codex types are a closed enum — custom types are v0.2', 'type'));
  }
  const selectedType = typeof type === 'string' ? type : typeof id === 'string' ? entryTypes.get(id) : 'other';
  if (action === 'update' && typeof id === 'string' && typeof type === 'string') entryTypes.set(id, type);

  const details = op['details'];
  if (details !== undefined) {
    if (!isCodexDetailObject(details)) {
      push(invalid('details must be an object keyed by field name', undefined, 'details'));
    } else {
      for (const [key, value] of Object.entries(details)) {
        const field = detailFields.find((candidate) => candidate.type === selectedType && candidate.key === key);
        if (field === undefined) {
          push(invalid(`details field "${key}" is not defined for type "${selectedType ?? 'other'}"`, undefined, `details.${key}`));
        } else if (value !== null && !matchesCodexDetail(field.kind, value)) {
          push(invalid(`details field "${key}" must be a valid ${field.kind} or null to clear it`, undefined, `details.${key}`));
        }
      }
    }
  }

  const ownId = typeof id === 'string' ? id : undefined;
  if (op['referenceEdits'] !== undefined) {
    const current = ownId === undefined ? undefined : references.get(ownId);
    const held = checkEdits('referenceEdits', op['referenceEdits'], CODEX_REFERENCE_MAX, current, (edit, refs, remaining) =>
      referenceEditProblem(edit, refs.ids, remaining), push);
    if (held !== undefined && ownId !== undefined) references.set(ownId, held);
  }
  if (op['relationEdits'] !== undefined) {
    const current = ownId === undefined ? undefined : relations.get(ownId);
    const targets = (snapshot.manifest.codex ?? []).map((entry) => entry.id);
    const held = checkEdits('relationEdits', op['relationEdits'], CODEX_RELATION_MAX, current, (edit, live, remaining) =>
      relationEditProblem(edit, { liveIds: live.ids, targets, ownId: ownId ?? '', remaining }), push);
    if (held !== undefined && ownId !== undefined) relations.set(ownId, held);
  }

  const policy = op['includePolicy'];
  if (policy !== undefined && !CODEX_POLICIES.includes(policy as string)) {
    push(invalid(`includePolicy must be one of ${CODEX_POLICIES.join(', ')}, got ${showValue(policy)}`, undefined, 'includePolicy'));
  }

  const description = op['description'];
  if (description !== undefined) {
    if (typeof description !== 'string') {
      push(invalid(`description must be a string, got ${typeof description}`));
    } else if ([...description].length > CODEX_DESCRIPTION_MAX) {
      push(limitExceeded(`description is ${[...description].length} characters, limit ${CODEX_DESCRIPTION_MAX}`, `shorten the description to ${CODEX_DESCRIPTION_MAX} characters`, 'description'));
    }
  }

  eachListed('keywords', KEYWORDS_MAX, (keyword, at) =>
    [...keyword].length > KEYWORD_CHARS_MAX ? invalid(`${at} is ${[...keyword].length} characters, limit ${KEYWORD_CHARS_MAX}`, undefined, at) : undefined);

  // codex.md §2: at most CODEX_SOURCES_MAX citations, each a real document with a
  // verbatim quote of ≤ 300 chars and in-range offsets. An update's citations are
  // appended to the entry's (an agent update appends a source), so the cap is
  // checked against what the entry already holds.
  const sources = op['sources'];
  if (sources !== undefined) {
    const existing = action === 'update' && typeof id === 'string'
      ? (snapshot.manifest.codex ?? []).find((entry) => entry.id === id)
      : undefined;
    const held = existing?.sources?.length ?? 0;
    if (!Array.isArray(sources)) {
      push(invalid(`sources must be an array of citations, got ${showValue(sources)}`, undefined, 'sources'));
    } else if (sources.length > CODEX_SOURCES_MAX || (action === 'update' && held + sources.length > CODEX_SOURCES_MAX)) {
      push(limitExceeded(
        `sources would hold ${action === 'update' ? held + sources.length : sources.length} citations, limit ${CODEX_SOURCES_MAX}`,
        `keep at most ${CODEX_SOURCES_MAX} citations per entry — cite the passages that matter most`,
        'sources',
      ));
    } else {
      for (const [i, citation] of sources.entries()) {
        const bad = citationProblem(snapshot, citation);
        if (bad !== undefined) push(invalid(`sources[${i}] ${bad}`, undefined, `sources[${i}]`));
      }
    }
  }

  // video-prompt-pack.md §3, A5: a visual reference is an asset id, as an import returns one. The bus cannot see the folder, so an
  // id that names no file is kept (the pack names it as missing, as it does for a shot's reference); only the shape and the count
  // are checked here. A repeated id is one reference: the bus checks the list as it was sent, repeats included, and the store keeps
  // each id once when it writes the entry (commands.ts). The harness's preview drops the repeats too, so the card shows what is saved.
  eachListed('visualRefs', CODEX_VISUAL_REFS_MAX, (ref, at) =>
    VISUAL_REF_PATTERN.test(ref)
      ? undefined
      : invalid(
        `${at} "${ref}" is not an asset id`,
        'a visual reference is an image in this project, named by its id (a_ and ten characters); pick the image in the codex panel',
        at,
      ));

  const caseSensitive = op['caseSensitive'];
  if (caseSensitive !== undefined && typeof caseSensitive !== 'boolean') {
    push(invalid(`caseSensitive must be a boolean, got ${typeof caseSensitive}`, undefined, 'caseSensitive'));
  }

  // halls.md §4.3, csl.md §14: a `source` entry's bibliography line, each field checked against the type the entry stores and `null`
  // clearing it, as a details patch does. Only shape and length are checked here; whether a style can render an item type is the
  // compile's business, and it says so rather than refusing the entry.
  const citation = op['citation'];
  if (citation !== undefined && citation !== null) {
    if (!isRecord(citation)) {
      push(invalid('citation must be an object of the fields it sets, or null to clear them', undefined, 'citation'));
    } else {
      const textFields = { bibliographyKey: CITATION_KEY_PATTERN, type: CITATION_ITEM_TYPES, title: null, publisher: null } as const;
      const undeclared = Object.keys(citation).filter((field) => !(CITATION_FIELDS as readonly string[]).includes(field));
      if (undeclared.length > 0) {
        push(invalid(
          `${undeclared.map((field) => `"${field}"`).join(', ')} ${undeclared.length === 1 ? 'is' : 'are'} not a citation field`,
          `a source's citation carries only: ${CITATION_FIELDS.join(', ')}`,
          `citation.${undeclared[0]}`,
        ));
      }
      // The four fields written as a string, each against the marker in `textFields`; `year` and `authors` are below.
      for (const [field, marker] of Object.entries(textFields)) {
        const value = citation[field];
        const at = `citation.${field}`;
        if (typeof value !== 'string') {
          if (value !== undefined && value !== null) push(invalid(`citation.${field} must be a string or null, got ${showValue(value)}`, undefined, at));
        } else if (marker === CITATION_ITEM_TYPES) {
          if (!CITATION_ITEM_TYPES.includes(value)) push(invalid(`citation.type must be one of ${CITATION_ITEM_TYPES.join(', ')}, got ${showValue(value)}`, 'leave it out for book', at));
        } else if (marker === CITATION_KEY_PATTERN) {
          if (value.trim() === '') push(invalid(`citation.bibliographyKey must be a non-empty string or null, got ${showValue(value)}`, undefined, at));
          else if (!CITATION_KEY_PATTERN.test(value.trim())) push(invalid(`citation.bibliographyKey "${value}" holds a character a citation cannot name`, 'a key uses letters, digits and _ : . # $ % & + ? < > ~ / - only', at));
        } else if ([...value].length > CODEX_DETAIL_TEXT_MAX) push(limitExceeded(`citation.${field} is ${[...value].length} characters, limit ${CODEX_DETAIL_TEXT_MAX}`, undefined, at));
      }
      const year = citation['year'];
      if (year !== undefined && year !== null && (!Number.isSafeInteger(year) || (year as number) < CITATION_YEAR_MIN || (year as number) > CITATION_YEAR_MAX)) {
        push(invalid(`citation.year must be a whole year from ${CITATION_YEAR_MIN} to ${CITATION_YEAR_MAX}, got ${showValue(year)}`, undefined, 'citation.year'));
      }
      const authors = citation['authors'];
      if (authors !== undefined && authors !== null) {
        if (!Array.isArray(authors) || authors.some((author) => typeof author !== 'string')) push(invalid('citation.authors must be a list of names, or null to clear it', undefined, 'citation.authors'));
        else if (authors.length > CITATION_AUTHORS_MAX) push(limitExceeded(`citation.authors holds ${authors.length} names, limit ${CITATION_AUTHORS_MAX}`, 'cite only the names that matter', 'citation.authors'));
        else authors.forEach((author, i) => {
          if (author.trim() === '') push(invalid(`citation.authors[${i}] is blank`, 'drop the blank name', `citation.authors[${i}]`));
          else if ([...author].length > CODEX_DETAIL_TEXT_MAX) push(limitExceeded(`citation.authors[${i}] is longer than ${CODEX_DETAIL_TEXT_MAX} characters`, undefined, `citation.authors[${i}]`));
        });
      }
    }
  }

  // codex.md §2: exclude ≤ 20 phrases, each 1–64 chars — the same shape as
  // aliases, and held to it here rather than only on load (see the manifest
  // validator's exclude check, which this is the command-side twin of).
  eachListed('exclude', CODEX_EXCLUDE_MAX, charsBetween(1, CODEX_EXCLUDE_CHARS_MAX));

  for (const key of ['attachTo', 'detachFrom'] as const) {
    const list = op[key];
    if (list === undefined) continue;
    if (!Array.isArray(list)) {
      push(invalid(`${key} must be an array of node ids, got ${typeof list}`, undefined, key));
      continue;
    }
    const strings = requireStringArray(op, key);
    if (!strings.ok) {
      push(strings);
      continue;
    }
    checkNodeIdList(snapshot, strings.value, failures, target);
  }
}

/**
 * The first way a provenance citation breaks codex.md §2's `EntrySource` contract,
 * or `undefined` when it holds. A citation names a real document, quotes it
 * verbatim within the 300-character limit, and carries offsets that run forward
 * and point at that quote in the document's current body.
 */
function citationProblem(snapshot: ValidationSnapshot, citation: unknown): string | undefined {
  if (!isRecord(citation)) return `must be an object, got ${showValue(citation)}`;
  const { docId, quote, from, to, extractedAt } = citation;
  if (typeof docId !== 'string' || docId.length === 0) return 'needs a docId, the id of the manuscript document it quotes';
  if (!snapshot.documents.has(docId)) return `names "${docId}", which is not a document in this project`;
  if (typeof quote !== 'string') return 'needs a quote, a verbatim slice of that document';
  if ([...quote].length > CODEX_SOURCE_QUOTE_MAX) {
    return `quote is ${[...quote].length} characters, limit ${CODEX_SOURCE_QUOTE_MAX}`;
  }
  if (typeof from !== 'number' || !Number.isInteger(from) || from < 0) {
    return `from must be a whole offset ≥ 0, got ${showValue(from)}`;
  }
  if (typeof to !== 'number' || !Number.isInteger(to) || to < from) {
    return `to must be a whole offset ≥ from, got ${showValue(to)}`;
  }
  if (typeof extractedAt !== 'string' || Number.isNaN(Date.parse(extractedAt))) {
    return 'extractedAt must be an ISO-8601 time';
  }
  // codex.md §2 defines `quote` as a verbatim slice of the body projection, and
  // the offsets are in the coordinate system edit-anchors.md §2 names: UTF-16
  // code units into the stored body, the units `String.prototype.slice` uses. A
  // citation that quotes text the document does not hold at its offsets is
  // evidence for nothing, and provenance feeds the canon ranking, so it is refused
  // with the same check an edit anchor gets.
  const body = snapshot.documents.get(docId)?.body ?? '';
  if (body.slice(from, to) !== quote) {
    return (
      `quote is not the text at [${from}, ${to}) of "${docId}" in its current body; ` +
      're-extract the citation from that document (doc.read) and resend it'
    );
  }
  return undefined;
}

export const codexUpsert = defineCommand<CodexUpsertParams>('codex.upsert', {
  mutates: 'project',
  agentRisk: 'write-confirm',
  undo: 'compensable',
  params: ['entries', 'detailField'],
  validate: (p, snapshot) => {
    const detailFields = snapshot.manifest.codexDetailFields ?? [];
    const rawField = p['detailField'];
    const detailField = readCodexDetailField(rawField);
    if (rawField !== undefined && detailField === undefined) {
      return invalid('a detail field needs a valid type, key, label and kind', undefined, 'detailField');
    }
    if (detailField !== undefined) {
      const sameType = detailFields.filter((field) => field.type === detailField.type);
      if (sameType.some((field) => field.key === detailField.key)) {
        return invalid(`"${detailField.key}" already names a field for "${detailField.type}"`, undefined, 'detailField.key');
      }
      if (detailFields.length >= CODEX_DETAIL_FIELDS_MAX || sameType.length >= CODEX_DETAIL_FIELDS_PER_TYPE_MAX) {
        return limitExceeded(`A project can hold ${CODEX_DETAIL_FIELDS_MAX} detail fields and each type can hold ${CODEX_DETAIL_FIELDS_PER_TYPE_MAX}.`, undefined, 'detailField');
      }
    }
    const entries = p['entries'];
    if (!Array.isArray(entries)) {
      return invalid(
        `params.entries must be an array, got ${entries === undefined ? 'nothing' : typeof entries}`,
        'pass entries: [{ action, ...fields }]',
        'entries',
      );
    }
    if (entries.length > CODEX_BATCH_MAX) {
      return limitExceeded(
        `params.entries has ${entries.length} ops, limit ${CODEX_BATCH_MAX} per call`,
        `split the batch into calls of at most ${CODEX_BATCH_MAX} entries`,
        'entries',
      );
    }
    const batch: CodexBatch = {
      names: new Map(),
      entryTypes: new Map(),
      detailFields: detailField === undefined ? detailFields : [...detailFields, detailField],
      references: new Map(),
      relations: new Map(),
    };
    // "no case-insensitive name collisions within batch **or project**" — the
    // project's existing names seed the map, so one map catches both.
    for (const entry of snapshot.manifest.codex ?? []) {
      batch.names.set(entry.name.toLowerCase(), { name: entry.name, id: entry.id });
      batch.entryTypes.set(entry.id, entry.type);
      if (entry.references !== undefined) {
        batch.references.set(entry.id, { ids: entry.references.flatMap((reference) => codexReferenceId(reference) ?? []), count: entry.references.length });
      }
      if (entry.relations !== undefined) {
        batch.relations.set(entry.id, { ids: entry.relations.flatMap((relation) => codexRelationId(relation) ?? []), count: entry.relations.length });
      }
    }
    const failures: PerOpFailure[] = [];
    for (const [i, op] of entries.entries()) validateCodexOp(snapshot, op, `entries[${i}]`, failures, batch);
    if (failures.length > 0) {
      return batchRefusal(failures, 'fix every listed op and resend the whole batch — nothing was written');
    }
    return ok({ entries: entries.filter(isRecord).map(narrowCodexOp), ...(detailField === undefined ? {} : { detailField }) });
  },
});

export const codexAttach = defineCommand<CodexAttachParams>('codex.attach', {
  mutates: 'project',
  agentRisk: 'write-auto',
  undo: 'inverse',
  params: ['entryId', 'attachTo', 'detachFrom'],
  validate: (p, snapshot) => {
    const entryId = need(requireString(p, 'entryId'));
    if (!existingCodexIds(snapshot).has(entryId)) {
      return notFound(
        `no codex entry with id "${entryId}"`,
        'use codex.read with a query to find the entry',
        'entryId',
      );
    }
    const attachTo = need(requireStringArray(p, 'attachTo'));
    const detachFrom = need(requireStringArray(p, 'detachFrom'));
    const known = existingNodeIds(snapshot);
    for (const [i, id] of attachTo.entries()) {
      if (!known.has(id)) {
        return notFound(`attachTo[${i}]: no node with id "${id}"`, HINT_READ_TREE, id);
      }
    }
    for (const [i, id] of detachFrom.entries()) {
      if (!known.has(id)) {
        return notFound(`detachFrom[${i}]: no node with id "${id}"`, HINT_READ_TREE, id);
      }
    }
    // A node named in **both** lists asks for two contradictory outcomes in one
    // command. Refused here rather than resolved by an apply-side order because
    // §5 makes this command's compensation the *exact* inverse, and an
    // unstated "attach first, detach wins" rule would decide the effect by
    // internal sequence instead of by what the caller wrote. The keyword patch
    // above is not in the same position: its precedence is already fixed, by
    // `resultingKeywords`, which computes the post-patch list to check the
    // keyword limit — so the apply has an order to match instead of one to pick.
    for (const id of attachTo) {
      if (detachFrom.includes(id)) {
        return invalid(
          `node "${id}" is in both attachTo and detachFrom, which asks for two opposite results`,
          'name a node in attachTo or in detachFrom, not both — attach the nodes you want attached, then detach the ones you do not',
          'attachTo',
        );
      }
    }
    return ok({ entryId, attachTo, detachFrom });
  },
});

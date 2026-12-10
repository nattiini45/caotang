/** `codex.upsert` and `codex.attach` (codex.md §2, §7) and the codex limits the store's manifest validator quotes. */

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
  CommandDescriptor,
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
  refusing,
  requireDeclaredParams,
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
 * codex.md §2's limits, exported so the store's manifest validator quotes the same constants. `CODEX_TYPES` and `CODEX_POLICIES` stay
 * per package (codex-enums.ts): a refusal here, a coercion on load.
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
/** video-prompt-pack.md §3, A5: a command-side limit only; the loader keeps a longer list. */
export const CODEX_VISUAL_REFS_MAX = 10;
/** An asset id's shape, repeated from descriptors-project.ts, which imports this module. */
const VISUAL_REF_PATTERN = /^a_[0-9A-HJKMNP-TV-Z]{10}$/;

/**
 * `CodexUpsertOp`'s own fields. A key outside them is refused per op (codex.md §2 makes `origin` harness-owned); `narrowCodexOp` still
 * builds the payload from these fields as a defence in depth.
 */
/** csl.md §14: a key a `[@key]` can name, which is the character set the bracket syntax reads. */
const CITATION_KEY_PATTERN = /^[A-Za-z0-9_:.#$%&+?<>~/-]+$/;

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

// §9 — codex

/**
 * One op of a `codex.write` batch, validated before anything runs (codex.md §7): ids resolve, names do not collide case-insensitively,
 * enums hold, and every refusal names the next corrective tool. Over-long values are refused, never trimmed (§2).
 */
function validateCodexOp(
  snapshot: ValidationSnapshot,
  op: unknown,
  target: string,
  failures: PerOpFailure[],
  projectNames: Map<string, { name: string; id: string }>,
  entryTypes: Map<string, string | undefined>,
  detailFields: readonly CodexDetailField[],
  references: Map<string, { ids: string[]; count: number }>,
  relations: Map<string, { ids: string[]; count: number }>,
): void {
  const push = <T>(refusal: Result<T, CommandError>): void => {
    if (!refusal.ok) failures.push(toPerOpFailure(target, refusal.error));
  };

  if (!isRecord(op)) {
    push(invalid(`entry must be an object, got ${op === undefined ? 'nothing' : typeof op}`));
    return;
  }
  // The op's closed key set, checked first and as a per-op failure, so one round trip names every bad key in the batch.
  const undeclared = Object.keys(op).filter((key) => !(CODEX_OP_KEYS as readonly string[]).includes(key));
  if (undeclared.length > 0) {
    // Pushed directly: the target names the key, and the specific hint must live on the per-op failure to reach the model.
    const r = invalid(
      `${undeclared.map((key) => `"${key}"`).join(', ')} ${undeclared.length === 1 ? 'is' : 'are'} not ${undeclared.length === 1 ? 'a field' : 'fields'} a codex.upsert entry carries`,
      // `origin` is named on its own: provenance is harness-owned (codex.md §2).
      undeclared.includes('origin')
        ? `origin is set by the harness from who issued the command, not by the caller — an entry's fields are: ${CODEX_OP_KEYS.join(', ')}`
        : `an entry carries only: ${CODEX_OP_KEYS.join(', ')}`,
      undeclared[0],
    );
    if (!r.ok) failures.push(toPerOpFailure(`${target}.${undeclared[0]}`, r.error));
    return;
  }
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
    // A create mints its own id, so an id sent on one is refused, saying whether it is taken.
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
    // codex.md §2: "Required, non-empty after trim." A nameless create is not
    // given an apply-side default; the rule is the validator's, and it is here.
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
      // codex.md §2: a name is "Required, non-empty after trim."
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
        // codex.md §7: a collision names the existing entry, by name and id.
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

  const aliases = op['aliases'];
  if (aliases !== undefined) {
    const list = requireStringArray(op, 'aliases', { maxItems: CODEX_ALIASES_MAX });
    if (!list.ok) {
      push(list);
    } else {
      for (const [i, alias] of list.value.entries()) {
        const length = [...alias].length;
        if (length < 1 || length > CODEX_ALIAS_CHARS_MAX) {
          push(invalid(`aliases[${i}] is ${length} characters, must be 1–${CODEX_ALIAS_CHARS_MAX}`, undefined, `aliases[${i}]`));
        }
      }
    }
  }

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

  const edits = op['referenceEdits'];
  if (edits !== undefined) {
    if (!Array.isArray(edits) || edits.length === 0 || edits.length > CODEX_REFERENCE_MAX) {
      push(invalid(`referenceEdits must have between 1 and ${CODEX_REFERENCE_MAX} operations`, undefined, 'referenceEdits'));
    } else {
      const current = typeof id === 'string' ? references.get(id) : undefined;
      const refs = { ids: [...(current?.ids ?? [])], count: current?.count ?? 0 };
      // The cap is the batch's net effect, so a create may precede the remove that makes room for it.
      const removes = edits.filter((edit) => isCodexDetailObject(edit) && edit['action'] === 'remove').length;
      let remaining = CODEX_REFERENCE_MAX - refs.count + removes;
      for (const [i, edit] of edits.entries()) {
        const problem = referenceEditProblem(edit, refs.ids, remaining);
        if (problem !== undefined) {
          push(invalid(`referenceEdits[${i}] ${problem}`, undefined, `referenceEdits[${i}]`));
          continue;
        }
        if (edit.action === 'create') {
          refs.count += 1;
          remaining -= 1;
        }
        if (edit.action === 'remove') {
          refs.count -= 1;
          refs.ids = refs.ids.filter((candidate) => candidate !== edit.id);
        }
      }
      if (typeof id === 'string') references.set(id, refs);
    }
  }

  const relationEdits = op['relationEdits'];
  if (relationEdits !== undefined) {
    if (!Array.isArray(relationEdits) || relationEdits.length === 0 || relationEdits.length > CODEX_RELATION_MAX) {
      push(invalid(`relationEdits must have between 1 and ${CODEX_RELATION_MAX} operations`, undefined, 'relationEdits'));
    } else {
      const current = typeof id === 'string' ? relations.get(id) : undefined;
      const held = { ids: [...(current?.ids ?? [])], count: current?.count ?? 0 };
      const targets = (snapshot.manifest.codex ?? []).map((entry) => entry.id);
      // The cap is the batch's net effect, so a create may precede the remove that makes room for it.
      const removes = relationEdits.filter((edit) => isCodexDetailObject(edit) && edit['action'] === 'remove').length;
      let remaining = CODEX_RELATION_MAX - held.count + removes;
      for (const [i, edit] of relationEdits.entries()) {
        const problem = relationEditProblem(edit, {
          liveIds: held.ids,
          targets,
          ownId: typeof id === 'string' ? id : '',
          remaining,
        });
        if (problem !== undefined) {
          push(invalid(`relationEdits[${i}] ${problem}`, undefined, `relationEdits[${i}]`));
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
      if (typeof id === 'string') relations.set(id, held);
    }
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

  const keywords = op['keywords'];
  if (keywords !== undefined) {
    const list = requireStringArray(op, 'keywords', { maxItems: KEYWORDS_MAX });
    if (!list.ok) {
      push(list);
    } else {
      for (const [i, keyword] of list.value.entries()) {
        if ([...keyword].length > KEYWORD_CHARS_MAX) {
          push(invalid(`keywords[${i}] is ${[...keyword].length} characters, limit ${KEYWORD_CHARS_MAX}`, undefined, `keywords[${i}]`));
        }
      }
    }
  }

  // codex.md §2: at most CODEX_SOURCES_MAX citations, counted with the entry's own, since an update appends.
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

  // video-prompt-pack.md §3, A5: only the shape and count are checked; a missing file is the pack's to name, and the store dedupes.
  const visualRefs = op['visualRefs'];
  if (visualRefs !== undefined) {
    const list = requireStringArray(op, 'visualRefs', { maxItems: CODEX_VISUAL_REFS_MAX });
    if (!list.ok) {
      push(list);
    } else {
      for (const [i, ref] of list.value.entries()) {
        if (!VISUAL_REF_PATTERN.test(ref)) {
          push(invalid(
            `visualRefs[${i}] "${ref}" is not an asset id`,
            'a visual reference is an image in this project, named by its id (a_ and ten characters); pick the image in the codex panel',
            `visualRefs[${i}]`,
          ));
        }
      }
    }
  }

  const caseSensitive = op['caseSensitive'];
  if (caseSensitive !== undefined && typeof caseSensitive !== 'boolean') {
    push(invalid(`caseSensitive must be a boolean, got ${typeof caseSensitive}`, undefined, 'caseSensitive'));
  }

  // halls.md §4.3, csl.md §14: a `source` entry's bibliography fields, shape and length only; `null` clears one.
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

  // codex.md §2: exclude ≤ 20 phrases of 1–64 chars, the manifest validator's command-side twin.
  const exclude = op['exclude'];
  if (exclude !== undefined) {
    const list = requireStringArray(op, 'exclude', { maxItems: CODEX_EXCLUDE_MAX });
    if (!list.ok) {
      push(list);
    } else {
      for (const [i, phrase] of list.value.entries()) {
        const length = [...phrase].length;
        if (length < 1 || length > CODEX_EXCLUDE_CHARS_MAX) {
          push(invalid(`exclude[${i}] is ${length} characters, must be 1–${CODEX_EXCLUDE_CHARS_MAX}`, undefined, `exclude[${i}]`));
        }
      }
    }
  }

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

/** The first way a citation breaks codex.md §2's `EntrySource` contract, or `undefined` when it holds. */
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
  // `quote` must be the body's text at its UTF-16 offsets (codex.md §2, edit-anchors.md §2): provenance feeds the canon ranking.
  const body = snapshot.documents.get(docId)?.body ?? '';
  if (body.slice(from, to) !== quote) {
    return (
      `quote is not the text at [${from}, ${to}) of "${docId}" in its current body; ` +
      're-extract the citation from that document (doc.read) and resend it'
    );
  }
  return undefined;
}

export const codexUpsert: CommandDescriptor<CodexUpsertParams> = {
  mutates: 'project',
  agentRisk: 'write-confirm',
  undo: 'compensable',
  validate: refusing((params, snapshot) => {
    const p = need(requireDeclaredParams('codex.upsert', params));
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
    // "no case-insensitive name collisions within batch **or project**" — the
    // project's existing names seed the map, so one map catches both.
    const projectNames = new Map<string, { name: string; id: string }>();
    const entryTypes = new Map<string, string | undefined>();
    const references = new Map<string, { ids: string[]; count: number }>();
    const relations = new Map<string, { ids: string[]; count: number }>();
    for (const entry of snapshot.manifest.codex ?? []) {
      projectNames.set(entry.name.toLowerCase(), { name: entry.name, id: entry.id });
      entryTypes.set(entry.id, entry.type);
      if (entry.references !== undefined) {
        references.set(entry.id, { ids: entry.references.flatMap((reference) => codexReferenceId(reference) ?? []), count: entry.references.length });
      }
      if (entry.relations !== undefined) {
        relations.set(entry.id, { ids: entry.relations.flatMap((relation) => codexRelationId(relation) ?? []), count: entry.relations.length });
      }
    }
    const failures: PerOpFailure[] = [];
    const fields = detailField === undefined ? detailFields : [...detailFields, detailField];
    for (const [i, op] of entries.entries()) {
      validateCodexOp(snapshot, op, `entries[${i}]`, failures, projectNames, entryTypes, fields, references, relations);
    }
    if (failures.length > 0) {
      return batchRefusal(failures, 'fix every listed op and resend the whole batch — nothing was written');
    }
    return ok({ entries: entries.filter(isRecord).map(narrowCodexOp), ...(detailField === undefined ? {} : { detailField }) });
  }),
};

export const codexAttach: CommandDescriptor<CodexAttachParams> = {
  mutates: 'project',
  agentRisk: 'write-auto',
  undo: 'inverse',
  validate: refusing((params, snapshot) => {
    const p = need(requireDeclaredParams('codex.attach', params));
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
    // A node in both lists is refused: §5's exact inverse cannot rest on an apply-side order the caller never wrote.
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
  }),
};

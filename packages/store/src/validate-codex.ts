/**
 * Step 3's `codexDetailFields[]` and `codex[]` — [codex.md §2's field contracts](docs/architecture/codex.md), on the manifest.
 *
 * `codex` absent is an empty codex (additive, codex.md §10 K4); present and not an array is fatal, as `tree` is. Each entry then
 * gets the failure behaviour §2's table states and no stricter one: some violations refuse the load, two coerce, and several are
 * kept as written and reported (a duplicate name, an over-long description), because a stricter rule would refuse projects §2
 * says load.
 *
 * The two referential contracts (`attachments`, `sources[].docId`) are not judged here: step 4 imports orphan documents after this
 * returns, so an id that dangles here may resolve two steps later. `read.ts` drops what still dangles once the imports are done.
 */

import {
  CITATION_FIELDS,
  CITATION_FIELD_SHAPES,
  CODEX_ALIAS_CHARS_MAX,
  CODEX_ALIASES_MAX,
  CODEX_DESCRIPTION_MAX,
  CODEX_DETAIL_FIELDS_MAX,
  CODEX_DETAIL_FIELDS_PER_TYPE_MAX,
  CODEX_EXCLUDE_CHARS_MAX,
  CODEX_EXCLUDE_MAX,
  CODEX_NAME_MAX,
  CODEX_SOURCES_MAX,
  KEYWORDS_MAX,
  KEYWORD_CHARS_MAX,
  isCodexDetailObject,
  readCodexDetailField,
  type CodexDetailField,
} from '@caotang/bus';
import { isIdWithPrefix, isRecord } from '@caotang/ids';
import {
  CODEX_INCLUDE_POLICIES,
  CODEX_ORIGINS,
  CODEX_TYPES,
  citationOffsetProblem,
  coerceIncludePolicy,
  coerceOrigin,
  coerceType,
} from './codex-fields.js';
import { jsonValueProblem } from './json-value.js';
import { dropInvalid, isIsoDate, type Report, type Sink } from './validate-shared.js';

/** Where an entry's name sits, so "another entry's name" is asked by position, not by spelling. */
interface NameOwner {
  readonly name: string;
  readonly at: string;
}

/** The fields held as JSON a newer build reads, each dropped with its warning when it is not the JSON it should be. */
const JSON_FIELDS: ReadonlyArray<readonly [string, (value: unknown) => boolean, string]> = [
  ['details', isCodexDetailObject, 'expected a JSON object; details were ignored'],
  ['references', Array.isArray, 'expected a JSON list; external references were ignored'],
  ['relations', Array.isArray, 'expected a JSON list; entry relations were ignored'],
];

/** The limits a string list is kept over and reported, with the words its warnings use. */
interface ListLimits {
  readonly max: number;
  readonly plural: string;
  readonly itemMax: number;
  readonly singular: string;
}

/** The detail definitions the entries may name, deduplicated and capped; an unreadable list is ignored. */
/**
 * Step 3's `codex[]` subsection — [codex.md §2's eight field contracts](docs/architecture/codex.md),
 * on the manifest.
 *
 * ## Why this is not latent
 *
 * `codex.upsert` pushes into `state.manifest.codex` and the shipped pipeline
 * dispatches it. Without this check a create op carrying `aliases:
 * ['Elena','elena']` and 21 `exclude` phrases — both §2 violations — lands in
 * the manifest, and every one of 24 probed violations validated **silently**.
 * The harness's `codex.write` is not the first writer; §9's `codex.upsert` is.
 *
 * ## The shape check comes first, and it is not optional bookkeeping
 *
 * `codex` absent is fine (additive, codex.md §10 K4); `codex` present and not an array is
 * **fatal**, mirroring the `tree` branch. Every contract below reads
 * `entry.field`, so without this a `codex: "not-an-array"` manifest skips all
 * eight and arrives at the loader as a string where an array of entries is
 * expected — which is not a degradation, it is a crash further in.
 *
 * ## The failure behaviour is the one §2 states, not a stricter one
 *
 * Each of the eight rows in §2's contract table names what happens on
 * violation, and four of them are *not* refusals: two coerce, two drop. A
 * validation step that invented a stricter rule would refuse projects §2 says
 * load — so this mirrors the table, and the tests assert the *lenient* half
 * (a duplicate name is kept, an over-long description is kept) as loudly as the
 * strict half. Two limits (2000 description, 32 × 64 keywords) are shared with
 * the bus rather than retyped; see the module header.
 */
export function validateCodexDetailFields(source: Record<string, unknown>, warn: Report): CodexDetailField[] {
  const raw = source['codexDetailFields'];
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    warn('codexDetailFields', 'expected a list of detail definitions; ignored');
    delete source['codexDetailFields'];
    return [];
  }
  const fields: CodexDetailField[] = [];
  for (const [i, value] of raw.entries()) {
    const field = readCodexDetailField(value);
    const peers = field === undefined ? [] : fields.filter((candidate) => candidate.type === field.type);
    if (field === undefined || peers.some((candidate) => candidate.key === field.key) ||
        fields.length >= CODEX_DETAIL_FIELDS_MAX || peers.length >= CODEX_DETAIL_FIELDS_PER_TYPE_MAX) {
      warn(`codexDetailFields[${i}]`, 'invalid, duplicate or over-limit detail definition; ignored');
    } else {
      fields.push(field);
    }
  }
  if (fields.length === 0) delete source['codexDetailFields'];
  else source['codexDetailFields'] = fields;
  return fields;
}

export function validateCodex(raw: unknown, sink: Sink, declaredTypes: ReadonlySet<string>): void {
  if (raw === undefined) return;
  if (!Array.isArray(raw)) {
    sink.fatal('codex', 'expected array');
    return;
  }
  // Names first: two contracts are about the set of names, so a single forward pass cannot judge either. Each entry keeps its array
  // position, so a path still points at the right entry when a non-object precedes it.
  // Names first, then per-entry: two contracts are about the *set* of names
  // (a duplicate name, an alias colliding with another entry's name), so a
  // **The owner travels with the name.** "An alias equal to another entry's name"
  // is not a spelling comparison — an alias `"Sten"` next to an entry named
  // `Sten` is the case §2 names, and a map holding bare names answers it wrong,
  // because the string it returns is equal to the alias and so compares as "not
  // another one". The index is what makes the question askable.
  // The **array position** travels with each entry rather than being recovered
  // from the array later: §2.3's contract is that a violation is reported "with
  // node id and field path", and a path built from a filtered list would point
  // at the wrong entry as soon as one non-object preceded it.
  const entries: Array<{ at: string; entry: Record<string, unknown> }> = [];
  raw.forEach((candidate, i) => {
    if (!isRecord(candidate)) sink.fatal(`codex[${i}]`, 'expected object');
    else entries.push({ at: `codex[${i}]`, entry: candidate });
  });
  const nameOwners = new Map<string, NameOwner>();
  for (const { at, entry } of entries) {
    const name = entry['name'];
    if (typeof name !== 'string' || name.trim() === '') continue;
    const key = name.toLowerCase();
    if (!nameOwners.has(key)) nameOwners.set(key, { name, at });
  }
  const seenIds = new Set<string>();
  for (const { at, entry } of entries) validateEntry(entry, at, { sink, nameOwners, seenIds, declaredTypes });
}

interface EntryContext {
  readonly sink: Sink;
  readonly nameOwners: ReadonlyMap<string, NameOwner>;
  readonly seenIds: Set<string>;
  readonly declaredTypes: ReadonlySet<string>;
}

function validateEntry(entry: Record<string, unknown>, at: string, { sink, nameOwners, seenIds, declaredTypes }: EntryContext): void {
  const { fatal, warn } = sink;
  // The writer writes the entry's lists, its description and its case flag
  // unconditionally (manifest-json.ts `codexEntry`), and refuses a value it
  // cannot encode. The spec gives each an absent meaning — no aliases, no
  // exclusions, no attachments, no keywords, no citations, an empty
  // description (which is dropped from assembly), detection case-insensitive —
  // so the load gives an absent field that meaning rather than keeping a
  // value every save would die on.
  for (const key of ['aliases', 'exclude', 'attachments', 'keywords', 'sources'] as const) {
    if (entry[key] === undefined) entry[key] = [];
  }
  if (entry['description'] === undefined) entry['description'] = '';
  if (entry['caseSensitive'] === undefined) entry['caseSensitive'] = false;

  // The id is also a filename (`codex/<id>.md`, §3), so its format is a load-time contract.
  // --- id ---------------------------------------------------------------
  const id = entry['id'];
  if (typeof id !== 'string' || id.length === 0) {
    fatal(`${at}.id`, 'expected non-empty string');
  } else {
    // The id is also a filename (`codex/<id>.md`, §3), exactly as `tree[].id`
    // is (`docs/<id>.md`) — so the format of the opaque handle is a load-time
    // contract, and a `c_x` id names a file the writer can never produce and
    // the §5.4 rebuild can never scan.
    if (!isIdWithPrefix('c', id)) fatal(`${at}.id`, 'expected "c_" + 10 Crockford base32 chars');
    if (seenIds.has(id)) fatal(`${at}.id`, `duplicate id "${id}"`);
    seenIds.add(id);
  }

  // --- name -------------------------------------------------------------
  const name = entry['name'];
  if (typeof name !== 'string') {
    fatal(`${at}.name`, 'expected string');
  } else if (name.trim().length === 0) {
    // §2: "Required, non-empty after trim." The bus already refuses this
    // so a blank name can only arrive from a hand edit, a sync
    // conflict or a foreign writer — which is precisely the surface this step
    fatal(`${at}.name`, 'expected non-empty string after trim');
  } else if ([...name].length > CODEX_NAME_MAX) {
    warn(`${at}.name`, `name is ${[...name].length} characters, over the ${CODEX_NAME_MAX} limit; kept as written`);
  } else {
    // §2: a load-time duplicate keeps both and never renames; the second spelling may be the right one.
    const owner = nameOwners.get(name.toLowerCase());
    if (owner !== undefined && owner.at !== at) {
      // §2: "Load-time duplicate (case-insensitive) → keep both, surface
      // 'duplicate codex name' warning chip; writer never silently renames."
      // Kept, not renamed — the second spelling may be the correct one and the
      // user has to choose. Compared by **position**, not by string, so an
      // entry repeated verbatim still reports itself as the duplicate.
      warn(`${at}.name`, `duplicate codex name "${name}" (also ${owner.at}.name "${owner.name}"); both entries are kept and nothing is renamed`);
    }
  }

  validateAliases(entry, at, typeof name === 'string' ? name.toLowerCase() : undefined, nameOwners, sink);

  // An unknown type is a later type and is kept, and named so the writer can fix it; only a missing or empty one becomes 'other'.
  // --- type -------------------------------------------------------------
  // An unknown type is a v0.2 type and is **kept**, not coerced; only a
  // missing/empty one becomes 'other'. See `coerceType`.
  //
  // A kept unknown still says something, because that is what this file
  // already does for every other kept unknown (`tree[].status` → "unknown
  // vocabulary id … kept as-is"): a value the UI cannot render is a chip the
  // user sees, and a value nobody is told about is a value nobody can fix.
  const type = entry['type'];
  if (typeof type === 'string' && type !== '') {
    if (!(CODEX_TYPES as readonly string[]).includes(type) && !declaredTypes.has(type)) {
      warn(`${at}.type`, `"${type}" is not a v0.1 codex type; kept as-is and shown as an unknown-type chip (v0.1: ${CODEX_TYPES.join(', ')})`);
    }
  } else {
    const coerced = coerceType(type).value;
    entry['type'] = coerced;
    warn(`${at}.type`, `expected one of ${CODEX_TYPES.join(', ')}; wrote "${coerced}"`);
  }

  // Kept whole and reported: truncating would silently edit the AI-facing payload.
  // --- description ------------------------------------------------------
  const description = entry['description'];
  if (typeof description !== 'string') {
    fatal(`${at}.description`, 'expected string');
  } else if ([...description].length > CODEX_DESCRIPTION_MAX) {
    // table whose loss is not recoverable from the redundancy file's body.
    // §2's contract for description is about *assembly* ("empty description =
    // dropped from assembly"), and the bus refuses an over-long one as a hard
    // limit. Here the value is kept whole and reported: truncation would
    // silently edit the AI-facing payload, which is the one field in this
    // table whose loss is not recoverable from the redundancy file's body.
    warn(`${at}.description`, `description is ${[...description].length} characters, over the ${CODEX_DESCRIPTION_MAX} limit; kept whole, not truncated`);
  }

  // The message names the incoming value, read before the coercion overwrites it.
  // --- includePolicy ----------------------------------------------------
  const rawPolicy = entry['includePolicy'];
  const policy = coerceIncludePolicy(rawPolicy);
  if (policy.coerced) {
    entry['includePolicy'] = policy.value;
    warn(`${at}.includePolicy`, `unknown policy ${JSON.stringify(rawPolicy)}; coerced to "${policy.value}" (valid: ${CODEX_INCLUDE_POLICIES.join(', ')})`);
  }

  if (typeof entry['caseSensitive'] !== 'boolean') fatal(`${at}.caseSensitive`, 'expected boolean');

  checkStringList(entry['exclude'], `${at}.exclude`, sink, { max: CODEX_EXCLUDE_MAX, plural: 'phrases', itemMax: CODEX_EXCLUDE_CHARS_MAX, singular: 'phrase' });
  checkStringList(entry['attachments'], `${at}.attachments`, sink);

  for (const [key, isShape, message] of JSON_FIELDS) {
    dropInvalid(entry, key, (v) => isShape(v) && jsonValueProblem(v) === undefined, `${at}.${key}`, message, warn);
  }
  validateCitation(entry, at, warn);
  // video-prompt-pack.md §3: shape only. A reference to a missing file is kept; the pack and the codex panel report it.
  checkStringList(entry['visualRefs'], `${at}.visualRefs`, sink);
  // §2: "same limits as node keywords".
  checkStringList(entry['keywords'], `${at}.keywords`, sink, { max: KEYWORDS_MAX, plural: 'keywords', itemMax: KEYWORD_CHARS_MAX, singular: 'keyword' });

  // Absence is 'manual' (project-format §2), a stated default; only an unrecognised value coerces, to 'agent'.
  const rawOrigin = entry['origin'];
  if (rawOrigin === undefined || rawOrigin === null) {
    entry['origin'] = 'manual';
  } else {
    const origin = coerceOrigin(rawOrigin);
    if (origin.coerced) {
      entry['origin'] = origin.value;
      warn(`${at}.origin`, `unknown origin ${JSON.stringify(rawOrigin)}; coerced to "${origin.value}" (valid: ${CODEX_ORIGINS.join(', ')})`);
    }
  }

  validateSources(entry, at, sink);

  // A §5.4-rebuilt entry has no known creation time, so a malformed stamp is a foreign writer: dropped, not fatal.
  for (const key of ['createdAt', 'updatedAt'] as const) {
    dropInvalid(entry, key, isIsoDate, `${at}.${key}`, 'expected ISO-8601 date string; ignoring field', warn);
  }
}

/** A list of strings: anything else is fatal; over a limit is reported and kept as written. */
function checkStringList(list: unknown, at: string, { fatal, warn }: Sink, limits?: ListLimits): void {
  if (list === undefined) return;
  if (!Array.isArray(list)) {
    fatal(at, 'expected string[]');
    return;
  }
  if (limits !== undefined && list.length > limits.max) {
    warn(at, `${list.length} ${limits.plural}, over the ${limits.max} limit; kept as written`);
  }
  list.forEach((item, j) => {
    if (typeof item !== 'string') {
      fatal(`${at}[${j}]`, 'expected string');
    } else if (limits !== undefined && [...item].length > limits.itemMax) {
      warn(`${at}[${j}]`, `${limits.singular} is ${[...item].length} characters, over the ${limits.itemMax} limit; kept as written`);
    }
  });
}

/**
 * §2: "Deduped, case-insensitive vs `name` and each other; alias equal to another entry's name → load warning, detection resolves to
 * the entry owning it as `name`." Only the dedupe removes an alias: one outside the length limit is a name the author typed and is
 * kept, and one that is another entry's name stays so detection can resolve it.
 */
function validateAliases(entry: Record<string, unknown>, at: string, nameKey: string | undefined, nameOwners: ReadonlyMap<string, NameOwner>, { fatal, warn }: Sink): void {
  // --- aliases ----------------------------------------------------------
  // another entry's name → load warning, detection resolves to the entry
  const aliases = entry['aliases'];
  if (!Array.isArray(aliases)) {
    fatal(`${at}.aliases`, 'expected string[]');
    return;
  }
  const kept: string[] = [];
  const seenHere = new Set<string>();
  aliases.forEach((alias, j) => {
    const where = `${at}.aliases[${j}]`;
    if (typeof alias !== 'string') {
      fatal(where, 'expected string');
      return;
    }
    const length = [...alias].length;
    if (length < 1 || length > CODEX_ALIAS_CHARS_MAX) {
      // Reported and **kept**. The dedupe is the only thing §2's row tells
      // the loader to remove, and an alias is a name the author typed:
      // dropping it on load would silently un-mention a character, and the
      // limit is stated on the *writer* that produces aliases, not as a
      // reason to forget one.
      warn(where, `alias is ${length} characters, must be 1–${CODEX_ALIAS_CHARS_MAX}; kept as written`);
      kept.push(alias);
      return;
    }
    const key = alias.toLowerCase();
    if (key === nameKey) {
      // An alias equal to its own name adds nothing to detection and is
      // dropped — §2 says "deduped … vs `name`", and the detection engine
      // would resolve it to this entry through the name path anyway.
      warn(where, `alias "${alias}" duplicates this entry's own name; dropped`);
      return;
    }
    if (seenHere.has(key)) {
      warn(where, `duplicate alias "${alias}"; dropped`);
      return;
    }
    const owner = nameOwners.get(key);
    if (owner !== undefined && owner.at !== at) {
      // Kept: §2 says detection resolves it to the entry owning the
      // *name*, which requires the alias to still be there to resolve.
      warn(where, `alias "${alias}" is the name of ${owner.at} ("${owner.name}"); detection resolves it to that entry`);
    }
    seenHere.add(key);
    kept.push(alias);
  });
  entry['aliases'] = kept;
  if (aliases.length > CODEX_ALIASES_MAX) {
    warn(`${at}.aliases`, `${aliases.length} aliases, over the ${CODEX_ALIASES_MAX} limit; kept as written`);
  }
}

/**
 * halls.md §4.3, csl.md §14: a `source` entry's bibliography line. A field of the wrong shape is dropped with a warning, judged by the
 * shape the bus writes it in. `null`, and a line every field of which was dropped, is no line, so the key goes.
 */
function validateCitation(entry: Record<string, unknown>, at: string, warn: Report): void {
  // halls.md §4.3, csl.md §14: a `source` entry's bibliography line. Shape only: a field of the wrong type is dropped with a
  // warning rather than failing the load, because an entry is a writer's record and a line the reader cannot read is not a
  // reason to refuse the project. The key still names nothing, so the compile reports it as a citation key it cannot find.
  // A hand-edited `"citation": null` is no line at all: left in place it is a value the serializer cannot read, and every save
  // would fail on the entry rather than on the writer's mistake.
  const citation = entry['citation'];
  if (citation === null) {
    delete entry['citation'];
    return;
  }
  const isJsonObject = (v: unknown): boolean => isRecord(v) && jsonValueProblem(v) === undefined;
  if (dropInvalid(entry, 'citation', isJsonObject, `${at}.citation`, 'expected a JSON object; the citation line was ignored', warn)) return;
  if (!isRecord(citation)) return;
  // Each field against the shape the bus writes it in, so the command and the load cannot disagree about what a field is.
  for (const field of CITATION_FIELDS) {
    const [fits, expected] = CITATION_FIELD_SHAPES[field];
    dropInvalid(citation, field, (v) => v === null || fits(v), `${at}.citation.${field}`, `expected ${expected}; the field was ignored`, warn);
  }
  // A line every field of which was dropped is no line: omitted, so an entry is byte-identical to one that never had one.
  if (Object.keys(citation).length === 0) delete entry['citation'];
}

/**
 * codex.md §2's `sources[]`: over the limit is kept (a silently dropped citation is the one loss a reader cannot detect). A citation
 * whose offset or stamp the writer could not write back is dropped with a warning.
 */
function validateSources(entry: Record<string, unknown>, at: string, { fatal, warn }: Sink): void {
  // --- sources ----------------------------------------------------------
  const sources = entry['sources'];
  if (!Array.isArray(sources)) {
    fatal(`${at}.sources`, 'expected array');
    return;
  }
  if (sources.length > CODEX_SOURCES_MAX) {
    // Kept, not truncated: §2's provenance semantics make `sources[]`
    // display data in v0.1 (codex.md §2's closing paragraph), and a
    // silently dropped citation is the one loss a reader cannot detect.
    warn(`${at}.sources`, `${sources.length} sources, over the ${CODEX_SOURCES_MAX} limit; kept as written`);
  }
  const kept = sources.filter((source, j) => {
    const where = `${at}.sources[${j}]`;
    if (!isRecord(source)) {
      fatal(where, 'expected object');
      return true;
    }
    if (typeof source['docId'] !== 'string') fatal(`${where}.docId`, 'expected string');
    if (typeof source['quote'] !== 'string') fatal(`${where}.quote`, 'expected string');
    // A present offset or timestamp of the wrong type cannot be written back as
    // the spec's value (manifest-json.ts), so the citation is dropped here with
    // a warning, the same way an unknown coercible value is. Kept, it would load
    // silently and break the next save.
    const offsetProblem = citationOffsetProblem(source);
    if (offsetProblem !== undefined) {
      warn(where, `${offsetProblem}; citation dropped`);
      return false;
    }
    return true;
  });
  if (kept.length !== sources.length) entry['sources'] = kept;
}

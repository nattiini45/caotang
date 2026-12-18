/**
 * Step 3's `vocabulary`, `tree[]` and `derived` — [project-format.md §2](docs/architecture/project-format.md)'s field table.
 *
 * A node field that breaks §2's table is fatal. The additive fields (the stamps, the media-track fields, the scene style) are
 * dropped with a warning when the writer could not write them back, and a value this build does not know but can write (an
 * unknown kind, style or vocabulary id) is kept and named.
 */

import {
  KEYWORDS_MAX,
  KEYWORD_CHARS_MAX,
  NOTES_MAX,
  PUBLISH_FIELD_NAMES,
  SCENE_STYLES,
  SYNOPSIS_MAX,
  publishFieldValueOk,
} from '@caotang/bus';
import { isIdWithPrefix, isRecord } from '@caotang/ids';
import { FIXED_ROOT_IDS, type TreeNode } from './manifest.js';
import { isJsonNumber, jsonValueProblem } from './json-value.js';
import { dropInvalid, isIsoDate, isString, type Report, type Sink } from './validate-shared.js';

const ORDER_RENORMALIZE_THRESHOLD = 1_000_000;

/** The node fields that hold an object the engines read tolerantly (project-format.md §2's media note). */
const OBJECT_FIELDS = ['shot', 'dialogue', 'comic', 'comicPage', 'showMeta', 'episodeMeta', 'publish'] as const;

/** What §2 expects a stored publish field to hold — the message half of `publishFieldValueOk`; any other field holds a string. */
const PUBLISH_EXPECTATIONS: Partial<Record<(typeof PUBLISH_FIELD_NAMES)[number], string>> = {
  slug: 'a non-empty slug of one address segment a file can be named for',
  publishedAt: 'an RFC 3339 instant',
  canonical: 'an absolute https address',
  tags: 'a list of tags',
};

function isFixedRootId(id: unknown): boolean {
  return typeof id === 'string' && (FIXED_ROOT_IDS as readonly string[]).includes(id);
}

/** The status and label ids the vocabulary defines. */
export interface VocabularyIds {
  readonly status: ReadonlySet<string>;
  readonly label: ReadonlySet<string>;
}

/**
 * Normalizes `source.vocabulary` and returns its ids. A term the writer cannot write (manifest-json.ts `term` writes `id`, `name`
 * and `color` unconditionally), an empty id, or a repeated id (`vocabulary.upsert` edits only the first match) is dropped with a
 * warning, and the nodes that named it keep their value as an unknown chip.
 */
export function validateVocabulary(source: Record<string, unknown>, warn: Report): VocabularyIds {
  // Step 3's vocabulary, off `source` like every other step-3 field. Reading
  // `input.vocabulary` instead would, after a migration, compare the *pre*-migration
  // ids while every node validated came from the post-migration tree. The
  // counterfactual is in `test/migration-path.test.ts`: a step that renames a
  // status term leaves the nodes pointing at an id the vocabulary no longer
  // defines, and reading `input` would silence the "unknown vocabulary id"
  // warning that manifest must raise.
  // The terms are normalized here as well, because the writer writes each one's
  // `id`, `name` and `color` unconditionally (manifest-json.ts `term`): a term
  // whose name or color is not a string used to load silently and then make
  // every save throw. A term the writer cannot write is dropped with a warning,
  // and the nodes that named it keep their value as an unknown chip — the same
  // posture §2 gives an unknown vocabulary id on a node.
  let vocabulary = source['vocabulary'];
  if (!isRecord(vocabulary)) {
    if (vocabulary !== undefined) {
      warn('vocabulary', 'expected an object of statuses and labels; replaced with an empty one, and the project opens with no terms');
    }
    vocabulary = { statuses: [], labels: [] };
    source['vocabulary'] = vocabulary;
  }
  const record = vocabulary as Record<string, unknown>;
  const idsOf = (kind: 'statuses' | 'labels'): Set<string> => {
    const ids = new Set<string>();
    const terms = record[kind];
    if (terms !== undefined && !Array.isArray(terms)) warn(`vocabulary.${kind}`, 'expected an array of terms; replaced with an empty one');
    if (!Array.isArray(terms)) {
      record[kind] = [];
      return ids;
    }
    record[kind] = terms.filter((term, i) => {
      if (!isRecord(term) || !isString(term['id']) || !isString(term['name']) || !isString(term['color'])) {
        warn(`vocabulary.${kind}[${i}]`, 'expected { id, name, color } of strings; dropped, and the nodes that named it show an unknown chip');
        return false;
      }
      const id = term['id'];
      if (id === '') {
        warn(`vocabulary.${kind}[${i}].id`, 'expected a non-empty id; dropped, and the nodes that named it show an unknown chip');
        return false;
      }
      if (ids.has(id)) {
        warn(`vocabulary.${kind}[${i}].id`, `duplicate id "${id}"; dropped, and the first term keeps it`);
        return false;
      }
      ids.add(id);
      return true;
    });
    return ids;
  };
  return { status: idsOf('statuses'), label: idsOf('labels') };
}

/** Every node of `tree[]`, judged against §2's field table and the vocabulary's ids. */
export function validateTree(tree: readonly unknown[], vocabulary: VocabularyIds, sink: Sink): void {
  tree.forEach((raw, i) => {
    const at = `tree[${i}]`;
    if (!isRecord(raw)) {
      sink.fatal(at, 'expected object');
      return;
    }
    validateNode(raw as Partial<TreeNode> & Record<string, unknown>, at, vocabulary, sink);
  });
}

function validateNode(node: Partial<TreeNode> & Record<string, unknown>, at: string, vocabulary: VocabularyIds, { fatal, warn }: Sink): void {
  if (typeof node.id !== 'string' || node.id.length === 0) {
    fatal(`${at}.id`, 'expected non-empty string');
  } else if (!isFixedRootId(node.id) && !isIdWithPrefix('n', node.id)) {
    // §2's field table: `"n_" + 10 base32`, unique, with `root`/`manuscript`/
    // `research` as the reserved exception. Step 3 is "schema validation of
    // every field per the table above", so the *format* of the opaque handle
    // is a load-time contract and not a generation-time convention: a node
    // id is also a filename, and a manifest that carries `id: "chapter-1"`
    // would resolve to a file that the writer can never name.
    fatal(`${at}.id`, 'expected "n_" + 10 Crockford base32 chars, or a reserved root id');
  }
  if (!(node.parentId === null || typeof node.parentId === 'string')) {
    fatal(`${at}.parentId`, 'expected existing node id or null');
  }
  if (typeof node.type !== 'string' || node.type.length === 0) {
    fatal(`${at}.type`, 'expected non-empty string');
  } else if (node.type === 'root' && !isFixedRootId(node.id)) {
    // A `root` type outside the fixed roots is a schema violation, not a
    // media-track unknown type.
    fatal(`${at}.type`, 'only the fixed root may have type "root"');
  }
  if (typeof node.title !== 'string') {
    fatal(`${at}.title`, 'expected string');
  }
  if (typeof node.order !== 'number' || !Number.isInteger(node.order) || node.order < 0) {
    fatal(`${at}.order`, `expected integer ≥ 0, got ${JSON.stringify(node.order)}`);
  } else if (node.order > ORDER_RENORMALIZE_THRESHOLD) {
    warn(`${at}.order`, `order ${node.order} exceeds the renormalize threshold`);
  }

  for (const key of ['status', 'label'] as const) {
    const v = node[key];
    // An absent one gets the null the field table gives it: the writer writes both unconditionally.
    // both unconditionally, and `null` is the documented "no status/label".
    if (v === undefined) {
      node[key] = null;
      continue;
    }
    if (v === null) continue;
    if (typeof v !== 'string') {
      fatal(`${at}.${key}`, 'expected vocabulary id or null');
      continue;
    }
    const known = vocabulary[key];
    // Unknown value on load → keep string, surface as chip, never drop data.
    if (known.size > 0 && !known.has(v)) {
      warn(`${at}.${key}`, `unknown vocabulary id "${v}"; kept as-is and shown as an unknown chip`);
    }
  }

  if (!Array.isArray(node.keywords)) {
    fatal(`${at}.keywords`, 'expected string[]');
  } else {
    if (node.keywords.length > KEYWORDS_MAX) {
      fatal(`${at}.keywords`, `max ${KEYWORDS_MAX} per node, got ${node.keywords.length}`);
    }
    node.keywords.forEach((k, j) => {
      if (typeof k !== 'string') fatal(`${at}.keywords[${j}]`, 'expected string');
      else if (k.length > KEYWORD_CHARS_MAX) {
        fatal(`${at}.keywords[${j}]`, `max ${KEYWORD_CHARS_MAX} chars, got ${k.length}`);
      }
    });
  }

  if (typeof node.synopsis !== 'string' || node.synopsis.length > SYNOPSIS_MAX) {
    fatal(`${at}.synopsis`, `expected string ≤ ${SYNOPSIS_MAX} chars`);
  }
  if (typeof node.notes !== 'string' || node.notes.length > NOTES_MAX) {
    fatal(`${at}.notes`, `expected string ≤ ${NOTES_MAX} chars`);
  }
  // Deleted rather than only reported: the writer refuses a present stamp that is not a string, so a kept one would fail every save.
  for (const key of ['createdAt', 'updatedAt'] as const) {
    dropInvalid(node, key, isIsoDate, `${at}.${key}`, 'expected ISO-8601 date string; ignoring field', warn);
  }
  // A kind or a scene style is kept as the string it is, even an unknown one, because a later version may add it.
  dropInvalid(node, 'kind', isString, `${at}.kind`, 'expected a string; ignoring field', warn);
  if (!dropInvalid(node, 'style', isString, `${at}.style`, 'expected a string; ignoring field', warn)) {
    if (typeof node.style === 'string' && !(SCENE_STYLES as readonly string[]).includes(node.style)) {
      warn(`${at}.style`, `unknown scene style "${node.style}"; kept as-is, and exports render the scene as normal`);
    }
  }
  for (const key of OBJECT_FIELDS) {
    if (dropInvalid(node, key, isRecord, `${at}.${key}`, 'expected an object; ignoring field', warn)) continue;
    const value = node[key];
    if (value === undefined) continue;
    // The writer writes this value as the JSON it is, so a value JSON cannot
    // hold — a number that is not finite, a BigInt, a value that is not there
    // — would make every save of this project refuse. The field goes instead,
    // the same way a malformed timestamp goes.
    const problem = jsonValueProblem(value);
    if (problem !== undefined) {
      warn(`${at}.${key}${problem.path}`, `expected a value JSON can hold (${problem.reason}); ignoring field`);
      delete node[key];
      continue;
    }
    if (key === 'publish') validatePublish(value, at, warn);
  }
}

/**
 * A named publish field holding a value `binder.setPublish` could never write would land in an undo inverse the command then refuses
 * to re-apply, so it goes. Unknown keys stay: §2's tolerance is for names it does not know, not for values no patch could produce.
 */
function validatePublish(publish: Record<string, unknown>, at: string, warn: Report): void {
  // A *named* field holding a value the command could never write — `publish.slug: 17`, or the
  // right type with a bad reading, `publish.publishedAt: 'soon'` — would land in a
  // `binder.setPublish` undo inverse the command then refuses to re-apply, leaving an edit undo
  // cannot restore. The load drops it the way a malformed scene style goes; unknown keys stay —
  for (const field of PUBLISH_FIELD_NAMES) {
    const expected = PUBLISH_EXPECTATIONS[field] ?? 'a string';
    dropInvalid(publish, field, (v) => v === null || publishFieldValueOk(field, v), `${at}.publish.${field}`, `expected ${expected}; ignoring field`, warn);
  }
}

/**
 * Step 3's `derived`: a rebuildable cache, so absence is not an error. A count that is not a JSON number is dropped (the writer would
 * write it as a quoted string the next load drops again), and an empty map is recomputed on open.
 */
export function validateDerived(source: Record<string, unknown>, warn: Report): void {
  const derived = source['derived'];
  if (derived !== undefined && !isRecord(derived)) {
    warn('derived', 'expected object; will be recomputed on open');
    return;
  }
  if (!isRecord(derived)) return;
  // The counts are a cache, and a cache holds JSON numbers: a count that is
  // not one is dropped here. The writer would write it as a quoted string
  // (`n_x: "abc"`, through `scalar`), which is valid JSON and a count the
  // next load drops again — so the load drops it now, and says so. An empty
  const counts = derived['wordCounts'];
  if (counts !== undefined && !isRecord(counts)) {
    warn('derived.wordCounts', 'expected an object of counts; replaced with an empty one, and the counts are recomputed on open');
    derived['wordCounts'] = {};
  } else if (isRecord(counts)) {
    for (const id of Object.keys(counts)) {
      // A map with a count left in it is left as it is (§2's "allowed stale"), so this id's count stays missing until the document is written again.
      dropInvalid(counts, id, isJsonNumber, `derived.wordCounts.${id}`, 'expected a number; dropped, and the counts are recomputed on open only when the map ends up empty', warn);
    }
  }
  dropInvalid(
    derived,
    'ruleVersion',
    (v) => isJsonNumber(v) && Number.isInteger(v) && v >= 1,
    'derived.ruleVersion',
    'expected a whole number from 1; treated as absent, and the counts are recomputed on open when the engine counts with a newer rule',
    warn,
  );
}

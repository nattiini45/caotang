/**
 * The writing furniture's model shapes: the filter the bar holds, the criteria it becomes, the goal input a save takes, the
 * snapshot the components read, the ids and app-database key, and the vocabulary words a saved filter names that the project no
 * longer holds (binder-filters §2, §5, goals-progress §2.2, §4, §9.2). Part of the furniture store (furniture-store.ts); the
 * store class lives in store.ts and the per-session helpers in session.ts.
 */
import { t } from '@lingui/core/macro';
import { danglingVocabulary, type FilterCriteria, type ProjectGoal, type SavedFilter, type SprintState, type VocabularyIds } from '@caotang/furniture';
import { CROCKFORD_ALPHABET } from '@caotang/ids';
import type { SessionRecord } from '@caotang/store';

/* lingui-set comment="Interpolated values: error, name, reason, refused" */

/** The app-database key for one project's stored furniture, read only by the one-time move into the manifest. */
export function furnitureKey(projectId: string): string {
  return `furniture:${projectId}`;
}

/** The filter the bar holds while the writer types. Empty fields are absent criteria. */
export interface FilterDraft {
  readonly text: string;
  readonly statusId: string;
  readonly labelId: string;
  /** Tags, comma-separated as typed: the node must carry every one (binder-filters §2). */
  readonly keywordsAll: string;
  /** Tags, comma-separated as typed: the node must carry at least one. */
  readonly keywordsAny: string;
  readonly minWords: string;
  readonly maxWords: string;
  /** binder-filters §2.1: `node.createdAt` within the last N days. */
  readonly createdWithinDays: string;
  /** binder-filters §2.1: `node.updatedAt` within the last N days. */
  readonly modifiedWithinDays: string;
}

export const EMPTY_DRAFT: FilterDraft = {
  text: '',
  statusId: '',
  labelId: '',
  keywordsAll: '',
  keywordsAny: '',
  minWords: '',
  maxWords: '',
  createdWithinDays: '',
  modifiedWithinDays: '',
};

/** The filter the binder shows: its criteria, and the name it was saved under when it came from a saved filter. */
export interface AppliedFilter {
  readonly criteria: FilterCriteria;
  readonly savedId: string | null;
  readonly name: string;
}

/** What the furniture components read. A new object on every change, so React sees each change. */
export interface FurnitureSnapshot {
  /** False until the one-time move from the app database has been attempted. */
  readonly ready: boolean;
  readonly filters: readonly SavedFilter[];
  readonly goals: readonly ProjectGoal[];
  /**
   * Every session line in this browser, which the weekly and monthly goals count their windows over (goals-progress §9.3). The binder
   * footer loads them and keeps them here, so the footer and the inspector read the same figures. Empty until the first load.
   */
  readonly sessions: readonly SessionRecord[];
  /** What the load dropped or could not read, one line each. */
  readonly notices: readonly string[];
  /** A save the store refused or could not make, in words. Cleared by the next successful change. */
  readonly failure: string | null;
  readonly draft: FilterDraft;
  readonly applied: AppliedFilter | null;
  readonly sprint: SprintState;
}

/** The app database's record for a project's furniture, in the shape the move reads. */
export interface StoredFurniture {
  readonly filters?: readonly unknown[];
  readonly goals?: readonly unknown[];
  /** Set once every stored entry is in the manifest and the project has saved it. The lists stay in the record, so nothing is lost. */
  readonly moved?: boolean;
}

/** An id in the furniture families: a prefix, an underscore, and ten Crockford characters (binder-filters §2, goals-progress §2.2). */
export function furnitureId(prefix: 'q' | 'g', randomBytes: (n: number) => Uint8Array = defaultRandomBytes): string {
  let body = '';
  for (const byte of randomBytes(10)) body += CROCKFORD_ALPHABET[byte & 31] ?? '0';
  return `${prefix}_${body}`;
}

function defaultRandomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  globalThis.crypto.getRandomValues(out);
  return out;
}

/** The tags a comma-separated field names: trimmed, non-empty, de-duplicated without case, at most 32 (binder-filters §2). */
export function tagsOf(field: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const raw of field.split(',')) {
    const tag = raw.trim();
    if (tag === '' || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    tags.push(tag);
  }
  return tags.slice(0, 32);
}

/** The fields of a draft as criteria: each present field is a criterion, each empty one is absent (binder-filters §2). */
export function criteriaOf(draft: FilterDraft): FilterCriteria {
  const criteria: FilterCriteria = {};
  const text = draft.text.trim();
  if (text !== '') criteria.text = text;
  if (draft.statusId !== '') criteria.statusId = draft.statusId;
  if (draft.labelId !== '') criteria.labelId = draft.labelId;
  const all = tagsOf(draft.keywordsAll);
  if (all.length > 0) criteria.keywordsAll = all;
  const any = tagsOf(draft.keywordsAny);
  if (any.length > 0) criteria.keywordsAny = any;
  const min = wholeOf(draft.minWords, 0);
  const max = wholeOf(draft.maxWords, 0);
  if (min !== undefined) criteria.minWords = min;
  if (max !== undefined) criteria.maxWords = max;
  const created = wholeOf(draft.createdWithinDays, 1);
  if (created !== undefined) criteria.createdWithinDays = created;
  const modified = wholeOf(draft.modifiedWithinDays, 1);
  if (modified !== undefined) criteria.modifiedWithinDays = modified;
  return criteria;
}

/** A draft as the bar shows it, from criteria a saved filter holds. */
export function draftOf(criteria: FilterCriteria): FilterDraft {
  return {
    text: criteria.text ?? '',
    statusId: criteria.statusId ?? '',
    labelId: criteria.labelId ?? '',
    keywordsAll: (criteria.keywordsAll ?? []).join(', '),
    keywordsAny: (criteria.keywordsAny ?? []).join(', '),
    minWords: numberText(criteria.minWords),
    maxWords: numberText(criteria.maxWords),
    createdWithinDays: numberText(criteria.createdWithinDays),
    modifiedWithinDays: numberText(criteria.modifiedWithinDays),
  };
}

const numberText = (value: number | undefined): string => (value === undefined ? '' : String(value));

/**
 * The words a saved filter's vocabulary criteria read as when the project no longer holds the term: "Unknown status" and "Unknown
 * label" (binder-filters §2). Empty when every term the filter names still exists.
 */
export function unknownTermsOf(criteria: FilterCriteria, vocabulary: VocabularyIds): string[] {
  const dangling = danglingVocabulary(criteria, vocabulary);
  const words: string[] = [];
  if (criteria.statusId !== undefined && dangling.includes(criteria.statusId)) words.push(t`Unknown status`);
  if (criteria.labelId !== undefined && dangling.includes(criteria.labelId)) words.push(t`Unknown label`);
  return words;
}

/** A whole number at or above `min` as typed, or `undefined` when the field is empty or not such a number. */
function wholeOf(value: string, min: number): number | undefined {
  const trimmed = value.trim();
  if (trimmed === '') return undefined;
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) && parsed >= min ? parsed : undefined;
}

/** Whether a draft names any criterion at all. An empty draft is the reset state, which matches everything. */
export function isEmptyDraft(draft: FilterDraft): boolean {
  return Object.keys(criteriaOf(draft)).length === 0;
}

/**
 * The input a goal save takes from the footer or the inspector: the fields the writer set, before the furniture rules check them.
 * `metric` is `words` (the default), `chars` or `pages`; `kind` is `project` (the default), `weekly` or `monthly`; `exclude` lists
 * what a section limit leaves out of its count (goals-progress §9.2, §9.3, §11).
 */
export interface GoalInput {
  readonly id?: string;
  readonly nodeId: string;
  readonly metric?: string;
  readonly kind?: string | null;
  /** A weekly goal's reset weekday (0 to 6) or a monthly goal's reset day (1 to 28, or `last`); null for the default (§9.3). */
  readonly resetDay?: number | string | null;
  /** What a section limit leaves out of its count (§11); null or absent for none. */
  readonly exclude?: readonly string[] | null;
  readonly comparator: string;
  readonly target: number;
  readonly deadline?: string | null;
  readonly archived?: boolean | null;
}

/**
 * The writer's words for a preview's values (codex.md §2, §7, agent-harness §3): the label tables for codex fields, include
 * policies, restructure changes and a missing node or picture, and the readers that turn a preview's raw value into what the
 * card shows. Part of the plan-preview model (plan-preview.ts); the view shapes live in views.ts.
 */
import { i18n, type MessageDescriptor } from '@lingui/core';
import { msg, t } from '@lingui/core/macro';
import { CODEX_DETAIL_DIFF_PREFIX, CODEX_REFERENCE_FIELDS } from '@caotang/bus';
import { isolate } from '@caotang/i18n';
import type { StepCost } from '@caotang/harness';
import { isRecord } from '@caotang/ids';
import { nodeById, type ProjectState } from '@caotang/store';
import { NEW_ENTRY_FROM, type CodexPreviewChange, type TranscriptionRouteView } from './views.js';

/* lingui-set comment="Interpolated values: parent, title, amount" */

/** The name a node takes when the project no longer holds it, so a preview never shows an id. */
const MISSING_NODE: MessageDescriptor = msg`a document that is no longer in the project`;

/** The writer's word for each codex field a write can name (codex.md §2). The preview's field names are internal, so they are mapped here. */
const FIELD_LABELS: Readonly<Record<string, MessageDescriptor>> = {
  name: msg`Name`,
  type: msg`Type`,
  description: msg`Description`,
  aliases: msg`Also known as`,
  includePolicy: msg`Included in drafting`,
  caseSensitive: msg`Match case`,
  exclude: msg`Ignore matches in`,
  visualRefs: msg`Visual references`,
  references: msg`External references`,
};

/** A field's writer-facing label, or the internal name for one with no label. */
function fieldLabel(field: string): string {
  if (field.startsWith(CODEX_DETAIL_DIFF_PREFIX)) {
    const fieldKey = field.slice(CODEX_DETAIL_DIFF_PREFIX.length);
    return t({ message: `Details: ${{ fieldKey }}`, comment: 'Interpolated values: fieldKey is a key the writer chose for a codex detail.' });
  }
  const label = FIELD_LABELS[field];
  return label === undefined ? field : i18n._(label);
}

/** The fields a create carries whole, in the order the card lists them. */
const CREATE_FIELDS = ['type', 'description', 'aliases', 'includePolicy', 'caseSensitive', 'exclude', 'visualRefs'] as const;

/** The name a picture takes when the project no longer holds its file, so the card names it rather than showing its id. */
const MISSING_PICTURE: MessageDescriptor = msg`a picture that is no longer in the project`;

/** The writer's words for each include policy (codex.md §2): when the entry is put into a drafting call. */
const POLICY_WORDS: Readonly<Record<string, MessageDescriptor>> = {
  always: msg`Always, in every drafting call`,
  detected: msg`When its name or an alias appears in the text`,
  manual: msg`Only when attached to the scene`,
  never: msg`Never`,
};

/**
 * The flag the codex diff carries for an always-include entry (`ALWAYS_INCLUDE_FLAG` in the harness) — its data token, never
 * translated; the harness is free to extend the sentence after `always-include`.
 */
function isAlwaysFlag(flag: string): boolean {
  return flag.startsWith('always-include');
}

const CHANGE_WORDS: Readonly<Record<string, MessageDescriptor>> = {
  created: msg`Created`,
  moved: msg`Moved`,
  renamed: msg`Renamed`,
  both: msg`Moved and renamed`,
};

/** A restructure change in the writer's words: a move and a rename together are one change of their own. */
export function changeWordsOf(change: string): string {
  const key = change.startsWith('moved') && change.includes('renamed') ? 'both' : change;
  const word = CHANGE_WORDS[key];
  return word === undefined ? change : i18n._(word);
}

export function transcriptionRouteOf(value: unknown): TranscriptionRouteView | undefined {
  if (!isRecord(value) || typeof value['label'] !== 'string' || typeof value['model'] !== 'string') return undefined;
  return { label: value['label'], model: value['model'] };
}

export function transcriptionCostOf(value: unknown): StepCost | undefined {
  if (!isRecord(value)) return undefined;
  const promptUsd = value['promptUsd'];
  const completionUsd = value['completionUsd'];
  const totalUsd = value['totalUsd'];
  if (typeof promptUsd !== 'number' || typeof completionUsd !== 'number' || typeof totalUsd !== 'number') return undefined;
  return { promptUsd, completionUsd, totalUsd, ...(value['includesThinking'] === true ? { includesThinking: true as const } : {}) };
}

export function textsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

/** A preview's text field, or `fallback` when it holds no text. */
export const textOf = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value : fallback);

/** A preview's number field, or 0 when it holds no number. */
export const numberOf = (value: unknown): number => (typeof value === 'number' ? value : 0);

export function titleOf(state: ProjectState, id: string): string {
  return nodeById(state, id)?.title ?? i18n._(MISSING_NODE);
}

/** A place in the tree as the restructure preview names it: the node's title, and the title of the node it sits in. */
export function placeOf(slot: Record<string, unknown>): string {
  const title = textOf(slot['title']);
  const parent = typeof slot['parentTitle'] === 'string' ? slot['parentTitle'] : null;
  return parent === null ? title : t`${{ title: isolate(title) }}, in ${{ parent: isolate(parent) }}`;
}

export function flagWords(flag: string): string {
  return isAlwaysFlag(flag) ? t`Always included: this entry goes into every drafting call` : flag;
}

/** A codex value in the words the card shows: yes or no, the list joined, the policy named in words, and "(none)" for nothing. */
function plainOf(field: string, value: unknown): string {
  if (field === 'includePolicy' && typeof value === 'string') {
    const policy = POLICY_WORDS[value];
    return policy === undefined ? value : i18n._(policy);
  }
  if (typeof value === 'boolean') return value ? t`Yes` : t`No`;
  if (Array.isArray(value)) return value.length === 0 ? t`(none)` : value.map((item) => String(item)).join(', ');
  if (value === null || value === undefined || value === '') return '(none)';
  return String(value);
}

/** The value a preview carries as JSON text (an update's `from` and `to`), read back to the value it stands for. */
function valueOfJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/**
 * A codex value for one field, in the writer's words. A picture list names its pictures by file name, from the project's own
 * pictures (`names`, by asset id), and says "(none)" for an empty list; every other field reads as `plainOf` reads it.
 */
function wordsOf(field: string, value: unknown, names: ReadonlyMap<string, string>): string {
  if (value === '' && field.startsWith(CODEX_DETAIL_DIFF_PREFIX)) return t`Empty text`;
  if (field === 'references' && Array.isArray(value)) {
    return value.filter(isRecord).map((edit) => {
      // An edit carries an action; a stored reference, which is what an update started from, does not.
      const action = edit['action'] === 'create' ? t`Add` : edit['action'] === 'remove' ? t`Remove`
        : edit['action'] === 'update' ? t`Edit` : undefined;
      const previous = typeof edit['previousTitle'] === 'string' ? [edit['previousTitle']] : [];
      const values = CODEX_REFERENCE_FIELDS.flatMap((key) =>
        Object.hasOwn(edit, key) ? [plainOf(key, edit[key])] : []);
      return [action, ...previous, ...values].filter((part) => part !== undefined).map(isolate).join(' · ');
    }).join('; ');
  }
  if (field !== 'visualRefs') return plainOf(field, value);
  const ids = textsOf(value);
  return ids.length === 0 ? '(none)' : ids.map((id) => names.get(id) ?? i18n._(MISSING_PICTURE)).join(', ');
}

/**
 * The changes of a create: every field the new entry holds, from "(new entry)" to its value, under the writer's label. The picture
 * references are always listed on a create, so a create with none says "(none)" rather than leaving the writer to wonder.
 */
export function createChangesOf(entry: Record<string, unknown>, names: ReadonlyMap<string, string>): CodexPreviewChange[] {
  const changes = CREATE_FIELDS.filter((field) => entry[field] !== undefined || field === 'visualRefs').map((field) => ({
    field: fieldLabel(field),
    from: NEW_ENTRY_FROM,
    to: wordsOf(field, entry[field], names),
  }));
  const details = entry['details'];
  if (isRecord(details)) {
    for (const [key, value] of Object.entries(details)) {
      const field = `${CODEX_DETAIL_DIFF_PREFIX}${key}`;
      if (value !== null) changes.push({ field: fieldLabel(field), from: NEW_ENTRY_FROM, to: wordsOf(field, value, names) });
    }
  }
  if (Array.isArray(entry['referenceEdits'])) {
    changes.push({ field: fieldLabel('references'), from: NEW_ENTRY_FROM, to: wordsOf('references', entry['referenceEdits'], names) });
  }
  return changes;
}

/** The changes of an update: each field that moves, from its old value to its new one, under the writer's label. */
export function updateChangesOf(changes: unknown, names: ReadonlyMap<string, string>): CodexPreviewChange[] {
  if (!Array.isArray(changes)) return [];
  return changes.filter(isRecord).map((change) => {
    const field = String(change['field'] ?? '');
    return {
      field: fieldLabel(field),
      from: wordsOf(field, valueOfJson(String(change['from'] ?? 'null')), names),
      to: wordsOf(field, valueOfJson(String(change['to'] ?? 'null')), names),
    };
  });
}

export function wordCount(text: string): number {
  return text.trim() === '' ? 0 : text.trim().split(/\s+/u).length;
}

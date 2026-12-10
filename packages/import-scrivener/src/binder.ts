/**
 * The `.scrivx` file's project-wide settings and the per-item metadata read from them: labels and statuses, keywords, custom
 * metadata fields, references, collections, project targets and template sheet kinds.
 */

import { childElements, firstChild, textOf, type XmlElement } from '@caotang/import-read/xml';
import type { ScrivenerCollection, ScrivenerCustomValue, ScrivenerReference, ScrivenerTargets, ScrivenerVocabularyEntry } from './types.js';

/** An attribute by local name, whatever its prefix. */
export const attrOf = (element: XmlElement | undefined, local: string): string | undefined => element?.attributes.find((attribute) => attribute.local === local)?.value;

export const child = (parent: XmlElement | undefined, local: string): XmlElement | undefined => (parent === undefined ? undefined : firstChild(parent, local));

export const children = (parent: XmlElement | undefined, local: string): XmlElement[] => (parent === undefined ? [] : childElements(parent, local));

/** An element's trimmed text; '' when there is no element. */
export const textIn = (element: XmlElement | undefined): string => (element === undefined ? '' : textOf(element).trim());

/** The trimmed text of the first child named `local`. */
export const childText = (parent: XmlElement | undefined, local: string): string => textIn(child(parent, local));

export function vocabulary(root: XmlElement, container: 'LabelSettings' | 'StatusSettings', item: string): ScrivenerVocabularyEntry[] {
  const list = child(child(root, container), container === 'LabelSettings' ? 'Labels' : 'StatusItems');
  return children(list, item).flatMap((entry) => {
    const id = attrOf(entry, 'ID') ?? '';
    const name = textIn(entry);
    if (id === '' || id === '-1' || name === '') return [];
    const color = attrOf(entry, 'Color');
    return [{ id, name, ...(color === undefined ? {} : { color }) }];
  });
}

/** Keyword id → its name, nested keywords as `parent/child`. */
export function keywordNames(root: XmlElement): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (element: XmlElement, prefix: string): void => {
    for (const keyword of childElements(element, 'Keyword')) {
      const id = attrOf(keyword, 'ID');
      const title = childText(keyword, 'Title');
      if (id !== undefined && title !== '') {
        const name = prefix === '' ? title : `${prefix}/${title}`;
        out.set(id, name);
        walk(keyword, name);
      } else walk(keyword, prefix);
    }
  };
  const top = child(root, 'Keywords');
  if (top !== undefined) walk(top, '');
  return out;
}

export type CustomFields = ReadonlyMap<string, { title: string; type: string; options: ReadonlyMap<string, string> }>;

export function customFields(root: XmlElement): CustomFields {
  const out = new Map<string, { title: string; type: string; options: Map<string, string> }>();
  for (const field of children(child(root, 'CustomMetaDataSettings'), 'MetaDataField')) {
    const id = attrOf(field, 'ID') ?? '';
    const title = childText(field, 'Title');
    if (id === '' || title === '') continue;
    const options = new Map<string, string>();
    for (const option of children(child(field, 'ListOptions'), 'Option')) {
      const optionId = attrOf(option, 'ID') ?? '';
      const label = textIn(option);
      if (optionId !== '' && label !== '') options.set(optionId, label);
    }
    out.set(id, { title, type: attrOf(field, 'Type') ?? 'Text', options });
  }
  return out;
}

export function customValues(meta: XmlElement | undefined, fields: CustomFields): ScrivenerCustomValue[] {
  const out: ScrivenerCustomValue[] = [];
  for (const item of children(child(meta, 'CustomMetaData'), 'MetaDataItem')) {
    const id = childText(item, 'FieldID');
    const field = fields.get(id);
    if (id === '' || field === undefined) continue;
    const raw = childText(item, 'Value');
    if (raw === '') continue;
    out.push({ id, title: field.title, type: field.type, value: field.type === 'List' ? (field.options.get(raw) ?? raw) : raw });
  }
  return out;
}

export function referencesOf(element: XmlElement): ScrivenerReference[] {
  return children(child(element, 'References'), 'Reference').flatMap((reference) => {
    const title = textIn(reference);
    const binderId = attrOf(reference, 'BinderID');
    const rawDestination = attrOf(reference, 'Destination');
    const destination = rawDestination === '[Internal Link]' ? undefined : rawDestination;
    return title === '' && binderId === undefined && destination === undefined
      ? []
      : [{ title, ...(binderId === undefined ? {} : { binderId }), ...(destination === undefined ? {} : { destination }) }];
  });
}

export function collectionsOf(root: XmlElement): { collections: ScrivenerCollection[]; savedSearches: number } {
  const collections: ScrivenerCollection[] = [];
  let savedSearches = 0;
  for (const collection of children(child(root, 'Collections'), 'Collection')) {
    const type = attrOf(collection, 'Type') ?? '';
    if (type === 'Binder') continue;
    if (type === 'RecentSearch' || child(collection, 'SearchSettings') !== undefined) {
      savedSearches += 1;
      continue;
    }
    const title = childText(collection, 'Title');
    if (title === '') continue;
    collections.push({
      id: attrOf(collection, 'ID') ?? title,
      title,
      type: type === '' ? 'Arbitrary' : type,
      members: [
        ...children(child(collection, 'BinderIDs'), 'BinderID').map(textIn),
        ...childText(collection, 'BinderUUIDs')
          .split(',')
          .map((member) => member.trim()),
      ].filter((member) => member !== ''),
    });
  }
  return { collections, savedSearches };
}

/** A word count target: its text when the target counts words and is positive. */
export function wordTarget(element: XmlElement | undefined): number | undefined {
  const type = attrOf(element, 'Type');
  if (type !== undefined && type !== 'Words') return undefined;
  const value = Number.parseInt(textIn(element), 10);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

export function targetsOf(root: XmlElement): ScrivenerTargets | undefined {
  const targets = child(root, 'ProjectTargets');
  const draft = child(targets, 'DraftTarget');
  const deadlineRaw = attrOf(draft, 'Deadline');
  const deadlineText = deadlineRaw === undefined ? undefined : /^(\d{4}-\d{2}-\d{2})/.exec(deadlineRaw)?.[1];
  const deadlineAt = deadlineText === undefined ? Number.NaN : Date.parse(`${deadlineText}T00:00:00Z`);
  const deadline =
    attrOf(draft, 'IgnoreDeadline') !== 'Yes' && deadlineText !== undefined && Number.isFinite(deadlineAt) && new Date(deadlineAt).toISOString().slice(0, 10) === deadlineText
      ? deadlineText
      : undefined;
  const draftWords = wordTarget(draft);
  const sessionWords = wordTarget(child(targets, 'SessionTarget'));
  return draftWords === undefined && sessionWords === undefined && deadline === undefined
    ? undefined
    : { ...(draftWords === undefined ? {} : { draftWords }), ...(deadline === undefined ? {} : { deadline }), ...(sessionWords === undefined ? {} : { sessionWords }) };
}

export function templateKindOf(text: string): 'character' | 'place' | 'item' | undefined {
  const clean = text.toLowerCase();
  if (clean.includes('character')) return 'character';
  if (clean.includes('location') || clean.includes('setting') || clean.includes('place')) return 'place';
  if (clean.includes('item') || clean.includes('object')) return 'item';
  return undefined;
}

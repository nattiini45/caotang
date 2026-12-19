/**
 * The novelWriter project tree (#294): the `nwProject.nwx` XML's project name and author, its status and importance
 * labels with their defaults, and the content items with the class each inherits from its nearest parent. The reader
 * has already checked the root element and file version; this module reads the tree and refuses a malformed one by
 * name.
 */

import { attr, childElements, firstChild, textOf, type XmlElement } from '@caotang/import-read/xml';

import type { NovelWriterError, NovelWriterProject } from './types.js';

export interface Item {
  readonly handle: string;
  readonly parent: string;
  readonly type: string;
  readonly className: string;
  readonly layout: string;
  readonly name: string;
  readonly status?: string;
  readonly importance?: string;
  readonly active: boolean;
}

function itemOf(element: XmlElement): Item | undefined {
  const handle = attr(element, 'handle') ?? '';
  const nameEl = firstChild(element, 'name');
  if (!/^[0-9a-fA-F]{13}$/.test(handle) || nameEl === undefined) return undefined;
  return {
    handle,
    parent: attr(element, 'parent') ?? '',
    type: attr(element, 'type') ?? '',
    className: attr(element, 'class') ?? '',
    layout: attr(element, 'layout') ?? '',
    name: textOf(nameEl).trim(),
    ...(attr(nameEl, 'status') === undefined ? {} : { status: attr(nameEl, 'status') }),
    ...(attr(nameEl, 'import') === undefined ? {} : { importance: attr(nameEl, 'import') }),
    active: !['no', 'false', 'off'].includes((attr(nameEl, 'active') ?? 'yes').toLowerCase()),
  };
}

/** The class an item carries: its own `class`, else its nearest parent's, walking the tree once per handle. */
function classResolver(byHandle: ReadonlyMap<string, Item>): (item: Item) => string {
  const classOf = new Map<string, string>();
  return (item: Item): string => {
    const known = classOf.get(item.handle);
    if (known !== undefined) return known;
    let cursor: Item | undefined = item;
    const seen = new Set<string>();
    while (cursor !== undefined && !seen.has(cursor.handle)) {
      if (cursor.className !== '') {
        classOf.set(item.handle, cursor.className);
        return cursor.className;
      }
      seen.add(cursor.handle);
      cursor = byHandle.get(cursor.parent);
    }
    classOf.set(item.handle, item.className);
    return item.className;
  };
}

export interface ProjectIndex {
  readonly project: NovelWriterProject;
  readonly statuses: Map<string, string>;
  readonly importance: Map<string, string>;
  readonly defaultStatus: string | undefined;
  readonly defaultImportance: string | undefined;
  readonly items: readonly Item[];
  readonly effectiveClass: (item: Item) => string;
}

/** Read the project metadata, its label tables and its content items. */
export function readProjectIndex(root: XmlElement): { ok: true; value: ProjectIndex } | { ok: false; error: NovelWriterError } {
  const projectEl = firstChild(root, 'project');
  const projectName = projectEl === undefined ? '' : textOf(firstChild(projectEl, 'name') ?? projectEl).trim();
  const authorEl = projectEl === undefined ? undefined : firstChild(projectEl, 'author');
  const project = { name: projectName, ...(authorEl === undefined || textOf(authorEl).trim() === '' ? {} : { author: textOf(authorEl).trim() }) };
  const settings = firstChild(root, 'settings');
  const labels = (kind: 'status' | 'importance'): Map<string, string> => {
    const out = new Map<string, string>();
    const parent = settings === undefined ? undefined : firstChild(settings, kind);
    if (parent === undefined) return out;
    for (const entry of childElements(parent, 'entry')) {
      const key = attr(entry, 'key');
      if (key !== undefined) out.set(key, textOf(entry).trim());
    }
    return out;
  };
  const statuses = labels('status');
  const importance = labels('importance');
  const defaultStatus = statuses.keys().next().value as string | undefined;
  const defaultImportance = importance.keys().next().value as string | undefined;

  const content = firstChild(root, 'content');
  if (content === undefined) return { ok: false, error: { kind: 'empty' } };
  const itemElements = childElements(content, 'item');
  const items = itemElements.flatMap((element) => {
    const item = itemOf(element);
    return item === undefined ? [] : [item];
  });
  if (items.length !== itemElements.length) return { ok: false, error: { kind: 'bad-xml', message: 'A project item is missing its required 13-character hexadecimal handle or name.' } };
  if (new Set(items.map((item) => item.handle)).size !== items.length) return { ok: false, error: { kind: 'bad-xml', message: 'A project item handle is used more than once.' } };
  if (items.length === 0) return { ok: false, error: { kind: 'empty' } };
  const byHandle = new Map(items.map((item) => [item.handle, item]));
  return { ok: true, value: { project, statuses, importance, defaultStatus, defaultImportance, items, effectiveClass: classResolver(byHandle) } };
}

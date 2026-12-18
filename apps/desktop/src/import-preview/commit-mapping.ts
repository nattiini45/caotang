/**
 * The import preview's mapping model (import-preview.md): the writer's answers before Import — which codex rows become
 * entries or pages, what a field mapping means, and which vocabulary values the project does not hold yet — and the
 * losses a mapping to POV or day would cause. Pure: no React, no DOM, no store. `commit.ts` resolves these answers into
 * the one `binder.importTree`; `model.ts` re-exports both to the dialog.
 */

/* lingui-set comment="The import preview's notices and sentences. Interpolated values: words, partCount, chapters, scenes, images, comments, footnotes and codexRows are counts; megabytes and kilobytes are sizes; label and host name a download option; title, rowName and name are node or row names; documents and folders are the import's own counts; fileName is the file's name." */

import { t } from '@lingui/core/macro';

import { codexImportCommands } from '@caotang/bus';

import { formatCount } from '../i18n/locale.js';
import type { PreviewEdits } from './edits.js';
import type { FieldTarget, PreviewCodexRow, PreviewLoss, PreviewNode, ScanExtra } from './model.js';

/**
 * The codex rows' own text as scan parts (#54): a description and a page body are imported text like a scene's, so a passage that reads
 * like instructions to an AI is listed against the entry it would land in. A row the writer skips is not scanned: it is not imported.
 */
export function codexScanExtra(rows: readonly PreviewCodexRow[], answers: Readonly<Record<string, CodexAnswer>>): readonly ScanExtra[] {
  const parts: ScanExtra[] = [];
  for (const row of rows) {
    const answer = codexAnswerOf(row, answers);
    if (answer.action === 'skip') continue;
    const name = renamedTo(answer) ?? row.name;
    if (answer.action !== 'page') {
      parts.push({ label: name, text: name });
      if (row.description !== undefined && row.description !== '') parts.push({ label: name, text: row.description });
      if (row.aliases !== undefined && row.aliases.length > 0) parts.push({ label: name, text: row.aliases.join('\n') });
    }
    if (row.page !== undefined && row.page.body !== '') parts.push({ label: row.page.title === name ? name : `${name} — ${row.page.title}`, text: row.page.body });
  }
  return parts;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Mapping: fields, vocabulary values and codex rows
// ---------------------------------------------------------------------------------------------------------------------------

export type ValueAnswer = { readonly action: 'add' } | { readonly action: 'map'; readonly termId: string } | { readonly action: 'ignore' };

export interface VocabularyTermLike {
  readonly id: string;
  readonly name: string;
}

/** A status or label value the project does not hold, by id or name (case-insensitively). */
export function unknownValues(values: readonly string[], terms: readonly VocabularyTermLike[]): string[] {
  const held = new Set(terms.flatMap((term) => [term.id.toLowerCase(), term.name.trim().toLowerCase()]));
  return [...new Set(values.map((value) => value.trim()).filter((value) => value !== '' && !held.has(value.toLowerCase())))];
}

export type CodexAnswer =
  | { readonly action: 'import' }
  | { readonly action: 'skip' }
  | { readonly action: 'rename'; readonly name: string }
  | { readonly action: 'page' };

/** The writer's answer for a codex row, or the one the row starts with. */
export function codexAnswerOf(row: PreviewCodexRow, answers: Readonly<Record<string, CodexAnswer>>): CodexAnswer {
  return answers[row.id] ?? (row.initialAction === 'skip' ? { action: 'skip' } : { action: 'import' });
}

/** The name a rename answer gives, trimmed; undefined for any other answer or a blank name. */
export function renamedTo(answer: CodexAnswer | undefined): string | undefined {
  const name = answer?.action === 'rename' ? answer.name.trim() : '';
  return name === '' ? undefined : name;
}

/** Whether a node is a folder in the binder: it has children, or it is a part or a chapter. */
export const isFolderNode = (node: PreviewNode): boolean => (node.children?.length ?? 0) > 0 || node.role === 'part' || node.role === 'chapter';

/** The name a row's codex entry is made under; undefined when its answer makes none (skipped, a page only, a blank rename). */
export function entryNameOf(row: PreviewCodexRow, answers: Readonly<Record<string, CodexAnswer>>): string | undefined {
  const answer = codexAnswerOf(row, answers);
  if (answer.action === 'skip' || answer.action === 'page') return undefined;
  const name = answer.action === 'rename' ? answer.name.trim() : row.name;
  return name === '' ? undefined : name;
}

/** The first characters of a text, counted by code point. */
export const clip = (text: string, max: number): string => [...text].slice(0, max).join('');

/** Keywords as one import keeps them: each cut to 64 characters, each once. */
export const keptKeywords = (keywords: readonly string[]): string[] => [...new Set(keywords.map((keyword) => keyword.slice(0, 64)))];

/** The codex row's name collides with an entry or alias the codex holds, or with an earlier row (case-insensitively). */
export function collisions(rows: readonly PreviewCodexRow[], held: readonly string[]): Set<string> {
  const taken = new Set(held.map((name) => name.trim().toLowerCase()));
  const out = new Set<string>();
  for (const row of rows) {
    const key = row.name.trim().toLowerCase();
    if (taken.has(key)) out.add(row.id);
    taken.add(key);
  }
  return out;
}

/** The answer a row starts with: Skip when it collides, Import otherwise. Never a merge. */
export function defaultCodexAnswer(rowId: string, colliding: ReadonlySet<string>, initialAction?: 'import' | 'skip'): CodexAnswer {
  return colliding.has(rowId) || initialAction === 'skip' ? { action: 'skip' } : { action: 'import' };
}

/** The batch shape the chosen codex answers would send, counted before Import so the bus never has to refuse the write. */
export function codexBatchRefusal(rows: readonly PreviewCodexRow[], answers: Readonly<Record<string, CodexAnswer>>): string | undefined {
  let entries = 0;
  let pages = 0;
  let text = 0;
  for (const row of rows) {
    const answer = codexAnswerOf(row, answers);
    const entry = answer.action === 'import' || renamedTo(answer) !== undefined;
    if (entry) entries += 1;
    if (row.page !== undefined && (entry || answer.action === 'page')) {
      pages += 1;
      text += row.page.body.length;
    }
  }
  if (entries > codexImportCommands.CODEX_IMPORT_BATCH_MAX) return t`The chosen codex rows make ${{ count: formatCount(entries) }} codex entries, above one import's limit of ${{ limit: formatCount(codexImportCommands.CODEX_IMPORT_BATCH_MAX) }}. Skip rows or split the import.`;
  if (pages > codexImportCommands.CODEX_IMPORT_PAGES_MAX) return t`The chosen codex rows make ${{ count: formatCount(pages) }} Research pages, above one import's limit of ${{ limit: formatCount(codexImportCommands.CODEX_IMPORT_PAGES_MAX) }}. Skip rows or split the import.`;
  if (text > codexImportCommands.CODEX_IMPORT_PAGES_TEXT_MAX) return t`The chosen codex pages hold ${{ count: formatCount(text) }} characters, above one import's limit of ${{ limit: formatCount(codexImportCommands.CODEX_IMPORT_PAGES_TEXT_MAX) }}. Skip rows or split the import.`;
  return undefined;
}


export function asList(value: string | readonly string[] | undefined): string[] {
  if (value === undefined) return [];
  return (typeof value === 'string' ? value.split(/[,;]/) : [...value]).map((item) => item.trim()).filter((item) => item !== '');
}

export function resolveTerm(value: string, terms: readonly VocabularyTermLike[], answers: Readonly<Record<string, ValueAnswer>>, added: Set<string>): string | undefined {
  const key = value.trim().toLowerCase();
  const held = terms.find((term) => term.id.toLowerCase() === key || term.name.trim().toLowerCase() === key);
  if (held !== undefined) return held.id;
  const answer = answers[value.trim()] ?? { action: 'ignore' };
  if (answer.action === 'map') return answer.termId;
  if (answer.action === 'add') {
    added.add(value.trim());
    return value.trim();
  }
  return undefined;
}

const DAY_OFFSET_MIN = -10_000_000;
const DAY_OFFSET_MAX = 10_000_000;

export function dayOffsetOf(value: string): number | undefined {
  const day = Number(value.trim());
  return Number.isInteger(day) && day >= DAY_OFFSET_MIN && day <= DAY_OFFSET_MAX ? day : undefined;
}

/** The first value of the first field mapped to `target`; a scene keeps one point of view and one day. */
export function firstMapped(node: PreviewNode, mapping: Readonly<Record<string, FieldTarget>>, target: 'pov' | 'day'): string | undefined {
  for (const [key, raw] of Object.entries(node.fields ?? {})) {
    const value = asList(raw)[0];
    if ((mapping[key] ?? 'ignore') === target && value !== undefined) return value;
  }
  return undefined;
}

export interface SceneMappingCodexEntry {
  readonly id: string;
  readonly name: string;
  readonly aliases?: readonly string[];
}

/**
 * The losses a field mapping to POV or day would cause, in the same report as the reader's own losses. POV is valid when it names
 * an entry the target project already holds or one this import will add, by id, name or alias; a day must be a whole number inside
 * the coherence limits. Invalid values are left out rather than making the whole commit fail or disappearing without a trace.
 */
export function sceneMappingLosses(
  tree: readonly PreviewNode[],
  edits: PreviewEdits,
  mapping: Readonly<Record<string, FieldTarget>>,
  entries: readonly SceneMappingCodexEntry[],
  rows: readonly PreviewCodexRow[],
  answers: Readonly<Record<string, CodexAnswer>>,
): PreviewLoss[] {
  const ids = new Set<string>();
  const names = new Set<string>();
  const addName = (value: string | undefined): void => {
    const key = value?.trim().toLowerCase();
    if (key !== undefined && key !== '') names.add(key);
  };
  for (const entry of entries) {
    if (entry.id.trim() !== '') ids.add(entry.id);
    addName(entry.name);
    for (const alias of entry.aliases ?? []) addName(alias);
  }
  for (const row of rows) {
    const name = entryNameOf(row, answers);
    if (name === undefined) continue;
    addName(row.name);
    for (const alias of row.aliases ?? []) addName(alias);
    addName(name);
  }
  const counts = new Map<string, number>();
  const lose = (message: string): void => {
    counts.set(message, (counts.get(message) ?? 0) + 1);
  };
  // Per mapped target: whether a value is kept, and the loss for a second value or an invalid one.
  const rules = {
    pov: {
      valid: (value: string) => ids.has(value) || names.has(value.toLowerCase()),
      twice: (value: string) => t`POV “${{ value }}” stays out because a scene keeps one point of view.`,
      invalid: (value: string) => t`POV “${{ value }}” is not in the codex, so it stays out of the import.`,
    },
    day: {
      valid: (value: string) => dayOffsetOf(value) !== undefined,
      twice: (value: string) => t`Day “${{ value }}” stays out because a scene keeps one day.`,
      invalid: (value: string) => t`Day “${{ value }}” is not a whole number of days, so it stays out of the import.`,
    },
  };
  const walk = (nodes: readonly PreviewNode[], excluded: boolean): void => {
    for (const node of nodes) {
      const out = excluded || edits.excluded.includes(node.id);
      if (!out && !isFolderNode(node)) {
        const seen = new Set<'pov' | 'day'>();
        const directPov = node.sceneMeta?.pov?.trim();
        if (firstMapped(node, mapping, 'pov') === undefined && directPov !== undefined && directPov !== '' && !rules.pov.valid(directPov)) lose(rules.pov.invalid(directPov));
        for (const [key, raw] of Object.entries(node.fields ?? {})) {
          const target = mapping[key] ?? 'ignore';
          if (target !== 'pov' && target !== 'day') continue;
          for (const value of asList(raw)) {
            if (seen.has(target)) lose(rules[target].twice(value));
            else {
              seen.add(target);
              if (!rules[target].valid(value)) lose(rules[target].invalid(value));
            }
          }
        }
      }
      walk(node.children ?? [], out);
    }
  };
  walk(tree, false);
  return [...counts.entries()].map(([message, count]) => ({ message, ...(count === 1 ? {} : { count }) }));
}


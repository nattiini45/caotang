/**
 * Matching a query against the project: binder order over scenes and folders, the binder filter's own text criterion for scenes
 * and folders, the codex panel's collation for codex entries, and an action's detail line. Part of the palette model
 * (palette-model.ts); the shapes live in types.ts.
 */
import { t } from '@lingui/core/macro';
import { foldText, matchNode, type FilterProbe } from '@caotang/furniture';
import type { CodexEntry, ProjectState, TreeNode } from '@caotang/store';
import { namesCollator } from '../../i18n/locale.js';
import { childrenOf, enclosingFolders, isSectionId, synopsisPreview } from '../binder-model.js';
import { TYPE_LABELS } from '../codex-model.js';
import { PALETTE_LIMITS, type PaletteAction, type PaletteItem } from './types.js';

/* lingui-set comment="The Modern interface's search and commands palette (Ctrl+K). A group heading, an item, or the line under an item." */

/** The binder's nodes below the two sections, depth first in sibling order: the order the binder lists them. */
export function binderOrder(state: ProjectState): TreeNode[] {
  const out: TreeNode[] = [];
  const seen = new Set<string>();
  const walk = (parentId: string | null): void => {
    for (const node of childrenOf(state, parentId)) {
      if (seen.has(node.id)) continue;
      seen.add(node.id);
      if ((node.type === 'document' || node.type === 'folder') && !isSectionId(node.id)) out.push(node);
      walk(node.id);
    }
  };
  walk(null);
  return out;
}

/** A probe for the text criterion over titles and synopses: the body, the word counts and the clock are never read. */
const TITLE_AND_SYNOPSIS_PROBE: FilterProbe = {
  bodyOf: () => '',
  wordsOf: () => 0,
  now: new Date(0),
  vocabulary: { statusIds: new Set<string>(), labelIds: new Set<string>() },
};

/**
 * Scenes and folders whose title or synopsis holds the query, by the binder filter's text criterion. A title match comes before a
 * synopsis-only match; within each, binder order.
 */
export function matchScenes(query: string, state: ProjectState): PaletteItem[] {
  const byTitle: TreeNode[] = [];
  const bySynopsis: TreeNode[] = [];
  for (const node of binderOrder(state)) {
    if (matchNode(node, { text: query, textIn: ['title'] }, TITLE_AND_SYNOPSIS_PROBE)) byTitle.push(node);
    else if (matchNode(node, { text: query, textIn: ['synopsis'] }, TITLE_AND_SYNOPSIS_PROBE)) bySynopsis.push(node);
  }
  return [
    ...byTitle.map((node) => nodeItem(state, node)),
    ...bySynopsis.map((node) => nodeItem(state, node, true)),
  ].slice(0, PALETTE_LIMITS.scenes);
}

export function nodeItem(state: ProjectState, node: TreeNode, bySynopsis = false): PaletteItem {
  const folders = enclosingFolders(state, node.id)
    .reverse()
    .map((folder) => untitled(folder.title));
  const preview = bySynopsis ? synopsisPreview(node.synopsis) : undefined;
  const detail = preview ?? (folders.length > 0 ? folders.join(' › ') : undefined);
  return {
    id: `node-${node.id}`,
    label: untitled(node.title),
    ...(detail === undefined ? {} : { detail }),
    icon: node.type === 'folder' ? 'folder' : 'scene',
    target: { kind: 'node', nodeId: node.id },
  };
}

function untitled(title: string): string {
  return title.trim() === '' ? t`Untitled` : title;
}

/**
 * Whether `needle` occurs in `haystack` by the collator: some run of the haystack's characters compares equal to the needle. At base
 * strength that ignores case and accents and treats a German "ß" as "ss"; the run may be one character longer or shorter than the
 * needle, so a letter written as two (ß, æ) still lines up. Both are folded to NFC first. A collator equal to none of the runs, as
 * for a needle longer than the text, answers false.
 */
export function collatorIncludes(collator: Intl.Collator, haystack: string, needle: string): boolean {
  const hay = [...haystack.normalize('NFC')];
  const want = needle.normalize('NFC');
  if (want === '') return true;
  if (foldText(haystack).includes(foldText(needle))) return true;
  return hay.some((_char, start) => runMatchesAt(collator, hay, start, want));
}

/** Whether the run of `chars` at `start` the needle's length, or one character longer or shorter, compares equal to `want`. */
function runMatchesAt(collator: Intl.Collator, chars: readonly string[], start: number, want: string): boolean {
  const length = [...want].length;
  return [length, length + 1, length - 1].some(
    (size) => size >= 1 && start + size <= chars.length && collator.compare(chars.slice(start, start + size).join(''), want) === 0,
  );
}

/**
 * Codex entries whose name or an alias holds the query, by the codex panel's collation. A name that starts with the query comes
 * first, then a name that holds it, then an alias; within each, the codex panel's alphabetical order in the project language.
 */
export function matchCodex(query: string, state: ProjectState): PaletteItem[] {
  const entries = state.manifest.codex ?? [];
  const collator = namesCollator(state.manifest.project.language);
  const ranked: { entry: CodexEntry; rank: number; alias?: string }[] = [];
  for (const entry of entries) {
    if (runMatchesAt(collator, [...entry.name.normalize('NFC')], 0, query.normalize('NFC'))) ranked.push({ entry, rank: 0 });
    else if (collatorIncludes(collator, entry.name, query)) ranked.push({ entry, rank: 1 });
    else {
      const alias = entry.aliases.find((name) => collatorIncludes(collator, name, query));
      if (alias !== undefined) ranked.push({ entry, rank: 2, alias });
    }
  }
  ranked.sort(
    (a, b) => a.rank - b.rank || collator.compare(a.entry.name, b.entry.name) || (a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0),
  );
  return ranked.slice(0, PALETTE_LIMITS.codex).map(({ entry, alias }) => {
    const type = TYPE_LABELS[entry.type] ?? entry.type;
    return {
      id: `codex-${entry.id}`,
      label: entry.name,
      detail: alias === undefined ? type : `${type} · ${alias}`,
      icon: 'codex',
      target: { kind: 'codex', entryId: entry.id },
    };
  });
}

/**
 * An action's detail line says only what its label does not (Stageshow polish #362): a hint that opens with the label keeps what
 * follows ("Project details: title, author…" shows "title, author…"), and a bracketed shortcut goes, because the chip shows it.
 */
export function actionDetail(action: Pick<PaletteAction, 'label' | 'hint' | 'shortcut'>): string | undefined {
  const { hint, label } = action;
  if (hint === undefined || !hint.startsWith(label)) return hint;
  const rest = hint.slice(label.length).replace(/^[\s:：]+/u, '');
  return rest === '' || (action.shortcut !== undefined && /^[(（]/u.test(rest)) ? undefined : rest;
}

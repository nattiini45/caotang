/**
 * What the palette shows for a query: the empty palette's recent scenes and commands, a query's matched groups from every source
 * in their fixed order, the ask-the-agent item when nothing matches, the active row a key moves to, and the score order of
 * searchable items. Part of the palette model (palette-model.ts).
 */
import { t } from '@lingui/core/macro';
import { foldText } from '@caotang/furniture';
import type { TreeNode } from '@caotang/store';
import { actionItem, commandItems, newItems, placeItems, settingsItems, viewItems, windowItems, type Searchable } from './items.js';
import { paletteGroupLabel } from './labels.js';
import { binderOrder, matchCodex, matchScenes, nodeItem } from './matches.js';
import { PALETTE_LIMITS, type PaletteGroup, type PaletteGroupId, type PaletteItem, type PaletteResults, type PaletteSources } from './types.js';

/* lingui-set comment="The Modern interface's search and commands palette (Ctrl+K). A group heading, an item, or the line under an item." */

/** The list for a query: grouped, ordered, and flat for the arrow keys. */
export function paletteResults(query: string, sources: PaletteSources): PaletteResults {
  const trimmed = query.trim();
  const groups = trimmed === '' ? emptyGroups(sources) : matchedGroups(trimmed, sources);
  const nonEmpty = groups.filter((group) => group.items.length > 0);
  if (trimmed !== '' && nonEmpty.length === 0) {
    const ask = group('ask', [
      {
        id: 'ask',
        label: t`Ask the agent: “${{ text: trimmed }}”`,
        detail: t`Opens the agent with this in the Intent box. Nothing is sent until you send it.`,
        icon: 'agent',
        target: { kind: 'ask', text: trimmed },
      },
    ]);
    return { query, groups: [ask], items: ask.items, noMatch: true };
  }
  return { query, groups: nonEmpty, items: nonEmpty.flatMap((group) => group.items), noMatch: false };
}

/**
 * The next active index for a key in the combobox (APG): Down and Up move and wrap, Home and End are left to the text field (they
 * move its caret), and PageDown and PageUp jump to the next or previous group's first item. `null` means the key is not the list's.
 */
export function stepActive(results: PaletteResults, active: number, key: string): number | null {
  const count = results.items.length;
  if (count === 0) return null;
  const at = Math.min(Math.max(active, 0), count - 1);
  switch (key) {
    case 'ArrowDown':
      return active < 0 ? 0 : (at + 1) % count;
    case 'ArrowUp':
      return active < 0 ? count - 1 : (at - 1 + count) % count;
    case 'PageDown':
    case 'PageUp': {
      const starts: number[] = [];
      let offset = 0;
      for (const group of results.groups) {
        starts.push(offset);
        offset += group.items.length;
      }
      if (key === 'PageDown') return starts.find((start) => start > at) ?? count - 1;
      return [...starts].reverse().find((start) => start < at) ?? 0;
    }
    default:
      return null;
  }
}

/* ---- The empty palette: recent scenes and the commands. ---- */

function emptyGroups(sources: PaletteSources): PaletteGroup[] {
  return [
    group('recent', recentScenes(sources).map((node) => nodeItem(sources.state, node))),
    group('places', viewItems().map(({ item }) => item)),
    group('new', newItems(sources.newOrder).map(({ item }) => item)),
    group('commands', sources.actions.map(actionItem)),
  ];
}

function group(id: PaletteGroupId, items: readonly PaletteItem[]): PaletteGroup {
  return { id, label: paletteGroupLabel(id), items };
}

/**
 * The scenes most recently written in, the open one first: documents by their `updatedAt`, newest first, ties in binder order.
 * A document never stamped is not recent.
 */
export function recentScenes(sources: PaletteSources): TreeNode[] {
  const { state, activeDocId } = sources;
  const order = new Map(binderOrder(state).map((node, index) => [node.id, index] as const));
  const stamped = state.manifest.tree
    .filter((node) => node.type === 'document' && order.has(node.id) && node.id !== activeDocId)
    .map((node) => ({ node, at: node.updatedAt === undefined ? Number.NaN : Date.parse(node.updatedAt) }))
    .filter((entry) => !Number.isNaN(entry.at))
    .sort((a, b) => b.at - a.at || (order.get(a.node.id) ?? 0) - (order.get(b.node.id) ?? 0))
    .map((entry) => entry.node);
  const active = activeDocId === null || activeDocId === undefined ? undefined : state.manifest.tree.find((node) => node.id === activeDocId);
  const first = active !== undefined && active.type === 'document' && order.has(active.id) ? [active] : [];
  return [...first, ...stamped].slice(0, PALETTE_LIMITS.recent);
}

/* ---- A query: every source, matched. ---- */

function matchedGroups(query: string, sources: PaletteSources): PaletteGroup[] {
  return [
    group('scenes', matchScenes(query, sources.state)),
    group('new', rank(query, newItems(sources.newOrder))),
    group('codex', matchCodex(query, sources.state)),
    group('commands', rank(query, commandItems(sources.actions))),
    group('places', rank(query, placeItems())),
    group('windows', rank(query, windowItems(sources.windows ?? []))),
    group('settings', rank(query, settingsItems())),
  ];
}

/**
 * The items every word of the query is found in (each word somewhere in the label or the placing words, folded as the binder
 * filter folds), best first: the label starts with the query, then a word of the label does, then the rest; ties keep their order.
 */
export function rank(query: string, candidates: readonly Searchable[]): PaletteItem[] {
  const folded = foldText(query.trim());
  const terms = folded.split(/\s+/u).filter((term) => term !== '');
  const scored: { item: PaletteItem; score: number; at: number }[] = [];
  candidates.forEach(({ item, words }, at) => {
    const hay = words.map(foldText).join(' ');
    if (!terms.every((term) => hay.includes(term))) return;
    const label = foldText(item.label);
    const score = label.startsWith(folded) ? 0 : label.split(/[\s\p{P}]+/u).some((word) => word.startsWith(terms[0] ?? '')) ? 1 : 2;
    scored.push({ item, score, at });
  });
  return scored.sort((a, b) => a.score - b.score || a.at - b.at).map(({ item }) => item);
}

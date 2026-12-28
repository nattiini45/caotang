import { SOURCE_LIMITS, type Source } from '@caotang/sources';
import { getBody, type ProjectState, type TreeNode } from '@caotang/store';
import { newBlock, type Block } from './block.js';
import { dropRecord } from './drops.js';
import { compareText } from './text.js';
import { synopsisOf, type TreeIndex } from './tree.js';
import { REQUEST_PIN_REASON, type ContextOverrides, type ContextRef, type DropRecord } from './types.js';

export function overrideIds(overrides: ContextOverrides | undefined, choice: 'include' | 'exclude', kind: ContextRef['kind']): Set<string> {
  return new Set(overrides?.[choice]?.filter((ref) => ref.kind === kind).map((ref) => ref.id));
}

export function excludeDocuments(block: Block, excluded: ReadonlySet<string>, drops: DropRecord[]): Block {
  if (excluded.size === 0) return block;
  const positions = new Map<number, number>();
  const items = block.items.filter((item, index) => {
    if (item.ref?.kind === 'doc' && excluded.has(item.ref.id)) {
      drops.push(dropRecord(item.label, { kind: 'writer-excluded' }, item.group, item.ref));
      return false;
    }
    positions.set(index, positions.size);
    return true;
  });
  return newBlock({ ...block, items, display: block.display.flatMap((index) => positions.has(index) ? [positions.get(index)!] : []) });
}

export function pinnedNodes(overrides: ContextOverrides | undefined, tree: TreeIndex): { nodes: TreeNode[]; drops: DropRecord[] } {
  const excluded = overrideIds(overrides, 'exclude', 'doc');
  const drops: DropRecord[] = [];
  const nodes = [...overrideIds(overrides, 'include', 'doc')].sort(compareText).flatMap((id) => {
    const node = tree.nodes.get(id);
    if (node?.type !== 'document') return [];
    if (excluded.has(id)) {
      drops.push(dropRecord(node.title, { kind: 'writer-excluded' }, 'pin', { kind: 'doc', id }));
      return [];
    }
    return [node];
  });
  return { nodes, drops };
}

export function pinnedDocuments(overrides: ContextOverrides | undefined, tree: TreeIndex, state: ProjectState): { block: Block; drops: DropRecord[] } {
  const { nodes, drops } = pinnedNodes(overrides, tree);
  const items = nodes.slice(0, 3).map((node) => ({
    ref: { kind: 'doc' as const, id: node.id },
    label: node.title,
    reason: REQUEST_PIN_REASON,
    body: `## ${node.title} (pinned excerpt)\nSynopsis: ${synopsisOf(node)}\n\nFirst 1,500 body characters:\n${getBody(state, node.id).slice(0, 1_500)}`,
    protected: false,
    group: 'pin',
  }));
  drops.push(...nodes.slice(3).map((node) => dropRecord(node.title, { kind: 'pin-limit', limit: 3 }, 'pin', { kind: 'doc', id: node.id })));
  return { block: newBlock({ id: 'L5', header: '## Pinned document excerpts', empty: '', items, display: items.map((_, index) => index) }), drops };
}

/**
 * The turn's pinned sources (sources-and-evidence.md §4.1), ordered by stable id after the document pins. A pin is permission:
 * the body names what the model may open — the title, the kind, the page count and the annotation count — never the text, which
 * the model reads through `source.read`. A writer exclusion wins, a pin for a source the shelf does not hold vanishes as a
 * document pin for a missing node does, and pins past `pinnedSourcesPerTurn` drop with `pin-limit`.
 */
/**
 * The ids of the shelf sources a turn actually pins: on the shelf, not excluded by the writer, and within the per-turn pin limit,
 * in the same order `pinnedSources` takes them. A caller that asks what of the register the agent may see reads this rule here,
 * so pin limits and exclusions cannot drift between the prompt and such a check.
 */
export function pinnedSourceIds(overrides: ContextOverrides | undefined, state: ProjectState): Set<string> {
  const shelf = state.sources;
  const excluded = overrideIds(overrides, 'exclude', 'source');
  const ids = [...overrideIds(overrides, 'include', 'source')].sort(compareText);
  const pinned = new Set<string>();
  for (const id of ids) {
    if (pinned.size >= SOURCE_LIMITS.pinnedSourcesPerTurn) break;
    const source = shelf?.sources.find((entry) => entry.id === id);
    if (source === undefined || excluded.has(id)) continue;
    pinned.add(source.id);
  }
  return pinned;
}

export function pinnedSources(overrides: ContextOverrides | undefined, state: ProjectState): { block: Block; drops: DropRecord[] } {
  const drops: DropRecord[] = [];
  const shelf = state.sources;
  const excluded = overrideIds(overrides, 'exclude', 'source');
  const ids = [...overrideIds(overrides, 'include', 'source')].sort(compareText);
  const pinned: Source[] = [];
  for (const id of ids) {
    const source = shelf?.sources.find((entry) => entry.id === id);
    if (source === undefined) continue;
    if (excluded.has(id)) {
      drops.push(dropRecord(source.title, { kind: 'writer-excluded' }, 'pin', { kind: 'source', id }));
      continue;
    }
    pinned.push(source);
  }
  const limit = SOURCE_LIMITS.pinnedSourcesPerTurn;
  const items = pinned.slice(0, limit).map((source) => {
    const annotations = shelf?.annotations.filter((annotation) => annotation.sourceId === source.id).length ?? 0;
    const pages = source.text?.pages;
    const facts = [`Kind: ${source.kind}.`, `Pages: ${pages ?? 'unknown'}.`, `Annotations: ${annotations}.`].join(' ');
    return {
      ref: { kind: 'source' as const, id: source.id },
      label: source.title,
      reason: REQUEST_PIN_REASON,
      body: `## ${source.title} (pinned source)\nSource id: ${source.id}. ${facts} It is pinned to this turn, so source.read and source.search may read it.`,
      protected: false,
      group: 'pin',
    };
  });
  drops.push(...pinned.slice(limit).map((source) => dropRecord(source.title, { kind: 'pin-limit', limit }, 'pin', { kind: 'source', id: source.id })));
  return { block: newBlock({ id: 'L5', header: '## Pinned sources', empty: '', items, display: items.map((_, index) => index) }), drops };
}

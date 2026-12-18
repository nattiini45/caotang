/**
 * The scene-declaration editor's view model (coherence.md §5.2): the declarations one document reads as, the choice lists for
 * dialogue containers, `after`, point of view and story part, and the folder declaration a node inherits. Pure readers over
 * the project and the coherence file; the labels live in labels.ts.
 */
import { STORY_PARTS, effectiveStoryPart, type CoherenceFile, type EffectiveStoryPart, type SceneMeta } from '@caotang/coherence';
import type { CodexEntry, ProjectState, TreeNode } from '@caotang/store';
import { namesCollator } from '../../i18n/locale.js';
import { nodeById } from '../binder-model.js';
import { containersOf } from '../coherence-facts.js';
import { storyPartLabel } from './labels.js';

/** The note limit a dismissal or a fix may carry, in code points (coherence.md §7). */
export const NOTE_LIMIT = 500;

/**
 * The scene declarations of one document, read from the coherence file as the Inspector shows them. A document with none
 * reads as empty, not as absent, so the editor can always show its fields.
 */
export function sceneMetaOf(file: CoherenceFile | undefined, docId: string): SceneMeta {
  return file?.sceneMeta[docId] ?? {};
}

/**
 * The dialogue containers a scene may be compared with (coherence.md §5.1 `medium.speaker-parity`): the ones a scan reads, which are
 * live and under the manuscript. A link to any other container is `missing`, so the Inspector can say so and offer to clear it.
 */
export function dialogueContainerChoices(
  state: ProjectState,
  linked: string | undefined,
): { readonly containers: readonly { id: string; title: string }[]; readonly missing: boolean } {
  const containers = containersOf(state).map((node) => ({ id: node.id, title: node.title }));
  return { containers, missing: linked !== undefined && !containers.some((container) => container.id === linked) };
}

/** The document ids a scene may name as `after`: every document except the scene itself. */
export function afterCandidates(state: ProjectState, docId: string): { id: string; title: string }[] {
  return state.manifest.tree
    .filter((node) => node.type === 'document' && node.id !== docId)
    .map((node) => ({ id: node.id, title: node.title }));
}

/** The codex entries a POV may name: characters first, since that is what a point of view is, then the rest by name in the project language (D9). */
export function povCandidates(entries: readonly CodexEntry[], projectLanguage?: string): CodexEntry[] {
  const names = namesCollator(projectLanguage);
  return [...entries].sort((a, b) => {
    const rank = (entry: CodexEntry): number => (entry.type === 'character' ? 0 : 1);
    return rank(a) - rank(b) || names.compare(a.name, b.name);
  });
}

/** The folders above a node, nearest first, up to the first parent the tree does not hold; a cycle in the tree ends the walk. */
function foldersAbove(state: ProjectState, nodeId: string): TreeNode[] {
  const above: TreeNode[] = [];
  const seen = new Set<string>([nodeId]);
  let parentId = nodeById(state, nodeId)?.parentId ?? null;
  while (parentId !== null && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = nodeById(state, parentId);
    if (parent === undefined) break;
    above.push(parent);
    parentId = parent.parentId;
  }
  return above;
}

/**
 * The part a node would be in with no declaration of its own: its folders' nearest declaration, else the main story. The
 * Inspector names it beside "Inherit" so a writer sees what clearing the declaration returns to.
 */
export function inheritedStoryPartOf(state: ProjectState, file: CoherenceFile | undefined, nodeId: string): EffectiveStoryPart {
  // The folders above the node, nearest last, as `effectiveStoryPart` reads them; the node's own declaration is left out.
  const ancestors = foldersAbove(state, nodeId).reverse().map((parent) => file?.sceneMeta[parent.id]);
  return effectiveStoryPart(undefined, ancestors);
}

/**
 * The Inspector's story-part choices (coherence.md §5.2.2): the main story (the empty value, no declaration) and the parts
 * a node can declare. The explicit main-story mark is the Agenda's (`mainStory`); here "Main story" clears the declaration.
 */
export function storyPartChoices(): readonly { readonly value: '' | (typeof STORY_PARTS)[number]; readonly label: string }[] {
  return [{ value: '', label: storyPartLabel('main') }, ...STORY_PARTS.map((part) => ({ value: part, label: storyPartLabel(part) }))];
}

/**
 * §5.2.2: what the nearest folder above a node declares, with that folder's title: a part, or the main-story mark (`'main'`).
 * It is what covers the node while the node declares nothing of its own. `undefined` when no folder above declares anything.
 */
export function inheritedStoryPart(
  state: ProjectState,
  file: CoherenceFile | undefined,
  nodeId: string,
): { readonly part: EffectiveStoryPart; readonly folderTitle: string } | undefined {
  for (const parent of foldersAbove(state, nodeId)) {
    const meta = parent.type === 'folder' ? file?.sceneMeta[parent.id] : undefined;
    const part: EffectiveStoryPart | undefined = meta?.storyPart ?? (meta?.mainStory === true ? 'main' : undefined);
    if (part !== undefined) return { part, folderTitle: parent.title || parent.id };
  }
  return undefined;
}

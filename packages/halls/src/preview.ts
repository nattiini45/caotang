/**
 * What a hall's plan will do, as data ([halls.md §5.2](../../../docs/architecture/halls.md)): the Project details card lists exactly what will be
 * added and what will be relabelled, and it lists it from *the same plan the apply will commit* rather than from the definition. That is what
 * keeps the preview honest: a part the planner dropped for any reason is a part the card does not promise, and the two cannot drift apart.
 *
 * Pure and language-free: every name here is already the project's language (the planner resolved it), and the sentences around them
 * belong to the interface, not to this file.
 */

import type { HallPlan } from './plan.js';
import type { StarterRule } from './model.js';

/** One thing the apply will add, by the kind of thing it is. */
export interface HallPreviewItem {
  readonly kind: 'folder' | 'document' | 'status' | 'label' | 'recipe' | 'filter' | 'goal' | 'codex' | 'instructions' | 'hook';
  /** The name the writer will see it under, in the project's language. */
  readonly name: string;
}

/** A codex type whose display word the hall proposes, where the project sets none yet. */
export interface HallPreviewLabel {
  readonly type: string;
  readonly label: string;
}

export interface HallPreview {
  /** In the order the card lists them: the binder first, then the words, then the recipe and the rest. */
  readonly adds: readonly HallPreviewItem[];
  readonly relabels: readonly HallPreviewLabel[];
  /** Rules the card offers as buttons; the apply writes none of them (halls.md §10, H3). */
  readonly offeredRules: readonly StarterRule[];
  /**
   * The hall carries instructions the project already has its own of, so the card shows the consent box — and keeps showing it, ticked,
   * once the writer gives the consent, because a question that erases itself on its own answer cannot be reviewed or taken back.
   */
  readonly asksAboutInstructions: boolean;
  /** Nothing will be added, so the card says so rather than showing an empty list. */
  readonly nothingToAdd: boolean;
}

/**
 * The plan as the card shows it. `plan.params` is the resolved plan: its nodes are already titled in the project's language and its terms already
 * named, so this is a read of what the command will receive, not a second reading of the definition.
 */
export function previewOf(plan: HallPlan, labels: Readonly<Record<string, string>> = {}): HallPreview {
  const params = plan.params;
  const adds: HallPreviewItem[] = [];
  for (const node of params.nodes ?? []) adds.push({ kind: node.type, name: node.title });
  for (const term of params.vocabulary ?? []) adds.push({ kind: term.kind, name: term.name });
  for (const recipe of params.recipes ?? []) adds.push({ kind: 'recipe', name: recipe.name });
  for (const filter of params.filters ?? []) adds.push({ kind: 'filter', name: filter.name });
  if (params.goal !== undefined) adds.push({ kind: 'goal', name: String(params.goal.target) });
  for (const entry of params.codex ?? []) adds.push({ kind: 'codex', name: entry.name });
  if (params.instructions !== undefined) adds.push({ kind: 'instructions', name: 'CAOTANG.md' });
  for (const hook of params.hooks ?? []) adds.push({ kind: 'hook', name: hook.name });

  // A label the project already sets is not relabelled: the apply keeps the writer's word, so the card does not promise its own.
  const relabels = Object.entries(params.codexTypeLabels ?? {})
    .filter(([type]) => labels[type] === undefined)
    .map(([type, label]) => ({ type, label }));

  return {
    adds,
    relabels,
    offeredRules: plan.offeredRules,
    asksAboutInstructions: plan.instructionsOffered,
    nothingToAdd: adds.length === 0 && relabels.length === 0 && plan.offeredRules.length === 0,
  };
}

import type { HallApplyNode, HallApplyParams } from '@caotang/bus';

import { localize } from './localize.js';
import type { HallDefinition, Localized, SkeletonNode, StarterRule } from './model.js';

/** What the apply needs to know about the project to plan; nothing here is written. */
export interface HallPlanProject {
  /** The project's language tag (`project.language`), which hall content follows. */
  readonly language: string;
  /** Whether the project already has agent instructions (`CAOTANG.md`). */
  readonly hasInstructions: boolean;
}

export interface HallPlanOptions {
  /** The writer ticked "replace my agent instructions with this" (halls.md §10, H7). Unticked by default. */
  readonly replaceInstructions?: boolean;
}

export interface HallPlan {
  readonly params: HallApplyParams;
  /** The definition had no text in the project's language somewhere, and English was used (the preview says so). */
  readonly fellBack: boolean;
  /** The hall carries instructions, but the project has its own and the writer did not consent to replace them: they are skipped. */
  readonly instructionsSkipped: boolean;
  /** Rules the preview offers as one-click suggestions; the apply never writes them (H3). */
  readonly offeredRules: readonly StarterRule[];
  /**
   * The coherence checks this starter suggests (halls.md §10, default 11). Kept out of the params for the same reason the rules are: the checks a
   * scan runs are the writer's, in app settings, so the apply writes none of them.
   */
  readonly suggestedChecks: readonly string[];
  /**
   * The title of the page the starter asks the writer to read first, so the caller can open it once the apply has made it (halls.md §2).
   * Absent for a starter with no `startHere`.
   */
  readonly startHereTitle?: string;
}

export type HallPlanResult = { readonly ok: true; readonly plan: HallPlan } | { readonly ok: false; readonly message: string };

/**
 * Turns a hall's starter into the params of one `hall.apply` (halls.md §5.1): every string resolved to the project's language, the skeleton
 * flattened in reading order with each node naming its parent's index, and the start-here page placed in research. Rules are kept out of the
 * params and returned as offers. Pure: the same definition, starter and project always give the same plan.
 */
export function planHallApply(hall: HallDefinition, starterId: string | undefined, project: HallPlanProject, options: HallPlanOptions = {}): HallPlanResult {
  const starter = starterId === undefined ? hall.starters[0] : hall.starters.find((s) => s.id === starterId);
  if (starter === undefined) return { ok: false, message: `the ${hall.id} hall has no starter "${starterId ?? ''}"` };
  let fellBack = false;
  const text = (value: Localized): string => {
    const local = localize(value, project.language);
    if (local.fellBack) fellBack = true;
    return local.text;
  };

  const nodes: HallApplyNode[] = [];
  const walk = (list: readonly SkeletonNode[], parent: number | undefined): void => {
    for (const node of list) {
      const index = nodes.length;
      nodes.push({
        type: node.type,
        title: text(node.title),
        ...(parent === undefined ? {} : { parent }),
        ...(parent === undefined && node.place === 'research' ? { place: 'research' as const } : {}),
      });
      if (node.children !== undefined) walk(node.children, index);
    }
  };
  walk(starter.skeleton ?? [], undefined);
  const startHereTitle = starter.startHere === undefined ? undefined : text(starter.startHere.title);
  if (starter.startHere !== undefined && startHereTitle !== undefined) {
    nodes.push({ type: 'document', title: startHereTitle, place: 'research', body: text(starter.startHere.body) });
  }

  const vocabulary = [
    ...(starter.statuses ?? []).map((term) => ({ kind: 'status' as const, id: term.id, name: text(term.name), color: term.color })),
    ...(starter.labels ?? []).map((term) => ({ kind: 'label' as const, id: term.id, name: text(term.name), color: term.color })),
  ];
  const instructionsSkipped = starter.instructions !== undefined && project.hasInstructions && options.replaceInstructions !== true;
  const instructions = starter.instructions !== undefined && !instructionsSkipped ? text(starter.instructions) : undefined;

  const params: HallApplyParams = {
    hall: { id: hall.id, version: hall.version, starter: starter.id },
    ...(starter.codexTypeLabels !== undefined ? { codexTypeLabels: { ...starter.codexTypeLabels } } : {}),
    ...(nodes.length > 0 ? { nodes } : {}),
    ...(vocabulary.length > 0 ? { vocabulary } : {}),
    ...(starter.recipes !== undefined && starter.recipes.length > 0
      ? {
          recipes: starter.recipes.map((recipe) => ({
            name: text(recipe.name),
            format: recipe.format,
            includeRootIds: [...recipe.includeRootIds],
            ...(recipe.templateId === undefined ? {} : { templateId: recipe.templateId }),
            ...(recipe.options === undefined ? {} : { options: structuredClone(recipe.options) as never }),
          })),
        }
      : {}),
    ...(instructions !== undefined ? { instructions } : {}),
    ...(starter.hooks !== undefined && starter.hooks.length > 0 ? { hooks: starter.hooks.map((hook) => structuredClone(hook) as never) } : {}),
    ...(starter.filters !== undefined && starter.filters.length > 0
      ? { filters: starter.filters.map((filter) => ({ name: text(filter.name), criteria: structuredClone(filter.criteria) })) }
      : {}),
    ...(starter.goal !== undefined ? { goal: { nodeId: 'manuscript', metric: starter.goal.metric, comparator: starter.goal.comparator, target: starter.goal.target } } : {}),
    // A skill folder is written as text and lands unreviewed: `skill.apply`'s writer holds the files and the writer approves them (H7b).
    ...(starter.skills !== undefined && starter.skills.length > 0
      ? { skills: starter.skills.map((skill) => ({ name: skill.name, files: skill.files.map((file) => ({ path: file.path, text: file.text })) })) }
      : {}),
    ...(starter.codex !== undefined && starter.codex.length > 0
      ? {
          codex: starter.codex.map((entry) => ({
            type: entry.type,
            name: text(entry.title),
            ...(entry.description === undefined ? {} : { description: text(entry.description) }),
          })),
        }
      : {}),
  };
  return {
    ok: true,
    plan: {
      params,
      fellBack,
      instructionsSkipped,
      offeredRules: starter.rules ?? [],
      suggestedChecks: starter.checks ?? [],
      ...(startHereTitle === undefined ? {} : { startHereTitle }),
    },
  };
}

/**
 * Applying the hall a writer picked on Home ([halls.md §5.1, §5.3](../../../docs/architecture/halls.md)): the definition is fetched, planned
 * against the project as it now stands, and committed as one `hall.apply`, which is one undo step. This is what makes the chooser more than a
 * manifest key: the skeleton, the labels, the recipe and the start-here page are written before the writer sees the project.
 *
 * A definition that is missing or refused, or a plan the bus refuses, writes nothing and returns one sentence: the project is still there,
 * still Blank, and nothing half-applied.
 */
import { t } from '@lingui/core/macro';

import { planHallApply } from '@caotang/halls';

import type { ProjectSession } from '../app/session.js';
import { hallDefinition, type HallChoice } from './chooser-model.js';

/* lingui-set comment="Interpolated values: hall is the hall's own id, as the definition file names it. The other sentences are whole on their own." */

export async function applyHall(session: ProjectSession, choice: HallChoice): Promise<readonly string[]> {
  const definition = await hallDefinition(choice.hallId);
  if (definition === undefined) {
    return [t`The ${{ hall: choice.hallId }} hall could not be read, so this project starts Blank. Everything else works as it always does.`];
  }
  const plan = planHallApply(definition, choice.starterId, {
    language: session.state.manifest.project.language ?? 'en',
    hasInstructions: session.state.agentFiles.instructions !== undefined,
  });
  // A refusal from the planner is an internal sentence about the definition (`the study hall has no starter "thesis"`); the writer gets
  // their own line, and the plan's reason stays out of the interface.
  if (!plan.ok) return [t`This hall's starting points could not be read, so this project starts Blank. Everything else works as it always does.`];
  const outcome = session.dispatch('hall.apply', plan.plan.params);
  if (!outcome.ok) return [outcome.error.message];
  // The writer lands on the page the starter asks them to read first (halls.md §2): the apply plans it last, so its index names the node the
  // command reports among the ids it holds — the one it made, or the one already there when the same hall is applied again. No tour, no wizard.
  const nodeIds = (outcome.value.result as { readonly nodeIds?: readonly string[] } | undefined)?.nodeIds;
  const startHere = plan.plan.startHereTitle === undefined ? undefined : nodeIds?.[(plan.plan.params.nodes?.length ?? 0) - 1];
  if (startHere !== undefined) session.dispatch('view.setActiveDoc', { docId: startHere });
  const notices: string[] = [];
  if (plan.plan.fellBack) notices.push(t`Some of this hall's text is not in your project's language yet, so English was used there.`);
  if (plan.plan.instructionsSkipped) notices.push(t`This project already had agent instructions, so the hall's own were not written.`);
  return notices;
}

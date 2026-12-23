/**
 * The cards the agent panel shows, as data: the status card of each tool call (agent-harness §8),
 * the plan card a multi-step turn asks the user to approve (§2), and the edits a user can make to
 * that card before approving it.
 *
 * Nothing here renders. A card is a value, and a change to it is a new value, so a view can be
 * re-derived at any point and two readers of one turn cannot disagree about it.
 */

// The status card's shape, lifecycle table and grouping.
export { advance, canAdvance, cardStatusMachine, cardStatusTable, groupCards } from './cards/status.js';
export type { CardItem, CardStatus, CardStatusEvent, DelegationView, StatusCard, StatusState } from './cards/status.js';
// The plan card's shapes, names, edits and rendered card.
export { MODEL_BACKED_TOOLS, RESOLVE_BADGE } from './cards/plan-model.js';
export type { EditableSteps, HookRewriteView, ModelHookEstimate, PlanCardView, PlanEdit, PlanStepView, Superseded } from './cards/plan-model.js';
export { applyEdit, dependencyBadges, namesOf } from './cards/plan-edit.js';
export { planCardOf } from './cards/plan-card.js';
// The cost estimates and the staged proposal's view.
export { costLineRef, formatUsd, reviewCostAt, reviewCostOf, transcriptionCostAt } from './cards/cost.js';
export type { ReviewLimitsSource, StepCost, TranscriptionCosts } from './cards/cost.js';
export { stagedOf } from './cards/staged.js';
export type { StagedView } from './cards/staged.js';

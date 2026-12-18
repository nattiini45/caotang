/**
 * The plan card a state renders to (agent-harness §2): the steps as the card shows them, with their preflight, previews,
 * badges, staleness and approval flags. Pure over the state, the preflight and the previews the loop ran.
 */

import type { ContextOverrides } from '@caotang/context';
import type { ApprovalCaution } from '@caotang/mcp-client';

import type { PlanPreflight } from '../../plan.js';
import { dependencyBadges } from './plan-edit.js';
import type { EditableSteps, ModelHookEstimate, PlanCardView, PlanStepView } from './plan-model.js';
import type { StagedView } from './staged.js';

/** The card a state renders to, with the preflight and the previews that were run for it. */
export function planCardOf(args: {
  readonly id: string;
  readonly turnId: string;
  readonly kind: 'plan' | 'confirm';
  readonly revision: number;
  readonly previewRevision: number;
  readonly from: number;
  readonly state: EditableSteps;
  readonly preflight: PlanPreflight;
  readonly previews: readonly (unknown | undefined)[];
  readonly risks: readonly string[];
  readonly staged?: readonly StagedView[];
  readonly modelHooks?: readonly (readonly ModelHookEstimate[])[];
  readonly contextOverrides?: ContextOverrides;
  /** The delegated agent each step was proposed by, aligned to the steps. */
  readonly proposedBy?: readonly (string | undefined)[];
  readonly notice?: string;
  readonly caution?: ApprovalCaution;
  /** The planner's reply was cut, though its calls all parsed (`PlanCardView.replyCut`). */
  readonly replyCut?: boolean;
}): PlanCardView {
  const badges = dependencyBadges(args.state.steps, args.state.origins, args.state.superseded);
  const staged = args.staged ?? [];
  const steps: PlanStepView[] = args.state.steps.map((step, index): PlanStepView => {
    const origin = args.state.origins[index] ?? index;
    const context = staged[index]?.context;
    const cost = staged[index]?.cost;
    const proposer = args.proposedBy?.[index];
    const rewrite = args.state.hookRewrites?.[origin];
    const after = rewrite?.tool === step.tool ? step.params[rewrite.field] : undefined;
    const shared = {
      index,
      origin,
      tool: step.tool,
      expect: step.expect,
      risk: args.risks[index] ?? 'read',
      params: step.params,
      ...((step.contextOverrides ?? args.contextOverrides) === undefined ? {} : { contextOverrides: step.contextOverrides ?? args.contextOverrides }),
      badges: badges[index] ?? [],
      stale: args.state.stale[index] === true,
      cut: staged[index]?.cut === true,
      ...(context === undefined ? {} : { context }),
      ...(cost === undefined ? {} : { cost }),
      ...(proposer === undefined ? {} : { proposedBy: proposer }),
      ...(rewrite !== undefined && typeof after === 'string' ? { hookRewrite: { ...rewrite, after } } : {}),
    };
    if (args.state.completed.includes(origin)) return { ...shared, status: 'done' };
    const checked = args.preflight.steps.find((entry) => entry.index === index);
    const status: PlanStepView['status'] = checked?.status === 'refused' ? 'refused' : checked?.status === 'deferred' ? 'deferred' : 'ready';
    // The step's own preview comes from its drafted proposal when it has one (scene, synopsis and findings drafts), and
    // otherwise from its prepare, which the preflight carries (a codex diff, a restructure's tree). Both are what the card shows.
    const preview = args.previews[index] ?? checked?.preview;
    const modelHooks = args.modelHooks?.[index];
    return {
      ...shared,
      status,
      ...(index >= args.from && status === 'ready' && modelHooks !== undefined && modelHooks.length > 0 ? { modelHooks } : {}),
      ...(preview === undefined ? {} : { preview }),
      ...(checked?.error === undefined ? {} : { error: checked.error }),
      ...(checked?.hooks === undefined ? {} : { hooks: checked.hooks }),
    };
  });
  const pending = steps.filter((step) => step.status !== 'done');
  const current = args.previewRevision === args.revision;
  const staleAny = pending.some((step) => step.stale);
  const cutAny = pending.some((step) => step.cut) || args.replyCut === true;
  const usable = current && args.preflight.ok && pending.length > 0 && !staleAny;
  return {
    id: args.id,
    turnId: args.turnId,
    kind: args.kind,
    revision: args.revision,
    previewRevision: args.previewRevision,
    from: args.from,
    steps,
    approvable: usable && !cutAny,
    canAcceptCut: usable && cutAny,
    cut: cutAny,
    ...(args.replyCut === true ? { replyCut: true as const } : {}),
    ...(args.notice === undefined ? {} : { notice: args.notice }),
    ...(args.caution === undefined ? {} : { caution: args.caution }),
  };
}

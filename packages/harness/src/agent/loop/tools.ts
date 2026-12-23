/** tools — tool lookups, risk and listing helpers the loop phases share: loaded external tools, refusal hints and what the planner may see. Linked onto the loop context by `loop.ts`. */

import { type CommandError } from '@caotang/bus';
import { refusal } from '../../errors.js';
import { askBackFor, type AskBack, type PlanPreflight, type PlanStep } from '../../plan.js';
import type { Harness, RuleCheck, ToolListing } from '../../runtime.js';
import type { SourcedRule } from '../../rules.js';
import type { ToolValue } from '../../types.js';
import { canonicalJson } from '../../util.js';
import { type EditableSteps } from '../cards.js';
import { type TaintRef } from '@caotang/mcp-client';
import { sourceName, type OutsideOf } from '../untrusted.js';
import type { Turn } from './types.js';
import type { LoopContext } from './context.js';
export function toolStep({ tool, params, expect }: PlanStep): PlanStep {
  return { tool, params, expect };
}

export interface ToolsApi {
  withLoadHint(tool: string, error: CommandError): CommandError;
  loadedExternal(tool: string): ReturnType<Harness['loadedExternalTools']>[number] | undefined;
  outsideOf: OutsideOf;
  failedSources(tool: string): readonly TaintRef[];
  awaited(tool: string): boolean;
  planRunPrefix(editable: EditableSteps, from: number, prefix: string, index: number): string;
  riskOf(tool: string): string;
  recordStep(turn: Turn, stepId: string, callId: string): void;
  refusedAskBack(preflight: PlanPreflight): AskBack;
  bodyOf(value: ToolValue): unknown;
  externalRefusal(tool: string): string | undefined;
  ruleOf(step: PlanStep, turnId: string): RuleCheck;
  asksWriter(step: PlanStep, turnId: string): boolean;
  automaticRuleValid(turn: Turn, step: PlanStep, rule: SourcedRule): boolean;
  plannerListings(): readonly ToolListing[];
}

export function createTools(ctx: LoopContext): ToolsApi {
  const { harness, loadEvery, policyOf, stepCalls } = ctx;

  /**
   * A refusal's hint for a deferred native row the turn has not loaded: its params failed against a schema the model has not
   * seen, so the hint names the search that loads them. Deferral is context, not trust — the step was preflighted, not refused
   * for being unloaded (agent-harness §3).
   */
  const withLoadHint = (tool: string, error: CommandError): CommandError => {
    if (error.code !== 'invalid-params' || loadEvery()) return error;
    const deferred = harness.tools().some((listing) => listing.name === tool && listing.load === 'deferred');
    if (!deferred || harness.loadedNativeTools().some((listing) => listing.name === tool)) return error;
    const earlier = error.correctiveHint?.trim() ?? '';
    const ended = earlier === '' || earlier.endsWith('.') ? earlier : `${earlier}.`;
    // The appended sentence is model-facing and has no template of its own, so the old hint's
    // reference no longer matches the English. Drop it: a card that ever shows this refusal reads the
    // English hint instead of a stale translation (i18n.md §6.3).
    return {
      ...error,
      correctiveHint: `${ended}${ended === '' ? '' : ' '}Call tool.search with '${tool}' to load its parameters.`,
      correctiveHintRef: undefined,
    };
  };

  /** The external tool a name is, when the turn has loaded it (extensibility §5). Undefined for a native name. */
  const loadedExternal = (tool: string) => harness.loadedExternalTools().find((candidate) => candidate.qualifiedName === tool);

  /** Where a loaded external tool's text comes from, for the model-facing copy of its errors (`modelResult`). */
  const outsideOf: OutsideOf = (tool) => {
    const external = loadedExternal(tool);
    return external === undefined ? undefined : { serverName: external.serverName, toolName: external.toolName };
  };

  /** What a failed step takes into the turn from outside: a loaded external tool's error quotes the server. */
  const failedSources = (tool: string): readonly TaintRef[] => {
    const from = outsideOf(tool);
    return from === undefined ? [] : [{ serverName: from.serverName, label: sourceName(from.serverName, from.toolName) }];
  };

  /**
   * A step the loop awaits instead of running inside an approved plan: a loaded external tool (extensibility §6), or a native
   * tool that awaits a model (coherence.md §7 tool 16, `ToolListing.async`). Both run after their card is approved.
   */
  const awaited = (tool: string): boolean => loadedExternal(tool) !== undefined || harness.tools().some((listing) => listing.name === tool && listing.async);

  const planRunPrefix = (editable: EditableSteps, from: number, prefix: string, index: number): string => {
    if (!editable.steps.some((step) => awaited(step.tool))) return prefix;
    let start = index;
    while (start > from && !awaited((editable.steps[start - 1] as PlanStep).tool)) start -= 1;
    return `${prefix}.s${start}`;
  };

  /**
   * A tool's risk, as the gate and the card read it: a native tool's registry row, or for a loaded external tool its
   * effective risk, where a read the writer trusts runs without asking and anything else asks first (extensibility §4).
   */
  const riskOf = (tool: string): string => {
    const native = harness.tools().find((listing: ToolListing) => listing.name === tool);
    if (native !== undefined) return native.risk;
    const external = loadedExternal(tool);
    if (external !== undefined) return external.effectiveRisk === 'read-auto' ? 'read' : 'write-confirm';
    return 'unknown';
  };

  /** Records the call id a step's commands were dispatched under (`restoreStep`). Only ids this harness built reach it, never model or server text. */
  const recordStep = (turn: Turn, stepId: string, callId: string): void => {
    const calls = stepCalls.get(turn.id) ?? [];
    calls.push({ stepId, callId });
    stepCalls.set(turn.id, calls);
  };

  /**
   * The ask-back of a plan the harness refused when it came to run it. A hook that blocked a step says so in its own words; any other
   * refusal is the generic one, since the card the writer approved no longer matches the project.
   */
  const refusedAskBack = (preflight: PlanPreflight): AskBack => {
    const error = preflight.steps.find((entry) => entry.status === 'refused')?.error;
    return askBackFor(
      error?.details?.['askBackCode'] === 'hook_blocked'
        ? error
        : refusal('invalid-params', 'the plan was refused before anything ran', { correctiveHint: 'correct the refused steps and resend the plan' }),
    );
  };

  /** A result as the model is handed it: its data, and the notes the writer's hooks added, which `modelResult` puts in envelopes (hooks.md §4). */
  const bodyOf = (value: ToolValue): unknown => (value.hookNotes === undefined ? value.data : { ...value.data, hookNotes: value.hookNotes });


  /**
   * The refusal the model gets for an external step the turn has not loaded: a qualified name needs tool.search first (§5),
   * and nothing runs for it. A loaded external tool is staged like any other step. A read runs in the reply's order, and a
   * write asks the writer on a one-step confirm card of its own (extensibility §4 rule 2), so a reply may mix native and
   * external steps. Undefined for a step the agent may stage.
   */
  const externalRefusal = (tool: string): string | undefined => {
    if (loadedExternal(tool) !== undefined) return undefined;
    if (tool.startsWith('mcp__')) return `"${tool}" is not an external tool loaded this turn. Nothing was run. Call tool.search first, then call the tool by the qualified name it returns.`;
    return undefined;
  };

  /** What the writer's agent rules say about a step (agent-harness §4, "Rules"): a refusal, or a rule that asks for the writer's card. */
  const ruleOf = (step: PlanStep, turnId: string): RuleCheck => {
    const external = loadedExternal(step.tool);
    return harness.ruleCheck(step.tool, step.params, external === undefined ? undefined : { writes: external.effectiveRisk !== 'read-auto' }, turnId);
  };

  /** A rule makes this step the writer's call: it is never approved by a mode, and a single write-auto step shows a card. */
  const asksWriter = (step: PlanStep, turnId: string): boolean => ruleOf(step, turnId).ask !== undefined;

  const automaticRuleValid = (turn: Turn, step: PlanStep, rule: SourcedRule): boolean =>
    canonicalJson(ruleOf(step, turn.id).allow ?? null) === canonicalJson(rule) && policyOf(turn).approves({ tools: [step.tool], external: false, allowedTools: [step.tool] });


  function plannerListings(): readonly ToolListing[] {
    const references = harness.loadedNativeTools().some((tool) => tool.name === 'skill.read');
    return harness.tools().filter((tool) => tool.name !== 'skill.read' || references);
  }

  return { withLoadHint, loadedExternal, outsideOf, failedSources, awaited, planRunPrefix, riskOf, recordStep, refusedAskBack, bodyOf, externalRefusal, ruleOf, asksWriter, automaticRuleValid, plannerListings };
}

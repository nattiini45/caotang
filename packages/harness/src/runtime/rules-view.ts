/**
 * The agent rules (agent-harness §4) as one harness reads them: the rule set read at each call, what a read-deny withholds from a
 * tool, and the verdict and refusal for a call. A provider that throws is rules that could not be read.
 */

import type { CommandError } from '@caotang/bus';
import type { ProjectState } from '@caotang/store';

import { mirroredToolNames, type ToolMetadata } from '../metadata.js';
import {
  NO_RULES,
  NO_VERDICT,
  askRefusal,
  evaluateRules,
  memoryReadPolicy,
  ruleRefusal,
  withheldAnywhere,
  withheldNodes,
  type CallTargets,
  type RuleSet,
  type RuleVerdict,
  type RulesProvider,
} from '../rules.js';
import type { CallParams, TurnContext } from '../types.js';
import { approved } from './gate.js';
import { defined } from '../util.js';

const NO_WITHHELD: ReadonlySet<string> = new Set();
const NO_TARGETS: CallTargets = Object.freeze({ reads: [], writes: [] });

export interface RulesView {
  readonly current: () => RuleSet;
  /** The binder nodes a read-deny keeps from what `tool` reads. */
  readonly withheldFor: (tool: string) => ReadonlySet<string>;
  /** The binder nodes a read-deny keeps from any tool. */
  readonly withheldAnywhere: () => ReadonlySet<string>;
  readonly readPolicy: () => string | undefined;
  /** The nodes a call names, or undefined when they cannot be worked out (and a scoped rule then fails closed). */
  readonly targetsOf: (meta: ToolMetadata, params: CallParams) => CallTargets | undefined;
  /** The verdict of the rules for a native tool call, and the call's targets (which name the operation of a compound call). */
  readonly verdictFor: (meta: ToolMetadata, params: CallParams) => { readonly verdict: RuleVerdict; readonly targets?: CallTargets };
  /** The refusal a deny gives a native call, naming the operation of a compound call that it touches. */
  readonly denial: (meta: ToolMetadata, params: CallParams, tool?: string) => CommandError | undefined;
  /**
   * The refusal the rules give a native call, or undefined. A deny always refuses. An ask refuses a call that carries no confirmation:
   * the writer's one-step card or an approved plan is what answers it, and an external caller holds neither.
   */
  readonly refusalFor: (meta: ToolMetadata, params: CallParams, turn?: TurnContext) => CommandError | undefined;
  /**
   * The verdict for a loaded external tool, by its qualified name. Its nodes are unknown, so a scoped deny fails closed. With no rules
   * (and rules that could be read) there is none.
   */
  readonly externalVerdict: (tool: string, writes: boolean) => RuleVerdict;
}

export function createRulesView(state: ProjectState, provider: RulesProvider | undefined, metadataOf: (tool: string) => ToolMetadata | undefined): RulesView {
  const current = (): RuleSet => {
    if (provider === undefined) return NO_RULES;
    try {
      return provider();
    } catch {
      return { rules: [], unreadable: true };
    }
  };
  const none = (set: RuleSet): boolean => set.rules.length === 0 && set.unreadable !== true;

  const withheldFor = (tool: string): ReadonlySet<string> => {
    const set = current();
    if (set.rules.length === 0) return NO_WITHHELD;
    if (tool === 'text.search') return withheldAnywhere(set, state);
    const own = withheldNodes(set, state, tool);
    // A row that stands for in-app tools keeps from its prompt what a read-deny keeps from those tools' (metadata `mirrors`).
    const mirrored = metadataOf(tool);
    if (mirrored === undefined) return own;
    return new Set([...own, ...mirroredToolNames(mirrored).flatMap((name) => [...withheldNodes(set, state, name)])]);
  };

  const targetsOf = (meta: ToolMetadata, params: CallParams): CallTargets | undefined => {
    if (meta.targets === 'project') return NO_TARGETS;
    const targets = meta.targets(params, state, withheldFor(meta.name));
    if (!targets.ok) return undefined;
    if (meta.name !== 'text.search') return targets.value;
    const excluded = withheldFor(meta.name);
    return { ...targets.value, reads: targets.value.reads.filter((id) => !excluded.has(id)) };
  };

  const verdictFor: RulesView['verdictFor'] = (meta, params) => {
    const set = current();
    if (none(set)) return { verdict: NO_VERDICT };
    const targets = targetsOf(meta, params);
    const writes = meta.risk !== 'read' && meta.risk !== 'meta';
    let verdict = evaluateRules(set, { tool: meta.name, external: false, writes }, targets, state);
    // A deny on a tool a row stands for denies the row (metadata `mirrors`): a rule written for scene.draft holds for scene.apply.
    if (verdict.effect !== 'deny') {
      for (const name of mirroredToolNames(meta)) {
        const mirrored = evaluateRules(set, { tool: name, external: false, writes }, targets, state);
        if (mirrored.effect === 'deny') {
          verdict = mirrored;
          break;
        }
      }
    }
    return { verdict, ...defined({ targets }) };
  };

  const denialOf = ({ verdict, targets }: ReturnType<RulesView['verdictFor']>, tool: string): CommandError | undefined =>
    verdict.effect === 'deny' ? ruleRefusal(verdict, tool, state, targets?.opOf?.[verdict.target]) : undefined;

  return {
    current,
    withheldFor,
    withheldAnywhere: () => {
      const set = current();
      return set.rules.length === 0 ? NO_WITHHELD : withheldAnywhere(set, state);
    },
    readPolicy: () => memoryReadPolicy(current(), state),
    targetsOf,
    verdictFor,
    denial: (meta, params, tool = meta.name) => denialOf(verdictFor(meta, params), tool),
    refusalFor: (meta, params, turn) => {
      const ruled = verdictFor(meta, params);
      if (ruled.verdict.effect === 'ask' && turn !== undefined && !approved(turn)) return askRefusal(ruled.verdict, meta.name);
      return denialOf(ruled, meta.name);
    },
    externalVerdict: (tool, writes) => {
      const set = current();
      return none(set) ? NO_VERDICT : evaluateRules(set, { tool, external: true, writes }, undefined, state);
    },
  };
}

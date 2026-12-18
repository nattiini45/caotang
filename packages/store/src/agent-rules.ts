/**
 * Agent rules as data — [agent-harness.md §4](../../../docs/architecture/agent-harness.md), stored under `agent.rules` in
 * `caotang.json` ([project-format.md §2](../../../docs/architecture/project-format.md)) and in the app's settings.
 *
 * Deny refuses a call and ask forces a card. Allow is read only from trusted Settings storage; a project file
 * can only restrict the agent and never grant it power. The evaluation is the harness's (`rules.ts`); this module
 * owns the shape and the tolerant read, so the manifest loader and the app's settings read one definition.
 */

import { isRecord } from '@caotang/ids';

export const RULE_EFFECTS = ['deny', 'ask', 'allow'] as const;
export type RuleEffect = (typeof RULE_EFFECTS)[number];

export const RULE_ACCESSES = ['read', 'write', 'any'] as const;
export type RuleAccess = (typeof RULE_ACCESSES)[number];

/** A binder node and everything under it (the stored form, stable across renames), or a title path for a hand-edited file. */
export type RuleScope = { readonly subtree: string } | { readonly path: string };

export interface PermissionRule {
  readonly effect: RuleEffect;
  /** A registry name or a qualified external name; `*` matches any run of characters (`codex.*`, `mcp__notion__*`, `*`). */
  readonly tool: string;
  /** Absent means the whole project. */
  readonly scope?: RuleScope;
  /** Absent means `any`. */
  readonly access?: RuleAccess;
  /** Shown on refusals and in Settings. */
  readonly note?: string;
}

export const RULES_MAX = 200;
export const RULE_TOOL_MAX = 200;
export const RULE_NOTE_MAX = 200;
export const RULE_SCOPE_MAX = 400;

export interface ParsedRules {
  readonly rules: readonly PermissionRule[];
  /** One sentence per rule or field that was dropped, naming where, for the load notice and the Settings list. */
  readonly warnings: readonly string[];
  /**
   * How many rules were dropped that would have restricted the agent: everything dropped except an `allow` (which has no effect by
   * design). A host that cannot show the writer a warning treats a list with any lost rule as unreadable and fails closed.
   */
  readonly lost: number;
}

export interface ParseRulesOptions {
  /** Where the list sits, for the warnings: `agent.rules` in the manifest. */
  readonly at?: string;
  /** Tool-level rules only (the app's settings): a rule with a scope is dropped, since a node id means nothing across projects. */
  readonly toolOnly?: boolean;
  readonly trustedSettings?: boolean;
}

function scopeOf(raw: unknown): RuleScope | undefined {
  if (!isRecord(raw)) return undefined;
  const { subtree, path } = raw;
  if (typeof subtree === 'string' && subtree.trim() !== '' && subtree.length <= RULE_SCOPE_MAX && path === undefined) return { subtree: subtree.trim() };
  if (typeof path === 'string' && path.trim() !== '' && path.length <= RULE_SCOPE_MAX && subtree === undefined) return { path: path.trim() };
  return undefined;
}

/** What a rule's fields are checked for, in order, with the words that drop it: the first failing check names the rule's problem. */
const RULE_CHECKS: ReadonlyArray<readonly [(item: Record<string, unknown>, scope: RuleScope | undefined, options: ParseRulesOptions) => boolean, string]> = [
  [({ effect }) => typeof effect === 'string' && (RULE_EFFECTS as readonly string[]).includes(effect), 'expected an effect of deny, ask or allow; dropped'],
  [({ tool }) => typeof tool === 'string' && tool.trim() !== '' && tool.length <= RULE_TOOL_MAX, 'expected a tool name or pattern; dropped'],
  [({ access }) => access === undefined || (typeof access === 'string' && (RULE_ACCESSES as readonly string[]).includes(access)), 'expected an access of read, write or any; dropped'],
  [(item, scope) => item['scope'] === undefined || scope !== undefined, 'expected a scope of one subtree id or one title path; dropped'],
  [
    (_, scope, options) => scope === undefined || options.toolOnly !== true,
    "rules in the app's settings apply to tools only, since a binder id belongs to one project; dropped. Use the binder menu to restrict a folder",
  ],
];

/**
 * Reads a list of rules, tolerantly: a rule that cannot be read is dropped with a warning and never blocks a load. A dropped
 * rule is a restriction lost, so each warning says which rule it was. An `allow` rule is dropped unless the caller reads trusted Settings storage.
 */
export function parseRules(raw: unknown, options: ParseRulesOptions = {}): ParsedRules {
  const at = options.at ?? 'rules';
  const warnings: string[] = [];
  if (raw === undefined) return { rules: [], warnings, lost: 0 };
  if (!Array.isArray(raw)) return { rules: [], warnings: [`${at}: expected a list of rules; dropped`], lost: 1 };
  const rules: PermissionRule[] = [];
  let lost = 0;
  for (const [index, item] of raw.entries()) {
    const where = `${at}[${index}]`;
    if (rules.length >= RULES_MAX) {
      warnings.push(`${where}: more than ${RULES_MAX} rules; the rest are dropped`);
      lost += raw.length - index;
      break;
    }
    if (!isRecord(item)) {
      warnings.push(`${where}: not a rule; dropped`);
      lost += 1;
      continue;
    }
    const { effect, tool, access } = item;
    if (effect === 'allow' && options.trustedSettings !== true) {
      warnings.push(`${where}: only rules authored in Settings may allow automatic approval; this rule has no effect and was dropped`);
      continue;
    }
    const scope = item['scope'] === undefined ? undefined : scopeOf(item['scope']);
    const problem = RULE_CHECKS.find(([holds]) => !holds(item, scope, options))?.[1];
    if (problem !== undefined) {
      warnings.push(`${where}: ${problem}`);
      lost += 1;
      continue;
    }
    const note = item['note'];
    const kept = typeof note === 'string' && note.trim() !== '' ? note.trim().slice(0, RULE_NOTE_MAX) : undefined;
    if (note !== undefined && typeof note !== 'string') warnings.push(`${where}.note: expected text; dropped, and the rule is kept`);
    rules.push({
      effect: effect as RuleEffect,
      tool: (tool as string).trim(),
      ...(scope === undefined ? {} : { scope }),
      ...(access === undefined ? {} : { access: access as RuleAccess }),
      ...(kept === undefined ? {} : { note: kept }),
    });
  }
  if (lost > 0 && rules.some((rule) => rule.effect === 'allow')) {
    warnings.push(`${at}: automatic approval rules were dropped because restrictive rules could not be read; review the rules in Settings`);
    return { rules: rules.filter((rule) => rule.effect !== 'allow'), warnings, lost };
  }
  return { rules, warnings, lost };
}

/** Whether two rules say the same thing, so a UI does not write a rule twice. */
export function sameRule(a: PermissionRule, b: PermissionRule): boolean {
  const scopeKey = (rule: PermissionRule): string =>
    rule.scope === undefined ? '' : 'subtree' in rule.scope ? `s:${rule.scope.subtree}` : `p:${rule.scope.path}`;
  return a.effect === b.effect && a.tool === b.tool && scopeKey(a) === scopeKey(b) && (a.access ?? 'any') === (b.access ?? 'any');
}

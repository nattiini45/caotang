/**
 * Thinking/effort mapping — one place that turns a normalised `ThinkingLevel` into the
 * wire fields a route documents, per `EffortStyle`.
 *
 * The rule the whole file defends: **a level the model's capability row does not list
 * is never sent**. When `level` is absent or not in `caps.effortLevels` the body gets
 * nothing — the provider default stands. The UI only offers listed levels, so this
 * guard is the second line, not the first. A row's `defaultEffort` stands in when no
 * level is asked for.
 *
 * `thinking: 'off'` means "turn thinking off", which some models cannot do. Where the
 * row lists 'off' the style's off-value is sent; where it does not, the row's
 * `defaultEffort` is sent, and without one nothing is sent.
 */

import type { ModelCaps, ThinkingLevel } from '../types.js';
import type { EffortStyle } from './types.js';

/** The thinking tokens each level stands for: the budget a budget-style route is sent, and the nominal share an estimate adds. */
const BUDGETS: Record<Exclude<ThinkingLevel, 'off'>, number> = {
  low: 1_024,
  medium: 4_096,
  high: 16_384,
  xhigh: 24_576,
  max: 32_768,
};

/** Anthropic's smallest thinking budget; the other budget routes are held to it too. */
const MIN_BUDGET = 1_024;

/**
 * The output cap a thinking call on an effort route (no budget) gets when nobody set one: the reasoning shares `max_tokens`
 * with the answer, and the 4,096 default left DeepSeek v4-pro under 500 tokens for a scene. Held to the model's maximum.
 */
const THINKING_OUTPUT_FLOOR = 16_384;

/** What a call is actually sent: the output cap, and the thinking level and budget that fit under it. */
export interface EffectiveOutput {
  /** The max_tokens actually sent. */
  readonly maxTokens: number;
  /** The thinking level actually sent: listed on the row, and mapped from `reasoningBudget` when no level was asked for. */
  readonly level?: ThinkingLevel;
  /** The thinking budget actually sent, when the style takes one. Always below `maxTokens`. */
  readonly budget?: number;
}

/** The level sent when none is asked for: the row's `defaultEffort`, while the row still lists it. */
export function unaskedEffort(caps: ModelCaps): ThinkingLevel | undefined {
  return caps.defaultEffort !== undefined && caps.effortLevels?.includes(caps.defaultEffort) === true ? caps.defaultEffort : undefined;
}

/** The nominal thinking tokens of an on-level; the plan card's estimate reads it for routes that take no budget. */
export function nominalThinkingTokens(level: ThinkingLevel): number {
  return level === 'off' ? 0 : BUDGETS[level];
}

/**
 * The listed on-level whose nominal budget is nearest `budget`; the lower level on a tie. A fixed table, so a budget
 * maps to the same level on every route that lists it. Undefined when the row lists no on-level.
 */
export function levelForBudget(budget: number, levels: readonly ThinkingLevel[]): ThinkingLevel | undefined {
  let best: Exclude<ThinkingLevel, 'off'> | undefined;
  for (const level of levels) {
    if (level === 'off') continue;
    if (best === undefined) best = level;
    else {
      const here = Math.abs(BUDGETS[level] - budget);
      const there = Math.abs(BUDGETS[best] - budget);
      if (here < there || (here === there && BUDGETS[level] < BUDGETS[best])) best = level;
    }
  }
  return best;
}

/** Whether the route takes the thinking level as a token budget that counts against the output cap. */
function takesBudget(style: string | undefined, caps: ModelCaps): boolean {
  return style === 'enable_thinking+budget' || (style === 'anthropic' && caps.thinkingShape !== 'adaptive');
}

/**
 * Settles one call's output cap and thinking before any adapter builds a body. A level the row does not list is dropped,
 * and a `reasoningBudget` stands in for a missing level. On a budget route the cap is raised to the budget plus the
 * caller's own cap (the room left for the answer), held to the model's documented maximum; when that clamp would leave the
 * budget at or above the cap, or the answer short of room, the budget is lowered (never below the minimum) rather than sent
 * into a 400. If even the minimum does not fit, thinking is left off. `off` keeps the cap as it is. On an effort route (no
 * budget) a call that thinks, at a level or at the provider's default, is lifted to {@link THINKING_OUTPUT_FLOOR} (never above
 * the model's maximum) when the cap is only the default (`capIsDefault`); a cap the profile or request set is kept.
 */
export function effectiveOutput(input: {
  readonly cap: number;
  readonly level?: ThinkingLevel;
  readonly budget?: number;
  readonly caps: ModelCaps;
  readonly modelMaxOutput?: number;
  /** The effort style when the route supplies one the row does not state (a Messages route is 'anthropic'). */
  readonly style?: string;
  /** The cap is the gateway's default, set by neither the profile nor the request, so a thinking call may raise it. */
  readonly capIsDefault?: boolean;
}): EffectiveOutput {
  const { cap, caps } = input;
  const levels = caps.effortLevels ?? [];
  const fallback = unaskedEffort(caps);
  const off = input.level === 'off';
  if (off && levels.includes('off')) return { maxTokens: cap, level: 'off' };
  if (off && fallback === undefined) return { maxTokens: cap };
  const asked = !off && input.budget !== undefined && Number.isFinite(input.budget) && input.budget > 0 ? Math.floor(input.budget) : undefined;
  const level = !off && input.level !== undefined && levels.includes(input.level) ? input.level : asked === undefined ? fallback : levelForBudget(asked, levels);
  const style = input.style ?? caps.effortStyle;
  if (!takesBudget(style, caps)) {
    // Room for the reasoning: the provider's default thinks too wherever the row offers an on-level.
    const thinks = level === undefined ? levels.some((l) => l !== 'off') : level !== 'off';
    const lifted = input.capIsDefault === true && thinks && cap > 0 ? Math.max(cap, Math.min(THINKING_OUTPUT_FLOOR, input.modelMaxOutput ?? THINKING_OUTPUT_FLOOR)) : cap;
    return level === undefined || level === 'off' ? { maxTokens: lifted } : { maxTokens: lifted, level };
  }
  if (level === undefined || level === 'off') return { maxTokens: cap };

  let budget = Math.max(MIN_BUDGET, asked ?? BUDGETS[level]);
  // A cap of 0 is "send none": there is no limit for the budget to exceed.
  if (cap <= 0) return { maxTokens: cap, level, budget };
  let maxTokens = cap + budget;
  if (input.modelMaxOutput !== undefined) maxTokens = Math.max(cap, Math.min(maxTokens, input.modelMaxOutput));
  // The clamp ate into the answer's room: keep at least the smaller of the caller's cap and half the ceiling for the answer.
  if (maxTokens < cap + budget) budget = Math.max(MIN_BUDGET, Math.min(budget, maxTokens - Math.min(cap, Math.floor(maxTokens / 2))));
  if (budget >= maxTokens) return { maxTokens: cap };
  return { maxTokens, level, budget };
}

/** The row's own wire value for a level (`effortWire`), when it names a non-empty one. */
function rowWire(level: ThinkingLevel, caps: ModelCaps): string | undefined {
  const own = caps.effortWire?.[level];
  return own === undefined || own === '' ? undefined : own;
}

/**
 * The wire value of a level on the `reasoning_effort` family: the row's own value when it names one, else the family's
 * default, which tops out at 'high' and calls off 'none'.
 */
function wireLevel(level: ThinkingLevel, caps: ModelCaps): string {
  return rowWire(level, caps) ?? (level === 'max' || level === 'xhigh' ? 'high' : level === 'off' ? 'none' : level);
}

/** What one effort style is on the wire. */
interface EffortStyleSpec {
  /**
   * The request fields the style writes. A deny naming one takes the whole thinking control off (provider-gateway §2, "Request
   * parameters"): `withParams` stops offering the levels, and `applyEffort` sends none of it.
   */
  readonly fields: readonly string[];
  /** The value a level goes out as: the effort string, the `thinking.type`, the budget, or the toggle. */
  value(level: ThinkingLevel, caps: ModelCaps): string;
  /** The fields a level adds to a body; absent for 'anthropic', whose pair the Messages adapter maps itself. */
  body?(level: ThinkingLevel, caps: ModelCaps, budget: number | undefined): Record<string, unknown>;
}

/** 'enabled' unless the row names its own on-value (MiniMax M3: `{ high: 'adaptive' }`); 'disabled' for off. */
const thinkingType = (level: ThinkingLevel, caps: ModelCaps): string => (level === 'off' ? 'disabled' : rowWire(level, caps) ?? 'enabled');

/** Every effort style, by the name a capability row gives it. */
const STYLES: Readonly<Record<string, EffortStyleSpec>> = {
  reasoning_effort: {
    fields: ['reasoning_effort'],
    value: wireLevel,
    body: (level, caps) => ({ reasoning_effort: wireLevel(level, caps) }),
  },
  'reasoning.effort': {
    fields: ['reasoning'],
    value: wireLevel,
    body: (level, caps) => ({ reasoning: { effort: wireLevel(level, caps) } }),
  },
  'thinking.type': {
    fields: ['thinking'],
    value: thinkingType,
    body: (level, caps) => ({ thinking: { type: thinkingType(level, caps) } }),
  },
  'thinking.type+effort': {
    fields: ['thinking', 'reasoning_effort'],
    value: (level, caps) => (level === 'off' ? 'disabled' : wireLevel(level, caps)),
    body: (level, caps) =>
      level === 'off' ? { thinking: { type: 'disabled' } } : { thinking: { type: 'enabled' }, reasoning_effort: wireLevel(level, caps) },
  },
  'enable_thinking+budget': {
    fields: ['enable_thinking', 'thinking_budget'],
    value: (level) => (level === 'off' ? 'false' : String(BUDGETS[level])),
    body: (level, _caps, budget) => (level === 'off' ? { enable_thinking: false } : { enable_thinking: true, thinking_budget: budget ?? BUDGETS[level] }),
  },
  'reasoning.enabled': {
    fields: ['reasoning'],
    value: (level) => (level === 'off' ? 'false' : 'true'),
    body: (level) => ({ reasoning: { enabled: level !== 'off' } }),
  },
  // The Messages pair `thinking` + `output_config.effort`: the effort, and thinking disabled for off.
  anthropic: {
    fields: ['thinking', 'output_config'],
    value: (level, caps) => (level === 'off' ? 'disabled' : rowWire(level, caps) ?? level),
  },
};

/** The request fields each effort style writes ({@link EffortStyleSpec.fields}). */
export const EFFORT_FIELDS: Readonly<Record<string, readonly string[]>> = Object.fromEntries(
  Object.entries(STYLES).map(([style, spec]) => [style, spec.fields]),
);

/** A style's spec, never one inherited from `Object.prototype`. */
function styleOf(style: string | undefined): EffortStyleSpec | undefined {
  return style !== undefined && Object.hasOwn(STYLES, style) ? STYLES[style] : undefined;
}

/**
 * The value `level` goes out as under `style`, as {@link applyEffort} writes it; a style the table does not name reads as
 * 'anthropic'. The provider form's "Sent as" line reads this, so it never disagrees with the body.
 */
export function effortWireValue(level: ThinkingLevel, caps: ModelCaps, style: string | undefined = caps.effortStyle): string {
  return (styleOf(style) ?? (STYLES.anthropic as EffortStyleSpec)).value(level, caps);
}

/**
 * Writes the effort fields for `level` onto `body`, in the shape `style` documents.
 * Mutates `body`; a no-op when the level is not offered or the style is 'anthropic'
 * (the Messages adapter maps its own `thinking`/`output_config` pair). `budget` is the
 * settled token budget from {@link effectiveOutput}, used by the styles that take one.
 */
export function applyEffort(
  body: Record<string, unknown>,
  style: EffortStyle | string | undefined,
  level: ThinkingLevel | undefined,
  caps: ModelCaps,
  budget?: number,
): void {
  const spec = styleOf(style);
  if (level === undefined || spec?.body === undefined) return;
  const levels = caps.effortLevels;
  if (levels === undefined || levels.length === 0 || !levels.includes(level)) return;
  // A deny naming a field this style writes takes the whole control off: nothing of it is sent.
  if (spec.fields.some((field) => caps.denylist?.includes(field) === true)) return;
  Object.assign(body, spec.body(level, caps, budget));
}

/**
 * The context budgets (context-assembly §3, ui-modules §5.1): the record as it loads with the total and each layer's cap
 * clamped into range, the assembler's config for the settings, and the Context section's warn line when the total is below
 * the layer caps together. Part of the settings model (settings.ts); the shapes live in model.ts.
 */
import { t } from '@lingui/core/macro';
import type { ContextConfig } from '@caotang/harness';
import { numberFormat } from '@caotang/i18n';
import { formatterLocale } from '../../i18n/format-locale.js';
import { clampInteger, recordOf } from './coerce.js';
import { CONTEXT_LAYER_MAX, CONTEXT_LAYER_MIN, CONTEXT_LAYERS, CONTEXT_TOTAL_MAX, CONTEXT_TOTAL_MIN, type ContextLayerId, type ContextSettings } from './model.js';

/* lingui-set comment="Interpolated values: caps, total" */

/** A budget as a whole number clamped into its range, or undefined when the stored value is not a number at all. */
function budgetOf(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return clampInteger(value, min, max, min);
}

/** The context record as it loads: the total and each layer's cap clamped into range, and a missing value left unset. */
export function normalizeContext(raw: unknown): ContextSettings {
  const source = recordOf(raw);
  const layers = recordOf(source['layerBudgets']);
  const total = budgetOf(source['totalBudgetTokens'], CONTEXT_TOTAL_MIN, CONTEXT_TOTAL_MAX);
  const layerBudgets: Partial<Record<ContextLayerId, number>> = {};
  for (const id of CONTEXT_LAYERS) {
    const value = budgetOf(layers[id], CONTEXT_LAYER_MIN, CONTEXT_LAYER_MAX);
    if (value !== undefined) layerBudgets[id] = value;
  }
  return { ...(total === undefined ? {} : { totalBudgetTokens: total }), layerBudgets };
}

/** The assembler's config for these settings: the total and the layer caps the writer set. An unset value keeps the spec's default. */
export function contextConfigOf(context: ContextSettings): ContextConfig {
  return {
    ...(context.totalBudgetTokens === undefined ? {} : { contextBudget: context.totalBudgetTokens }),
    ...(Object.keys(context.layerBudgets).length === 0 ? {} : { layerBudgets: { ...context.layerBudgets } }),
  };
}

/**
 * The Context section's warn line (ui-modules §5.2): when the total is below the layer caps the writer set, together, the total
 * cuts a layer before that layer reaches its own cap. Undefined when no total is set, or the total covers the caps. The two
 * figures are grouped in the formatter locale (i18n.md §4.2).
 */
export function contextWarningOf(context: ContextSettings, locale: string = formatterLocale()): string | undefined {
  if (context.totalBudgetTokens === undefined) return undefined;
  const caps = Object.values(context.layerBudgets).reduce<number>((sum, value) => sum + (value ?? 0), 0);
  if (caps === 0 || context.totalBudgetTokens >= caps) return undefined;
  const count = numberFormat(locale);
  return t`The total (${{ total: count.format(context.totalBudgetTokens) }} tokens) is below the layer caps together (${{ caps: count.format(caps) }} tokens), so a layer can be cut before it reaches its own cap.`;
}

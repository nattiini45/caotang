/**
 * The cost estimate a plan card shows (context-assembly §5, provider-gateway §6): a dollar amount with four decimals under a
 * dollar and two above it, one step's cost line, and the whole plan's sum. Part of the plan-preview model (plan-preview.ts).
 */
import { t } from '@lingui/core/macro';
import { numberFormat } from '@caotang/i18n';
import { costLineRef } from '@caotang/harness';
import { formatterLocale } from '../../i18n/format-locale.js';
import { renderRef } from '../../i18n/render-ref.js';

/* lingui-set comment="Interpolated values: parent, title, amount" */

/**
 * A dollar amount for the card: four decimals under a dollar, where a single step's cost sits, two above it, and a floor word
 * for an amount too small to show.
 */
export function formatUsd(value: number, locale = formatterLocale()): string {
  const digits = value < 1 ? 4 : 2;
  const amount = numberFormat(locale, { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits }).format(Math.max(value, 0.0001));
  return value < 0.0001 ? t`under ${amount}` : amount;
}

/** The cost estimate of one step, as the card's line, or undefined when the profile has no price (provider-gateway §6). */
export function costLineOf(
  cost: { readonly promptUsd: number; readonly completionUsd: number; readonly totalUsd: number; readonly includesThinking?: true } | undefined,
): string | undefined {
  const ref = costLineRef(cost);
  return ref === undefined ? undefined : renderRef(ref);
}

/** The whole plan's estimate: the sum of the steps that carry a price, or undefined when none of them does. */
export function planCostOf(costs: readonly (number | undefined)[]): number | undefined {
  const priced = costs.filter((value): value is number => value !== undefined);
  return priced.length === 0 ? undefined : priced.reduce((sum, value) => sum + value, 0);
}

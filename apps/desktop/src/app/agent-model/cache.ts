/**
 * The prompt-cache sentences of a turn's report (agent-harness §5): the share of input served from the cache, then each planner
 * call that should have read it and did not, with the likely cause. Pure over the report; nothing for a provider that does not
 * cache.
 */
import { t } from '@lingui/core/macro';
import type { TurnReport } from '@caotang/harness';
import { formatCount } from '../../i18n/locale.js';

/* lingui-set comment="Agent status sentences. Interpolated values: progress, total and cached are counts, call is a call number, cause is a reason." */

/**
 * What a turn read from the provider's prompt cache, in sentences (agent-harness §5, "Prompt cache"): the share of input served
 * from the cache, then each planner call that should have read it and did not, with the likely cause. Nothing when no call of
 * the turn reported a cache breakdown, which is every provider that does not cache and every turn on the demo provider.
 */
export function promptCacheLines(report: Pick<TurnReport, 'cache'>): string[] {
  const cache = report.cache;
  if (cache === undefined) return [];
  const count = (n: number): string => formatCount(n);
  const lines = [
    cache.cachedPromptTokens > 0
      ? t`Prompt cache: ${{ cached: count(cache.cachedPromptTokens) }} of ${{ total: count(cache.promptTokens) }} input tokens were read from the provider's cache.`
      : t`Prompt cache: no input was read from the provider's cache this turn.`,
  ];
  for (const miss of cache.misses) lines.push(t`Call ${{ call: miss.call }} read nothing from the cache: ${{ cause: miss.cause }}.`);
  return lines;
}

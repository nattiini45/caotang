import { describe, expect, it } from 'vitest';

import { buildMarkdown, compareMetric, evaluateSurface, formatBudget } from '../perf/evaluate.mjs';

const budgets = {
  typingP95Ms: { max: 16, unit: 'ms' },
  typingP99Ms: { max: 33, unit: 'ms' },
  typingMaxTaskMs: { max: 50, unit: 'ms' },
  coldStartP50Ms: { max: 1500, unit: 'ms' },
  coldStartP95Ms: { max: 2000, unit: 'ms' },
  memoryAt10MinMb: { max: 450, unit: 'MB' },
  memoryGrowthPct: { max: 5, unit: '%', strict: true },
};
const rules = { regressionTolerance: 0.1, ceilingFactor: 1.5 };

describe('compareMetric', () => {
  it('passes a value inside its budget and close to main', () => {
    expect(compareMetric({ value: 8, base: 8.5, budget: budgets.typingP95Ms, ...rules })).toEqual({ status: 'within', deltaPct: (8 - 8.5) / 8.5 });
  });

  it('reports a regression only above the 10% tolerance, not at it', () => {
    expect(compareMetric({ value: 11, base: 10, budget: budgets.typingP95Ms, ...rules }).status).toBe('within');
    expect(compareMetric({ value: 11.01, base: 10, budget: budgets.typingP95Ms, ...rules }).status).toBe('regression');
  });

  it('accepts a decimal reading exactly at the 10% tolerance and fails one above it', () => {
    expect(compareMetric({ value: 1.1, base: 1.0, budget: budgets.typingP95Ms, ...rules }).status).toBe('within');
    expect(compareMetric({ value: 1.2, base: 1.0, budget: budgets.typingP95Ms, ...rules }).status).toBe('regression');
  });

  it('fails the 1.5x absolute ceiling with no base to compare against', () => {
    expect(compareMetric({ value: 25, base: null, budget: budgets.typingP95Ms, ...rules }).status).toBe('ceiling');
  });

  it('marks a value over its budget but within the ceiling as over, not failing', () => {
    expect(compareMetric({ value: 20, base: 19, budget: budgets.typingP95Ms, ...rules }).status).toBe('over');
  });

  it('treats the growth budget as strict: 4.9 passes, 5.0 is over, 7.6 is over the ceiling', () => {
    expect(compareMetric({ value: 4.9, base: null, budget: budgets.memoryGrowthPct, ...rules }).status).toBe('within');
    expect(compareMetric({ value: 5, base: null, budget: budgets.memoryGrowthPct, ...rules }).status).toBe('over');
    expect(compareMetric({ value: 7.6, base: null, budget: budgets.memoryGrowthPct, ...rules }).status).toBe('ceiling');
  });

  it('fails only on a regression when main is already over the ceiling', () => {
    expect(compareMetric({ value: 57, base: 56, budget: budgets.typingP95Ms, ...rules }).status).toBe('over');
    expect(compareMetric({ value: 63, base: 56, budget: budgets.typingP95Ms, ...rules }).status).toBe('regression');
  });

  it('treats a missing measurement as missing', () => {
    expect(compareMetric({ value: undefined, base: 10, budget: budgets.typingP95Ms, ...rules }).status).toBe('missing');
  });

  it('fails any non-zero value against a zero base, and passes zero against zero', () => {
    expect(compareMetric({ value: 74, base: 0, budget: budgets.typingMaxTaskMs, ...rules })).toEqual({ status: 'regression', deltaPct: null });
    expect(compareMetric({ value: 0, base: 0, budget: budgets.typingMaxTaskMs, ...rules }).status).toBe('within');
  });
});

describe('formatBudget', () => {
  it('writes a ceiling with the budget sign', () => {
    expect(formatBudget({ max: 16, unit: 'ms' })).toBe('≤ 16 ms');
    expect(formatBudget({ max: 5, unit: '%', strict: true })).toBe('< 5 %');
  });
});

describe('evaluateSurface', () => {
  const base = { metrics: { typingP95Ms: 8, typingP99Ms: 16, typingMaxTaskMs: 32, coldStartP50Ms: 500, coldStartP95Ms: 700, memoryAfterTypingMb: 120 } };
  const head = { metrics: { typingP95Ms: 8, typingP99Ms: 16, typingMaxTaskMs: 32, coldStartP50Ms: 520, coldStartP95Ms: 700, memoryAfterTypingMb: 120 } };

  it('passes when every metric is within budget and main', () => {
    const result = evaluateSurface({ surface: 'web', head, base, soak: null, baseline: { budgets, ...rules } });
    expect(result.ok).toBe(true);
    expect(result.rows.map((row: { key: string; status: string }) => [row.key, row.status])).toEqual([
      ['typingP95Ms', 'within'],
      ['typingP99Ms', 'within'],
      ['typingMaxTaskMs', 'within'],
      ['coldStartP50Ms', 'within'],
      ['coldStartP95Ms', 'within'],
      ['memoryAt10MinMb', 'missing'],
      ['memoryGrowthPct', 'missing'],
      ['memoryAfterTypingMb', 'info'],
    ]);
  });

  it('merges the soak memory samples into the surface', () => {
    const soak = { web: { memoryAt10MinMb: 300, memoryAt30MinMb: 310, memoryGrowthPct: 3.3 }, desktop: {} };
    const result = evaluateSurface({ surface: 'web', head, base: null, soak, baseline: { budgets, ...rules } });
    const rows = Object.fromEntries(result.rows.map((row: { key: string; head: number | null; status: string }) => [row.key, row]));
    expect(rows.memoryAt10MinMb).toMatchObject({ head: 300, status: 'within' });
    expect(rows.memoryGrowthPct).toMatchObject({ head: 3.3, status: 'within' });
    expect(result.ok).toBe(true);
  });

  it('fails when the desktop soak growth passes 5%', () => {
    const soak = { web: {}, desktop: { memoryAt10MinMb: 300, memoryAt30MinMb: 330, memoryGrowthPct: 10 } };
    const result = evaluateSurface({ surface: 'desktop', head: { metrics: {} }, base: null, soak, baseline: { budgets, ...rules } });
    expect(result.ok).toBe(false);
    expect(result.rows.find((row: { key: string }) => row.key === 'memoryGrowthPct').status).toBe('ceiling');
  });

  it('fails on a regression over 10% against main', () => {
    const regressed = { metrics: { ...head.metrics, typingP95Ms: 9 } };
    const result = evaluateSurface({ surface: 'web', head: regressed, base, soak: null, baseline: { budgets, ...rules } });
    expect(result.ok).toBe(false);
    expect(result.rows.find((row: { key: string }) => row.key === 'typingP95Ms').status).toBe('regression');
  });

  it('fails when the longest task grows from a zero base', () => {
    const zeroBase = { metrics: { ...base.metrics, typingMaxTaskMs: 0 } };
    const grown = { metrics: { ...head.metrics, typingMaxTaskMs: 74 } };
    const result = evaluateSurface({ surface: 'web', head: grown, base: zeroBase, soak: null, baseline: { budgets, ...rules } });
    expect(result.ok).toBe(false);
    expect(result.rows.find((row: { key: string }) => row.key === 'typingMaxTaskMs')).toMatchObject({ base: 0, head: 74, deltaPct: null, status: 'regression' });
  });
});

describe('buildMarkdown', () => {
  it('writes a table per surface and a failing verdict', () => {
    const web = evaluateSurface({ surface: 'web', head: { metrics: { typingP95Ms: 18, typingP99Ms: 24, typingMaxTaskMs: 32, coldStartP50Ms: 500, coldStartP95Ms: 700 } }, base: { metrics: { typingP95Ms: 10, typingP99Ms: 24, typingMaxTaskMs: 32, coldStartP50Ms: 500, coldStartP95Ms: 700 } }, soak: null, baseline: { budgets, ...rules } });
    const markdown = buildMarkdown({ surfaces: [web], baseline: { budgets, ...rules, machine: { label: 'test machine' } }, mode: 'ab', title: 'web on linux' });
    expect(markdown).toContain('| Metric | Budget | main | This run | Δ vs main | Status |');
    expect(markdown).toContain('| Typing p95 (ms) | ≤ 16 ms | 10.0 | 18.0 | +80.0% | regression |');
    expect(markdown).toContain('FAIL');
  });

  it('shows a zero-base regression as "from 0" and fails', () => {
    const metrics = { typingP95Ms: 8, typingP99Ms: 16, typingMaxTaskMs: 0, coldStartP50Ms: 500, coldStartP95Ms: 700 };
    const web = evaluateSurface({ surface: 'web', head: { metrics: { ...metrics, typingMaxTaskMs: 74 } }, base: { metrics }, soak: null, baseline: { budgets, ...rules } });
    const markdown = buildMarkdown({ surfaces: [web], baseline: { budgets, ...rules }, mode: 'ab', title: 'zero base' });
    expect(markdown).toContain('| Longest task in typing (ms) | ≤ 50 ms | 0.0 | 74.0 | from 0 | regression |');
    expect(markdown).toContain('FAIL');
  });

  it('reports over-budget values as OVER BUDGET, not FAIL, in report-only mode', () => {
    const web = { surface: 'web', rows: [{ key: 'typingP95Ms', label: 'Typing p95 (ms)', unit: 'ms', budgetText: '≤ 16 ms', base: null, head: 20, deltaPct: null, status: 'over' }] };
    const markdown = buildMarkdown({ surfaces: [web], baseline: { budgets, ...rules }, mode: 'nightly', reportOnly: true, title: 'nightly' });
    expect(markdown).toContain('OVER BUDGET');
    expect(markdown).not.toContain('FAIL');
  });

  it('fails on missing measurements even in report-only mode, never filing them under OVER BUDGET', () => {
    const web = { surface: 'web', rows: [{ key: 'typingP95Ms', label: 'Typing p95 (ms)', unit: 'ms', budgetText: '≤ 16 ms', base: null, head: 20, deltaPct: null, status: 'over' }] };
    const markdown = buildMarkdown({ surfaces: [web], baseline: { budgets, ...rules }, mode: 'nightly', reportOnly: true, missing: ['web typingP95Ms'], title: 'nightly' });
    expect(markdown).toContain('**FAIL** — missing measurements: web typingP95Ms.');
    expect(markdown).not.toContain('OVER BUDGET');
  });
});

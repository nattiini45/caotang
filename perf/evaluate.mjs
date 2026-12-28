/**
 * Performance harness budgets and comparison rules (#396). Pure: no I/O, no clocks.
 *
 * perf/baseline.json holds the budgets; perf/compare.mjs reads them and calls these functions. A surface's result is
 * the measurements perf/run.mjs wrote for it (web.json, desktop.json) plus the soak's memory samples when the full
 * profile ran. A metric fails when it regresses by more than regressionTolerance against main (when a base result is
 * given) or exceeds the budget's ceilingFactor multiple (the absolute ceiling); a value over budget but inside the
 * ceiling and without a regression is reported as over and does not fail the run.
 */

/** The gated metrics, in the order the report prints them. A budget for each lives in perf/baseline.json. */
export const METRICS = [
  { key: 'typingP95Ms', label: 'Typing p95 (ms)', unit: 'ms' },
  { key: 'typingP99Ms', label: 'Typing p99 (ms)', unit: 'ms' },
  { key: 'typingMaxTaskMs', label: 'Longest task in typing (ms)', unit: 'ms' },
  { key: 'coldStartP50Ms', label: 'Cold start p50 (ms)', unit: 'ms' },
  { key: 'coldStartP95Ms', label: 'Cold start p95 (ms)', unit: 'ms' },
  { key: 'memoryAt10MinMb', label: 'Memory after 10 min (MB)', unit: 'MB' },
  { key: 'memoryGrowthPct', label: 'Memory growth over soak (%)', unit: '%' },
];

/** Metrics shown for information only: compared with main, never failing a run. */
export const INFO_METRICS = [
  { key: 'memoryAfterTypingMb', label: 'Memory after typing (MB)', unit: 'MB', info: true },
];

/** Writes a budget the way the report reads it: `≤ 16 ms`, or `< 5 %` when the bound is strict. */
export function formatBudget(budget) {
  const sign = budget.strict === true ? '<' : '≤';
  return sign + ' ' + budget.max + ' ' + budget.unit;
}

/** Compares one measured value with its budget and, when given, with main's value. */
export function compareMetric({ value, base = null, budget = null, regressionTolerance = 0.1, ceilingFactor = 1.5 }) {
  const finite = (input) => typeof input === 'number' && Number.isFinite(input);
  if (!finite(value)) return { status: 'missing', deltaPct: null };
  const deltaPct = finite(base) && base > 0 ? (value - base) / base : null;
  if (budget === null) return { status: 'info', deltaPct };
  const within = budget.strict === true ? value < budget.max : value <= budget.max;
  const ceiling = budget.max * ceilingFactor;
  // The absolute ceiling fails a value that main kept inside it. When main is already over the ceiling the breach is
  // reported as `over` (not a pass, not a new failure) and a pull request fails only on a regression against main.
  const overCeiling = value > ceiling && !(finite(base) && base > ceiling);
  // A zero base cannot be expressed as a percentage: any non-zero value against a zero base is a regression, not silence.
  const baseZero = finite(base) && base === 0;
  // A decimal reading exactly at the tolerance (1.0 → 1.1 is 10 %) passes: compare the increase against the limit with an
  // epsilon scaled to the operands, so the floating-point rounding of the subtraction and multiplication never turns the
  // boundary itself into a regression.
  let regressed = false;
  if (baseZero) {
    regressed = value > 0;
  } else if (deltaPct !== null) {
    const limit = base * regressionTolerance;
    const epsilon = Math.max(Math.abs(base), Math.abs(value)) * Number.EPSILON * 16;
    regressed = value - base > limit + epsilon;
  }
  let status = 'within';
  if (overCeiling) status = 'ceiling';
  else if (regressed) status = 'regression';
  else if (!within) status = 'over';
  return { status, deltaPct };
}

/** Evaluates one surface (web or desktop) from its head result, main's result and (when present) the soak samples. */
export function evaluateSurface({ surface, head, base = null, soak = null, baseline }) {
  const budgets = baseline.budgets ?? {};
  const regressionTolerance = baseline.regressionTolerance ?? 0.1;
  const ceilingFactor = baseline.ceilingFactor ?? 1.5;
  const headMetrics = { ...(head?.metrics ?? {}), ...(soak?.[surface] ?? {}) };
  const baseMetrics = { ...(base?.metrics ?? {}) };
  const rows = [];
  for (const metric of [...METRICS, ...INFO_METRICS]) {
    const budget = metric.info === true ? null : budgets[metric.key] ?? null;
    const value = headMetrics[metric.key];
    const baseValue = baseMetrics[metric.key];
    const outcome = compareMetric({ value, base: baseValue, budget, regressionTolerance, ceilingFactor });
    rows.push({
      key: metric.key,
      label: metric.label,
      unit: metric.unit,
      budgetText: budget === null ? '—' : formatBudget(budget),
      base: typeof baseValue === 'number' && Number.isFinite(baseValue) ? baseValue : null,
      head: typeof value === 'number' && Number.isFinite(value) ? value : null,
      deltaPct: outcome.deltaPct,
      status: outcome.status,
    });
  }
  const failed = rows.some((row) => row.status === 'regression' || row.status === 'ceiling');
  return { surface, rows, failed, ok: !failed, commit: head?.commit ?? null, runtime: head?.runtime ?? null, metrics: headMetrics };
}

function formatCell(value, unit) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return unit === '%' ? value.toFixed(1) + '%' : value.toFixed(1);
}

function formatDelta(deltaPct, base, head) {
  if (typeof deltaPct !== 'number' || !Number.isFinite(deltaPct)) {
    return base === 0 && typeof head === 'number' && head > 0 ? 'from 0' : '—';
  }
  const percent = deltaPct * 100;
  return (percent >= 0 ? '+' : '') + percent.toFixed(1) + '%';
}

/** The pull-request comment (and job summary): one table per surface and a pass/fail verdict. */
export function buildMarkdown({ surfaces, baseline, mode = 'ab', title = 'performance', missing = [], reportOnly = false }) {
  const regressionPct = Math.round((baseline.regressionTolerance ?? 0.1) * 100);
  const ceilingFactor = baseline.ceilingFactor ?? 1.5;
  const lines = [];
  lines.push('### Performance — ' + title, '');
  lines.push(
    mode === 'ab'
      ? 'Compares this pull request with `main` on the same runner. Fails on a regression over ' + regressionPct + '% or any value over its ' + ceilingFactor + '× absolute ceiling.'
      : 'Nightly run against `perf/baseline.json`: reports every metric against its budget and its ' + ceilingFactor + '× absolute ceiling. The pull-request A/B is the gate; the nightly run fails only when a measurement is missing.',
  );
  if (baseline.machine && baseline.machine.label) {
    lines.push('', 'Reference baseline: ' + baseline.machine.label + ' (' + (baseline.updated ?? 'undated') + ').');
  }
  lines.push('');
  for (const surface of surfaces) {
    lines.push('#### ' + surface.surface, '', '| Metric | Budget | main | This run | Δ vs main | Status |', '| --- | ---: | ---: | ---: | ---: | --- |');
    for (const row of surface.rows) {
      lines.push('| ' + [row.label, row.budgetText, formatCell(row.base, row.unit), formatCell(row.head, row.unit), formatDelta(row.deltaPct, row.base, row.head), row.status].join(' | ') + ' |');
    }
    lines.push('');
  }
  const failing = [];
  const overBudget = [];
  for (const surface of surfaces) {
    for (const row of surface.rows) {
      const name = surface.surface + ' ' + row.key + ': ' + row.status;
      if (row.status === 'regression' || row.status === 'ceiling') failing.push(name);
      else if (row.status === 'over') overBudget.push(name);
    }
  }
  if (reportOnly) {
    // Missing measurements fail the run (compare.mjs exits 1) even in the nightly report-only profile, so they are never
    // filed under OVER BUDGET.
    if (missing.length > 0) lines.push('**FAIL** — missing measurements: ' + missing.join(', ') + '.');
    else if (failing.length > 0 || overBudget.length > 0) lines.push('**OVER BUDGET** (reported, not failed in the nightly run) — ' + [...failing, ...overBudget].join(', ') + '.');
    else lines.push('**PASS** — every measured value is within its budget.');
    return lines.join('\n');
  }
  const all = [...failing, ...missing.map((name) => name + ': missing')];
  if (all.length === 0) lines.push('**PASS** — no regression over the tolerance and no value over the absolute ceiling.');
  else lines.push('**FAIL** — ' + all.join(', ') + '.');
  return lines.join('\n');
}

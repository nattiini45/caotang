/**
 * Run history and scan scope (coherence.md §6.2, §8): one run of the history as its row shows it, the scope a re-run takes
 * again, and the scope choices the Findings tab offers. Pure functions over the coherence file and its runs; the check and
 * model-category labels live in labels.ts and findings-model.ts re-exports this module's public names.
 */
import { plural, t } from '@lingui/core/macro';
import type { CoherenceFile, CoherenceRun, DeterministicCheckId, ScopeSpec } from '@caotang/coherence';
import { dateTimeFormat, isolate, numberFormat } from '@caotang/i18n';
import { formatterLocale } from '../../i18n/format-locale.js';
import { checkLabelForRun, checkLabelOf } from './labels.js';

/* lingui-set comment="Counts are display values; title and model identify writer content and the selected model. Check labels form a standalone list after a colon." */

/* ------------------------------------------------------------------ *
 * Run history and scope (coherence.md §6.2, §8)
 * ------------------------------------------------------------------ */

/** One run of the history as its row shows it (coherence.md §8: kind, scope, date, findings upserted, tokens for model runs). */
export interface RunView {
  readonly id: string;
  readonly at: string;
  readonly kind: string;
  readonly status: string;
  readonly scopeLabel: string;
  readonly findingCount: number;
  readonly checkLabels: readonly string[];
  readonly notes: readonly string[];
  readonly tokenLine: string | undefined;
  /** The scope "Run again" scans, or `undefined` when the run does not say what it covered (a run kept before scopes were recorded). */
  readonly rerunScope: ScopeSpec | undefined;
}

/**
 * The scope a run covered, as a scan takes it again (coherence.md §8, "re-run same scope"). A full run is re-run as a full scan.
 * A run over one document is re-run as that document, whatever mode it recorded: the engine's `changed` scope selects the documents
 * whose revision is newer than their last review, and the run being re-run has just reviewed them, so `changed` would select nothing.
 * A `changed` run over several documents names no scope the engine can take again (its documents are a list, and the engine has no
 * such scope), so it is not offered again. A run that did not record its mode is re-run only when it read a single document.
 */
export function rerunScopeOf(run: CoherenceRun): ScopeSpec | undefined {
  if (run.scope.mode === 'full') return { mode: 'full' };
  return run.scope.docIds.length === 1 ? { mode: 'doc', docIds: [...run.scope.docIds] } : undefined;
}

/** Newest first: the history reads the way the writer looks for a recent run. */
export function runViewsOf(file: CoherenceFile | undefined, docTitle: (docId: string) => string, locale: string = formatterLocale()): RunView[] {
  if (file === undefined) return [];
  return [...file.runs].reverse().map((run) => runViewOf(run, docTitle, locale));
}

/** A run's time in words for the writer: a day and a clock time, in the formatter locale (i18n.md §4.1, D3). An unreadable stamp shows as it is. */
export function runTimeLabel(at: string, locale: string = formatterLocale()): string {
  const stamp = Date.parse(at);
  if (Number.isNaN(stamp)) return at;
  return dateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(stamp));
}

function runViewOf(run: CoherenceRun, docTitle: (docId: string) => string, locale: string): RunView {
  const docs = run.scope.docIds;
  const documents = docs.length;
  const scopeLabel =
    docs.length === 0
      ? t`no documents`
      : docs.length === 1
        ? `"${isolate(docTitle(docs[0] ?? ''))}"`
        : plural(documents, { one: '# document', other: '# documents' });
  const checkLabels = run.checkIds.map(checkLabelForRun);
  const count = numberFormat(locale);
  const prompt = run.tokens === undefined ? '' : count.format(run.tokens.promptTokens);
  const completion = run.tokens === undefined ? '' : count.format(run.tokens.completionTokens);
  return {
    id: run.id,
    at: runTimeLabel(run.at, locale),
    kind: run.kind === 'deterministic' ? t`Quick scan` : t`Model review`,
    status: run.status === 'complete' ? t`complete` : run.status === 'partial' ? t`partial` : t`discarded`,
    scopeLabel,
    findingCount: run.findingsUpserted.length,
    checkLabels,
    notes: run.notes ?? [],
    rerunScope: run.kind === 'deterministic' ? rerunScopeOf(run) : undefined,
    tokenLine:
      run.tokens === undefined
        ? undefined
        : run.model === undefined
          ? t`${{ prompt }} tokens in, ${{ completion }} out`
          : t`${{ prompt }} tokens in, ${{ completion }} out (${{ model: isolate(run.model) }})`,
  };
}

/** The scopes the Findings tab offers (coherence.md §6.2): this document, what changed since the last pass, the whole manuscript. */
export const SCOPE_CHOICES: readonly { readonly id: 'doc' | 'changed' | 'full'; readonly label: string }[] = [
  { id: 'doc', get label() { return t`This document`; } },
  { id: 'changed', get label() { return t`Changed since the last scan`; } },
  { id: 'full', get label() { return t`Whole manuscript`; } },
];

/**
 * The scope a choice names. "This document" needs a document in view; without one the choice names nothing, and the tab says so
 * rather than scanning a guess.
 */
export function scopeFor(choice: 'doc' | 'changed' | 'full', currentDocId: string | undefined): ScopeSpec | undefined {
  if (choice === 'doc') return currentDocId === undefined ? undefined : { mode: 'doc', docIds: [currentDocId] };
  if (choice === 'changed') return { mode: 'changed' };
  return { mode: 'full' };
}

/**
 * What the Findings tab's quick scan covers, in the writer's words: the checks that are on in Settings, and what the model
 * review is for. The tab shows it beside the scan, so a writer knows what a clean scan does and does not mean. The checks
 * come from Settings for this tab only; an agent's scan does not read them yet (see the harness's coherence tools).
 */
export function scanCoverageLine(enabled: readonly DeterministicCheckId[]): string {
  if (enabled.length === 0) {
    return t`Every quick check is off in Settings, so this tab’s scan runs nothing. Turn checks on in Settings.`;
  }
  const checks = enabled.map(checkLabelOf).join('; ');
  return t`The Findings tab’s quick scan checks for: ${{ checks }}. It does not read the story for plot or character problems; the model review does that.`;
}

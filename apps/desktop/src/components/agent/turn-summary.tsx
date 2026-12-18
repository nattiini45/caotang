/**
 * One turn's summary pieces: its findings list, its checkpoint row, the Plan-only held plan and its
 * report line (citations, token counts, cost, compactions and dropped context). Used by
 * `agent/turn-block.tsx`.
 */
/* lingui-set comment="Agent panel copy. Interpolated values: message and restored are restore outcome sentences, step is a step or tool name, name is a context label or tool name, id is a context ref id." */

import type { ReactNode } from 'react';
import { plural, t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/react/collapsible';
import { phraseFor, type Finding, type PermissionMode, type TurnReport } from '@caotang/harness';
import { sumUsage } from '@caotang/gateway';
import { promptCacheLines } from '../../app/agent-model.js';
import type { AgentSnapshot } from '../../app/agent.js';
import { formatUsd } from '../../app/plan-preview.js';
import { groupUsage } from '../../app/usage-model.js';
import { renderRef, WRITER_VALUE_KEYS } from '../../i18n/render-ref.js';
import { CitedAnswer, CitesNothingLine, type ReportCitation } from '../cited-answer.js';
import type { CitationDisplay } from '../citation-status.js';
import { CompactionActivity } from '../CompactionActivity.js';
import { RestoreResult } from '../RestoreResult.js';
import { UsageBreakdown, UsageNotes } from '../UsageBreakdown.js';
import { MODE_LABELS } from './mode-labels.js';

/** The findings a turn listed in its reply, with their aspect, severity, note, quote and documents. */
export function FindingsList({ findings }: { findings: readonly Finding[] }): ReactNode {
  const count = findings.length;
  return (
    <section className="findings" aria-label={t`Findings`}>
      <h4>{plural(count, { one: '# finding', other: '# findings' })}</h4>
      <ul>
        {findings.map((finding, index) => (
          <li key={index}>
            <strong>{finding.aspect}</strong>, {finding.severity}: {finding.note}{' '}
            <q>{finding.quote}</q> <span className="muted">({finding.docs.join(', ')})</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The checkpoint row (agent-harness §5): one click puts the project back to before this turn, unless it has been taken back already. */
export function CheckpointRow({
  undoGroupId,
  mode,
  note,
  taken,
  onRestore,
  disabled,
}: {
  undoGroupId: string;
  /** The permission mode the turn ended in. */
  mode: PermissionMode;
  /** The scope note of a turn that called an external tool, which restoring cannot reverse (extensibility §6). */
  note?: string;
  taken: boolean;
  onRestore: () => void;
  disabled: boolean;
}): ReactNode {
  useLingui();
  return (
    <div className="checkpoint-row" data-testid="checkpoint" data-undo-group={undoGroupId}>
      <span className="checkpoint-label">
        <Trans>Checkpoint · restore to before this turn</Trans> · {MODE_LABELS[mode]}
      </span>
      {taken ? (
        <span className="muted"><Trans>Taken back</Trans></span>
      ) : (
        <button type="button" className="button is-quiet" disabled={disabled} onClick={onRestore}>
          <Trans>Restore to before this turn</Trans>
        </button>
      )}
      {note === undefined ? null : <span className="muted checkpoint-note">{note}</span>}
    </div>
  );
}

/**
 * What Plan only kept (agent-harness §4): the writes the turn wanted to make, none of them run, with the way to run them. The steps are
 * listed in the words the task list uses; there is no Approve here, because nothing in this card can run until the writer is in Ask.
 */
export function HeldPlan({ report, disabled, onRun }: { report: TurnReport; disabled: boolean; onRun: () => void }): ReactNode {
  const held = report.heldSteps ?? [];
  const count = held.length;
  return (
    <section className="held-plan" aria-label={t`Plan, not run`} data-testid="held-plan">
      <h3>{plural(count, { one: 'Plan only: # step not run', other: 'Plan only: # steps not run' })}</h3>
      <ol>
        {held.map((step, index) => {
          const phrase = phraseFor(step.tool, step.params);
          return <li key={`${index}:${step.tool}`}>{phrase.contentRef === undefined ? phrase.content : renderRef(phrase.contentRef, { userValues: WRITER_VALUE_KEYS })}</li>;
        })}
      </ol>
      {report.heldRequiresRestart === true ? <p role="status"><Trans>This plan used skill instructions or outside text. Switch to Ask and start the original command or request again so its restrictions and warnings are kept.</Trans></p> : <button type="button" className="button" disabled={disabled} onClick={onRun}>
        <Trans>Switch to Ask and run this plan</Trans>
      </button>}
    </section>
  );
}

/** The turn's report line: summary or cited answer, token counts, cost, compactions and dropped context. */
export function ReportLine({ report, profiles, restoration, accountingUnavailable, citationTitleOf, onOpenCitation, showCitesNothing, citationStatusOf }: {
  report: TurnReport;
  profiles: AgentSnapshot['usageProfiles'];
  restoration: 'whole' | 'partial' | null;
  accountingUnavailable?: boolean;
  /** Names a citation's source by its shelf id (sources-and-evidence.md §5.2); the id itself when it is no longer shelved. */
  citationTitleOf: (sourceId: string) => string;
  /** Opens a citation's passage in its reader. Undefined where no navigation exists yet. */
  onOpenCitation?: (citation: ReportCitation) => void;
  /** Whether the shelf carries sources at all: the nothing-cited line exists so a citationless answer is noticed where citing is possible. */
  showCitesNothing: boolean;
  /** The citation's state against the current projection, derived at render time (sources-and-evidence.md §5.2). */
  citationStatusOf?: (citation: ReportCitation) => CitationDisplay | undefined;
}): ReactNode {
  const citations = report.status === 'replied' ? (report.citations ?? []) : [];
  const tokens = report.tokens;
  const calls = report.modelCalls;
  const prompt = tokens.promptTokens;
  const completion = tokens.completionTokens;
  const totals = sumUsage(report.usage ?? []);
  const summary = report.status === 'replied' && report.compactions?.some((entry) => entry.origin === 'manual' && entry.status === 'replied')
    ? t`Earlier conversation summarised. Read or edit the summary above.`
    : report.summary;
  if (report.usage === undefined && report.costUsd === undefined) totals.unpricedRequests = report.tokens.requests;
  const cost = report.costUsd;
  return (
    <div className="agent-report" aria-label={t`Report`} data-input-tokens={accountingUnavailable ? undefined : prompt} data-output-tokens={accountingUnavailable ? undefined : completion} data-cost-usd={cost}>
      {citations.length === 0
        ? <p className="agent-report-text">{restoration === null ? summary : <RestoreResult summary={summary} restoration={restoration} />}</p>
        : <CitedAnswer text={summary} citations={citations} titleOf={citationTitleOf} onOpen={onOpenCitation} {...(citationStatusOf === undefined ? {} : { statusOf: citationStatusOf })} />}
      {citations.length > 0 || !showCitesNothing || report.status !== 'replied' ? null : <CitesNothingLine />}
      <p className="muted agent-report-meta">
        {accountingUnavailable ? <Trans>Usage was not recorded for this earlier turn.</Trans> : plural(calls, { one: `# model call · about ${prompt} tokens in, ${completion} out`, other: `# model calls · about ${prompt} tokens in, ${completion} out` })}
      </p>
      {cost !== undefined ? <p className="muted agent-report-meta" data-testid="agent-turn-cost">{t`About ${{ cost: formatUsd(cost) }} for this turn, using recorded call costs.`}</p> : null}
      <UsageNotes totals={totals} />
      {(report.compactions?.length ?? 0) === 0 ? null : <Collapsible className="agent-context"><CollapsibleTrigger className="button is-quiet agent-memory-disclosure"><Trans>Conversation compaction</Trans></CollapsibleTrigger><CollapsiblePanel><CompactionActivity entries={report.compactions ?? []} profiles={profiles} /></CollapsiblePanel></Collapsible>}
      {report.usage === undefined || report.usage.length === 0 ? null : <details className="agent-context">
        <summary><Trans>Usage by profile, model and role</Trans></summary>
        <UsageBreakdown rows={groupUsage(report.usage)} names={new Map(profiles.map((profile) => [profile.id, profile.name]))} />
      </details>}
      {promptCacheLines(report).map((line) => (
        <p key={line} className="muted agent-report-meta" data-testid="agent-report-cache">
          {line}
        </p>
      ))}
      {report.dropped.length > 0 ? (
        <details className="agent-context">
          <summary><Trans>What the prompt left out</Trans></summary>
          <ul>
            {report.dropped.map((reason, index) => (
              <li key={`${index}:${reason}`}>{reason}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

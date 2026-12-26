import { useRef, useState, type ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@ui-sdk/react/dialog';

import type { DeterministicCheckId } from '@caotang/coherence';
import type { MorningReport } from '@caotang/harness';

import type { AgentController } from '../app/agent.js';
import { overnightJobs } from '../app/overnight-jobs.js';
import { formatCount } from '../i18n/locale.js';

/* lingui-set comment="Overnight runs: counts describe jobs, staged items, tokens or cost. Job intents are supplied text." */

/**
 * The overnight-run entry of the agent panel (agent-harness §14): the dialog that queues jobs with their hard
 * limits, the running state with its spend line and Stop, and the morning report once the run ends. Everything
 * the run writes waits in the Review Inbox; nothing here applies it.
 */
export function OvernightRuns({ agent, headingLevel = 4, coherenceChecks = [] }: {
  readonly agent: AgentController;
  readonly headingLevel?: 3 | 4;
  /** The coherence checks enabled in Settings: a goal job checks that all of them are clean over the whole manuscript. */
  readonly coherenceChecks?: readonly DeterministicCheckId[];
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancel = useRef<HTMLButtonElement | null>(null);
  const state = agent.unattendedState();
  const running = state?.running === true;
  const report = state?.report ?? null;
  const Heading = headingLevel === 3 ? 'h3' : 'h4';
  return (
    <section className="agent-tasks overnight-runs" aria-label={t`Overnight runs`} data-testid="overnight-runs">
      <Heading><Trans>Overnight runs</Trans></Heading>
      <p className="agent-tasks-note muted"><Trans>Queued jobs run one at a time with the hard limits you set. Everything they write waits in the Review Inbox; nothing is applied automatically.</Trans></p>
      {running || report !== null ? (
        <div className="overnight-state" data-testid="overnight-state">
          {running ? (
            <>
              <p className="agent-task-status" data-testid="overnight-progress">{t`Running job ${{ done: formatCount((state?.done ?? 0) + 1) }} of ${{ total: formatCount(state?.total ?? 0) }}.`}</p>
              <OvernightSpend agent={agent} />
              <button type="button" className="button" data-testid="overnight-stop" onClick={() => agent.stopUnattended()}><Trans>Stop the run</Trans></button>
            </>
          ) : null}
          {report !== null ? (
            <div className="overnight-report" data-testid="overnight-report">
              <p className="agent-task-status"><Trans>The run has ended. What it wrote waits in the Review Inbox below.</Trans></p>
              <ul className="overnight-report-rows">
                {report.jobs.map((row) => (
                  <li key={row.id} data-status={row.status}>
                    <q>{row.intent}</q> — {reportRowWords(row)}
                  </li>
                ))}
              </ul>
              {report.stop === undefined ? null : (
                <p className="agent-task-meta muted">{'reason' in report.stop
                  ? report.stop.reason === 'writer'
                    ? t`You stopped the run.`
                    : report.stop.reason === 'deadline'
                      ? t`The run reached its deadline.`
                      : report.stop.reason === 'provider'
                        ? t`The provider failed repeatedly, so the run paused.`
                        : t`The run was interrupted.`
                  : t`The run reached its spending limit.`}</p>
              )}
              <OvernightSpend agent={agent} report />
            </div>
          ) : null}
        </div>
      ) : null}
      <button type="button" className="button" data-testid="overnight-open" disabled={running} onClick={() => { setError(null); setOpen(true); }}><Trans>Run jobs overnight…</Trans></button>
      <Dialog open={open} onOpenChange={(next) => { if (!next) setOpen(false); }}>
        <DialogContent container={typeof document === 'undefined' ? undefined : document.body} className="confirm overnight-dialog" initialFocus={() => cancel.current}>
          <OvernightDialog agent={agent} coherenceChecks={coherenceChecks} error={error} setError={setError} close={() => setOpen(false)} cancelRef={cancel} />
        </DialogContent>
      </Dialog>
    </section>
  );
}

/** One job's line in the morning report. A failed job that left work behind names its counts beside the failure reason. */
function reportRowWords(row: MorningReport['jobs'][number]): string {
  switch (row.status) {
    case 'done':
      return t`finished: ${{ staged: formatCount(row.staged) }} staged for review`;
    case 'paused':
      return t`paused: ${{ reason: row.reason ?? '' }}`;
    case 'skipped':
      return t`not run: ${{ reason: row.reason ?? '' }}`;
    case 'failed': {
      const reason = row.reason ?? '';
      if (row.staged === 0 && row.applied === 0) return t`failed: ${{ reason }}`;
      if (row.applied === 0) return t`failed: ${{ reason }} — ${{ staged: formatCount(row.staged) }} staged for review`;
      if (row.staged === 0) return t`failed: ${{ reason }} — ${{ applied: formatCount(row.applied) }} applied`;
      return t`failed: ${{ reason }} — ${{ staged: formatCount(row.staged) }} staged for review, ${{ applied: formatCount(row.applied) }} applied`;
    }
  }
}

function OvernightSpend({ agent, report = false }: { readonly agent: AgentController; readonly report?: boolean }): ReactNode {
  const state = agent.unattendedState();
  const spend = state?.report?.spend;
  if (spend === undefined) {
    return report ? null : <p className="agent-task-meta muted"><Trans>Spending so far is counted against the run's limits.</Trans></p>;
  }
  return (
    <p className="agent-task-meta overnight-spend" data-testid="overnight-spend">
      {spend.costUsd !== undefined
        ? t`Spent: ${{ tokens: formatCount(spend.promptTokens + spend.completionTokens) }} tokens · $${{ cost: spend.costUsd.toFixed(2) }}`
        : t`Spent: ${{ tokens: formatCount(spend.promptTokens + spend.completionTokens) }} tokens`}
    </p>
  );
}

function OvernightDialog({ agent, coherenceChecks, error, setError, close, cancelRef }: {
  readonly agent: AgentController;
  readonly coherenceChecks: readonly DeterministicCheckId[];
  readonly error: string | null;
  readonly setError: (error: string | null) => void;
  readonly close: () => void;
  readonly cancelRef: React.RefObject<HTMLButtonElement | null>;
}): ReactNode {
  const [busy, setBusy] = useState(false);
  const jobsRef = useRef<HTMLTextAreaElement | null>(null);
  const deadlineRef = useRef<HTMLInputElement | null>(null);
  const tokensRef = useRef<HTMLInputElement | null>(null);
  const costRef = useRef<HTMLInputElement | null>(null);
  const writeAutoRef = useRef<HTMLInputElement | null>(null);
  const notifyRef = useRef<HTMLInputElement | null>(null);
  const start = (): void => {
    const deadlineValue = deadlineRef.current?.value ?? '';
    const deadline = deadlineValue === '' ? Number.NaN : new Date(deadlineValue).getTime();
    const tokens = tokensRef.current?.value === '' ? undefined : Number(tokensRef.current?.value);
    const cost = costRef.current?.value === '' ? undefined : Number(costRef.current?.value);
    const limits = {
      deadline,
      ...(tokens === undefined || Number.isNaN(tokens) ? {} : { maxTokens: tokens }),
      ...(cost === undefined || Number.isNaN(cost) ? {} : { maxCostUsd: cost }),
    };
    const parsed = overnightJobs(jobsRef.current?.value ?? '', limits, coherenceChecks);
    if (!parsed.ok) {
      setError(parsed.problem === 'empty'
        ? t`Write at least one job, one per line.`
        : parsed.problem === 'goal-intent'
          ? t`Write what the goal should do after goal:.`
          : t`A goal job needs at least one coherence check enabled in Settings.`);
      return;
    }
    if (notifyRef.current?.checked === true && typeof Notification !== 'undefined' && Notification.permission === 'default') {
      void Notification.requestPermission();
    }
    setBusy(true);
    void agent.startUnattended(parsed.jobs, {
      limits,
      applyWriteAuto: writeAutoRef.current?.checked === true,
      onJobFailure: 'continue',
      pauseAfterProviderFailures: 3,
      role: 'background',
    }).then((result) => {
      setBusy(false);
      if (result.ok) close();
      else setError(result.reason);
    });
  };
  return (
    <div className="confirm-body" aria-busy={busy}>
      <DialogTitle><Trans>Run jobs overnight</Trans></DialogTitle>
      <DialogDescription><Trans>Each job runs in turn, unattended. Cards it would write are staged for your review in the Inbox — nothing is applied. The run ends at its deadline or its spending limit, whichever comes first.</Trans></DialogDescription>
      <label className="overnight-field">
        <span><Trans>Jobs, one per line</Trans></span>
        <textarea ref={jobsRef} rows={4} data-testid="overnight-jobs" placeholder={t`Draft the missing scene in chapter 4`} />
        <span className="agent-task-meta muted"><Trans>Start a line with goal: to queue a goal over the whole manuscript instead of one instruction.</Trans></span>
      </label>
      <label className="overnight-field">
        <span><Trans>Stop by</Trans></span>
        <input ref={deadlineRef} type="datetime-local" data-testid="overnight-deadline" />
      </label>
      <label className="overnight-field">
        <span><Trans>At most this many tokens</Trans></span>
        <input ref={tokensRef} type="number" min="1" data-testid="overnight-tokens" placeholder="100000" />
      </label>
      <label className="overnight-field">
        <span><Trans>or at most this cost in USD</Trans></span>
        <input ref={costRef} type="number" min="0" step="0.01" data-testid="overnight-cost" placeholder="2.00" />
      </label>
      <label className="overnight-check">
        <input ref={writeAutoRef} type="checkbox" data-testid="overnight-write-auto" />
        <span><Trans>Apply write-auto steps (metadata and notes) without review — drafts of prose still wait for review</Trans></span>
      </label>
      <label className="overnight-check">
        <input ref={notifyRef} type="checkbox" data-testid="overnight-notify" />
        <span><Trans>Tell me with a notification when the run ends</Trans></span>
      </label>
      {error === null ? null : <p className="form-message is-error" role="alert">{error}</p>}
      <div className="confirm-actions">
        <button ref={cancelRef} type="button" className="button" disabled={busy} onClick={close}><Trans>Cancel</Trans></button>
        <button type="button" className="button is-primary" data-testid="overnight-start" disabled={busy} onClick={start}>{busy ? t`Starting…` : t`Start the run`}</button>
      </div>
    </div>
  );
}

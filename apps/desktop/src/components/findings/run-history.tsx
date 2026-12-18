/**
 * The Findings tab's run history: the runs of the coherence scan, each with its scope, finding count,
 * token line, notes and Run again / Discard run actions. The panel keeps the focused run in view and
 * passes the list. Composed by `components/FindingsPanel.tsx`.
 */
/* lingui-set comment="Counts describe findings, citations, documents or model calls. Dates are formatted timestamps. Titles, evidence, errors and model notes are supplied values, not translated prose." */

import type { ReactNode, RefObject } from 'react';
import { plural, t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { Button } from '@ui-sdk/react/button';
import type { ScopeSpec } from '@caotang/coherence';
import type { RunView } from '../../app/findings-model.js';

export interface RunHistoryProps {
  readonly runs: readonly RunView[];
  readonly visibleRuns: readonly RunView[];
  readonly focusRun: { readonly runId: string; readonly serial: number } | null;
  readonly onBackToInbox?: () => void;
  readonly running: boolean;
  readonly scanBusy: boolean;
  readonly onRerun: (scope: ScopeSpec) => Promise<void>;
  readonly onDiscard: (runId: string, at: string) => void;
  readonly historyRef: RefObject<HTMLElement | null>;
}

export function RunHistory({ runs, visibleRuns, focusRun, onBackToInbox, running, scanBusy, onRerun, onDiscard, historyRef }: RunHistoryProps): ReactNode {
  useLingui();
  return (
    <section ref={historyRef} className="findings-runs" aria-label={t`Run history`} data-testid="run-history">
      <h3 className="findings-section-title"><Trans>Run history</Trans> <span className="findings-section-count">{runs.length}</span></h3>
      {runs.length === 0 ? <p className="field-note"><Trans>No check has run on this project yet.</Trans></p> : (
        <ol className="findings-run-list">
          {visibleRuns.map((run) => {
            const count = run.findingCount;
            return (
              <li key={run.id} className="findings-run" data-run={run.id} tabIndex={-1}>
                <p className="finding-message">{run.kind} · {run.scopeLabel} · {run.at} · {plural(count, { one: '# finding', other: '# findings' })} · {run.status}</p>
                {run.tokenLine !== undefined ? <p className="field-note">{run.tokenLine}</p> : null}
                {run.notes.map((note) => <p key={note} className="field-note">{note}</p>)}
                <footer className="finding-actions">
                  {focusRun?.runId === run.id && onBackToInbox !== undefined ? <Button className="button is-quiet" onClick={onBackToInbox}><Trans>Back to Review Inbox</Trans></Button> : null}
                  {run.rerunScope !== undefined ? <Button className="button is-quiet" aria-label={t`Run again the scan of ${{ at: run.at }}`} disabled={running || scanBusy} focusableWhenDisabled={scanBusy} pendingAnnouncement="" onClick={() => run.rerunScope !== undefined ? onRerun(run.rerunScope) : undefined}><Trans>Run again</Trans></Button> : null}
                  <button type="button" className="button is-quiet" aria-label={t`Discard run from ${{ at: run.at }}`} onClick={() => onDiscard(run.id, run.at)}><Trans>Discard run</Trans></button>
                </footer>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Trans } from '@lingui/react/macro';
import { plural, t } from '@lingui/core/macro';
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/react/collapsible';
import type { ProjectSession } from '../app/session.js';
import type { AgentController, InterruptedRunView } from '../app/agent.js';
import { agentFor, whenAgent } from '../app/agent-registry.js';
import { InterruptedRuns } from './InterruptedRuns.js';
import { CompactionActivity } from './CompactionActivity.js';

/* lingui-set comment="Run history copy. Interpolated values: hidden is a count of runs not yet shown." */

export function RunHistory({ session, onResume }: { session: ProjectSession; onResume: () => void }): ReactNode {
  const [agent, setAgent] = useState(() => agentFor(session));
  useEffect(() => {
    let active = true;
    void whenAgent(session).then((controller) => { if (active) setAgent(controller); });
    return () => { active = false; };
  }, [session]);
  return agent === undefined ? <p role="status"><Trans>Loading retained agent runs…</Trans></p> : <History agent={agent} session={session} onResume={onResume} />;
}

/**
 * The first window of retained run cards (#588): settled runs mount this many at a time, because every card mounts its
 * detail read and its own buttons. Open runs — the interrupted few — are never windowed away: they are the panel's
 * offer, and the writer must always reach them.
 */
const HISTORY_WINDOW = 10;

function History({ agent, session, onResume }: { agent: AgentController; session: ProjectSession; onResume: () => void }): ReactNode {
  const snapshot = useSyncExternalStore(agent.subscribe, agent.snapshot);
  const [shown, setShown] = useState(HISTORY_WINDOW);
  const [copy, setCopy] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preferenceFailed, setPreferenceFailed] = useState(false);
  const folder = session.folderBaseline()?.folder;
  const compactions = snapshot.turns.flatMap((turn) => turn.report?.compactions ?? []);
  useEffect(() => {
    let active = true;
    void agent.folderCopyEnabled().then((enabled) => { if (active) { setCopy(enabled); setPreferenceFailed(false); } }, () => { if (active) { setCopy(null); setPreferenceFailed(true); setError(t`The folder-copy preference could not be read. Reopen Activity to try again.`); } });
    return () => { active = false; };
  }, [agent, folder]);
  const changeCopy = async (enabled: boolean): Promise<void> => {
    setSaving(true);
    setError(null);
    try { await agent.setFolderCopy(enabled); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally {
      try { setCopy(await agent.folderCopyEnabled()); setPreferenceFailed(false); }
      catch { setCopy(null); setPreferenceFailed(true); setError(t`The folder-copy preference could not be read. Reopen Activity to try again.`); }
      setSaving(false);
    }
  };
  const retryCopy = async (): Promise<void> => {
    setSaving(true);
    try {
      if (preferenceFailed) { setCopy(await agent.folderCopyEnabled()); setPreferenceFailed(false); }
      else await agent.retryFolderCopy();
      setError(null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setSaving(false); }
  };
  return (
    <details className="activity-runs">
      <summary><Trans>Agent run logs</Trans></summary>
      <p className="muted"><Trans>Run logs and restore points stay in this browser. Export a log before deleting it if you want to keep it.</Trans></p>
      <label className="check"><input type="checkbox" checked={copy === true} disabled={copy === null || saving} onChange={(event) => void changeCopy(event.target.checked)} /><Trans>Keep derived run-log copies in this project’s folder on this device.</Trans></label>
      <p className="muted"><Trans>Copies contain conversation and manuscript text, not restore points. They are never read to resume a run. Turning this off or discarding a browser log does not delete existing folder copies.</Trans></p>
      {error !== null || snapshot.runCopyFailure !== null ? <div role="alert" className="form-message is-error"><p>{error ?? snapshot.runCopyFailure}</p><button type="button" className="button" disabled={saving} onClick={() => void retryCopy()}>{preferenceFailed ? <Trans>Retry folder-copy preference</Trans> : <Trans>Retry folder copy</Trans>}</button></div> : null}
      {snapshot.runHistoryLoad.kind === 'loading' ? <p role="status"><Trans>Loading retained agent runs…</Trans></p> : null}
      {snapshot.runHistoryLoad.kind === 'failed' ? <div role="alert"><p>{snapshot.runHistoryLoad.message}</p><button type="button" className="button" disabled={snapshot.busy} onClick={() => void agent.loadInterrupted()}><Trans>Retry run history</Trans></button></div> : null}
      {snapshot.runHistory.length === 0 ? snapshot.runHistoryLoad.kind === 'ready' ? <p className="muted"><Trans>No retained agent runs in this project.</Trans></p> : null : <WindowedRuns agent={agent} runs={snapshot.runHistory} busy={snapshot.busy} shown={shown} onShowMore={() => setShown((count) => count + HISTORY_WINDOW)} onResume={onResume} />}
      {compactions.length === 0 ? null : <Collapsible className="agent-context"><CollapsibleTrigger className="button is-quiet agent-memory-disclosure"><Trans>Conversation compaction in this session</Trans></CollapsibleTrigger><CollapsiblePanel><CompactionActivity entries={compactions} profiles={snapshot.usageProfiles} /></CollapsiblePanel></Collapsible>}
    </details>
  );
}

/** The history's window (#588): every open run, and the first `shown` settled runs. Older runs stay reachable through Show older. */
function WindowedRuns({ agent, runs, busy, shown, onShowMore, onResume }: {
  readonly agent: AgentController;
  readonly runs: readonly InterruptedRunView[];
  readonly busy: boolean;
  readonly shown: number;
  readonly onShowMore: () => void;
  readonly onResume: () => void;
}): ReactNode {
  const open = (run: (typeof runs)[number]): boolean => run.status === undefined || run.status === 'interrupted' || run.status === 'running' || run.status === 'awaiting-approval';
  // The array sorts oldest first, so the window is its tail — the newest rows are what a writer almost always opens the
  // history for — plus every open run wherever it sorts: an interrupted run is never windowed away (#588).
  const visible = runs.filter((run, index) => index >= runs.length - shown || open(run));
  const hidden = runs.length - visible.length;
  const [focusRunId, setFocusRunId] = useState<string | null>(null);
  // Widening reveals rows above the control, mostly off-screen. The press moves focus to the first newly revealed card
  // and scrolls it into view, so it visibly does something; the count note is a live region and announces what is left.
  const showMore = (): void => {
    const before = new Set(visible.map((run) => run.runId));
    const nextVisible = runs.filter((run, index) => index >= runs.length - (shown + HISTORY_WINDOW) || open(run));
    const target = nextVisible.find((run) => !before.has(run.runId));
    setFocusRunId(target === undefined ? null : target.runId);
    onShowMore();
  };
  return (
    <>
      <InterruptedRuns agent={agent} runs={visible} busy={busy} history onResume={onResume} focusRunId={focusRunId} />
      {hidden === 0 ? null : (
        <p className="field-note" aria-live="polite">
          <button type="button" className="button is-quiet" data-testid="run-history-show-older" onClick={showMore}>
            <Trans>Show older runs</Trans>
          </button>
          {' '}{plural(hidden, { one: '# older run retained', other: '# older runs retained' })}
        </p>
      )}
    </>
  );
}

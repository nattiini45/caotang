/**
 * The agent controller's run history (agent.ts, "Interrupted runs"): the runs the log holds, checked against the project, offered
 * for resume, restore, export or discard; and the optional copy of the logs into the project folder.
 */
import { t } from '@lingui/core/macro';
import { RUN_LOG_VERSION, parseRunEvents, structureDigest, summarizeRun, type BudgetSpend, type RunLogPort, type TurnReport } from '@caotang/harness';
import { messageOf } from '@caotang/ids';
import { agentSessionReferences, readGoalRuns, readRun, readRuns, rowHasRunBaseline } from '@caotang/store';

import { AgentConversations } from './agent-conversations.js';
import type { InterruptedRunView } from './agent-types.js';
import { activeAppDb } from './app-db.js';
import { fileNotSaved } from './bundle-save.js';
import { folderWithPermission } from './folder-memory.js';
import { folderArtifactFs, isSameFolder, type DirectoryHandleLike } from './fs-access.js';
import { saveDownloadedFile } from './native-save.js';

type RunSummary = ReturnType<typeof summarizeRun>;

/* lingui-set comment="Interpolated values: calls, count, error, focus, mode, readError, reason, waiting" */

function unreadableLog(): string {
  return t`This run’s log could not be read just now. It has not been changed; reopen the project to try again, or discard it.`;
}

export abstract class AgentRunHistory extends AgentConversations {
  /**
   * Reads the project's unfinished runs from the run log and checks each against the project as it stands. A run whose log could not be
   * written is not offered: it does not describe the run. A log this build cannot read is offered for discarding only.
   */
  override async loadInterrupted(): Promise<void> {
    if (this.busy) return;
    this.runHistoryLoad = { kind: 'loading' };
    this.bump();
    const turns = this.turnsStarted;
    const seq = (this.loadSeq += 1);
    // A turn that has started since, a newer check, or a panel that has gone: what this check found is no longer the list to show.
    const superseded = (): boolean => this.busy || this.turnsStarted !== turns || this.loadSeq !== seq || this.detached;
    let rows: Awaited<ReturnType<RunLogPort['open']>>;
    let goalOwned: ReadonlySet<string>;
    try {
      rows = await this.runLog.open(this.session.projectId, { includeSettled: true });
      goalOwned = await this.goalOwnedRuns();
    } catch (error) {
      const reason = messageOf(error);
      if (!superseded()) {
        this.runHistoryLoad = { kind: 'failed', message: t`Interrupted agent runs could not be checked: ${reason}` };
        this.bump();
      }
      // Said once, and never over a message the writer has not read yet, such as a turn's own result, nor over a turn that has begun.
      if (!superseded() && !this.runLogUnreadableTold && this.message === null) {
        this.runLogUnreadableTold = true;
        this.say(t`Interrupted agent runs could not be checked: ${reason}`, undefined);
      }
      return;
    }
    // The log can be read again: a later failure is worth saying again.
    this.runLogUnreadableTold = false;
    const views: InterruptedRunView[] = [];
    const previous = new Map(this.state.interrupted.map((view) => [view.runId, view]));
    for (const run of rows) {
      if (run.status === 'running' || run.status === 'awaiting-approval') continue;
      // The row already carries the restore point when one exists: the existence question is a field presence check,
      // never a second read of the baseline body (#588). Validation stays at the restore's own boundary.
      const restorable = rowHasRunBaseline(run);
      const fields = { createdAt: run.createdAt, feedback: previous.get(run.runId)?.feedback ?? null, status: run.status, cannotResume: run.cannotResume === true || goalOwned.has(run.runId), ...(run.outcome === undefined ? {} : { outcome: run.outcome }), restorable };
      const bare = (note: string | null): InterruptedRunView => ({ ...fields, runId: run.runId, intent: run.intent, applied: 0, total: 0, spend: null, resumable: false, note });
      // A settled run is never resumed, so its detail is display-only: it lists from its row alone, and the card in view
      // asks for the event-stream read itself (#588). An interrupted run keeps the eager read — it is the panel's offer,
      // there is almost never more than one, and its resume answer may not wait.
      if (run.status !== 'interrupted') {
        // A detail already read for this run survives the reload: reloading is what every settled turn does when it ends,
        // and dropping the detail would read the same stream again every time (#588).
        const held = previous.get(run.runId);
        views.push(held !== undefined && held.detailPending !== true
          ? { ...fields, runId: run.runId, intent: held.intent, applied: held.applied, total: held.total, spend: held.spend, resumable: false, note: held.note }
          : { ...bare(null), detailPending: true });
        continue;
      }
      let summary: RunSummary;
      try {
        summary = await this.summarizeLogged(run.runId);
      } catch {
        // A read that failed, or a document the project could not give: the run stays listed, and only the writer discards it.
        views.push(bare(unreadableLog()));
        continue;
      }
      if (run.schema !== RUN_LOG_VERSION || summary === undefined) {
        views.push(bare(t`This run’s log is damaged or was written by another version of Caotang, so it cannot be resumed.`));
        continue;
      }
      views.push({
        ...fields,
        runId: run.runId,
        ...this.detailOf(summary),
        resumable: run.status === 'interrupted' && !fields.cannotResume && summary.resumable,
        note: goalOwned.has(run.runId) ? t`This turn belongs to a goal. Resume the goal instead.` : run.status === 'interrupted' ? summary.note ?? null : null,
      });
    }
    if (superseded()) return;
    this.runHistoryLoad = { kind: 'ready' };
    const same = JSON.stringify(views) === JSON.stringify(this.state.interrupted);
    this.move({ type: 'interrupted', runs: views });
    if (!same || this.snapshotValue.runHistoryLoad.kind !== 'ready') this.bump();
  }

  private detailOf(summary: NonNullable<RunSummary>): Pick<InterruptedRunView, 'intent' | 'applied' | 'total' | 'spend'> {
    return {
      intent: summary.intent,
      applied: summary.applied,
      total: summary.total,
      spend: summary.spend === undefined ? null : { spend: summary.spend, limits: this.runLimits() },
    };
  }

  /**
   * A settled run's detail, read on demand for the card in view (#588): the event stream once, memoized while in flight,
   * merged into the run's row in the history. A read that fails is said on the card, and the run stays listed — only the
   * writer discards it.
   */
  async loadRunDetail(runId: string): Promise<void> {
    const flying = this.runDetailReads.get(runId);
    if (flying !== undefined) return flying;
    const read = (async (): Promise<void> => {
      const view = this.state.interrupted.find((row) => row.runId === runId);
      if (view === undefined || view.detailPending !== true) return;
      let patch: Partial<InterruptedRunView>;
      try {
        const summary = await this.summarizeLogged(runId);
        patch = summary === undefined
          ? { detailPending: false, note: t`This run’s log is damaged or was written by another version of Caotang.` }
          : { detailPending: false, ...this.detailOf(summary) };
      } catch {
        patch = { detailPending: false, note: unreadableLog() };
      }
      this.patchRun(runId, patch);
    })().finally(() => {
      this.runDetailReads.delete(runId);
    });
    this.runDetailReads.set(runId, read);
    return read;
  }

  /** A run's log read and checked against the project as it stands. Rejects when the log cannot be read. */
  protected async summarizeLogged(runId: string): Promise<RunSummary> {
    const tree = this.session.state.manifest.tree;
    return summarizeRun(await this.runLog.events(runId), (id) => this.session.state.documents.get(id)?.revision, {
      nameOf: (id) => tree.find((node) => node.id === id)?.title ?? id,
      structure: () => structureDigest(this.session.state.manifest),
    });
  }

  /** A run's logged events. Rejects when the log cannot be read or does not parse. */
  protected async loggedEvents(runId: string) {
    const parsed = parseRunEvents(await this.runLog.events(runId));
    if (!parsed.ok) throw new Error(parsed.detail);
    return parsed.events;
  }

  /** The runs that are a goal's iterations: the goal resumes them, never the run history. */
  private async goalOwnedRuns(): Promise<ReadonlySet<string>> {
    return new Set((await readGoalRuns(this.session.runtimeStore(), this.session.projectId)).flatMap((goal) => Array.isArray(goal.iterationRunIds) ? goal.iterationRunIds : []));
  }

  /** Changes one listed run's view, and tells the panel. */
  private patchRun(runId: string, patch: Partial<InterruptedRunView>): void {
    this.move({ type: 'interrupted', runs: this.state.interrupted.map((run) => run.runId === runId ? { ...run, ...patch } : run) });
    this.bump();
  }

  /** Takes the run's action lock, or says on its card why another action holds it. */
  private claimRunAction(runId: string, action: NonNullable<InterruptedRunView['pending']>): boolean {
    if (this.sessionSave.failure !== null && action !== 'export') {
      this.reportRunAction(runId, this.sessionSave.failure, 'error');
      return false;
    }
    if (this.busy || this.detached || !this.state.interrupted.some((run) => run.runId === runId)) {
      this.reportRunAction(runId, this.busy ? t`Another agent action is active. Wait for it to finish, then try again.` : t`That run is no longer in this project.`, 'error');
      return false;
    }
    this.message = null;
    this.patchRun(runId, { pending: action, feedback: null });
    return true;
  }

  private reportRunAction(runId: string, text: string, tone: 'error' | 'status'): void {
    if (tone === 'error') this.message = text;
    else this.announcement = text;
    this.patchRun(runId, { feedback: { text, tone } });
  }

  private releaseRunAction(runId: string): void {
    this.patchRun(runId, { pending: null });
    this.drainLater();
  }

  /** Runs `work` under a claimed run action: a failure is said on the run's card in the words `failed` gives, and the lock is let go. */
  private async holdingRun<T>(runId: string, work: () => Promise<T>, failed: (reason: string) => string): Promise<T | undefined> {
    try {
      return await work();
    } catch (error) {
      this.reportRunAction(runId, failed(messageOf(error)), 'error');
      return undefined;
    } finally {
      this.releaseRunAction(runId);
    }
  }

  async folderCopyEnabled(): Promise<boolean> {
    const consent = await activeAppDb()?.get<{ readonly folder?: DirectoryHandleLike }>(`run-copy:${this.session.projectId}`);
    const folder = this.session.folderBaseline()?.folder;
    return consent?.folder !== undefined && folder !== undefined && await isSameFolder(consent.folder, folder);
  }

  async setFolderCopy(enabled: boolean): Promise<void> {
    const db = activeAppDb();
    if (db === null) throw new Error(t`App settings are unavailable. The folder copy was not enabled.`);
    const folder = this.session.folderBaseline()?.folder;
    if (enabled && (folder === undefined || await folderWithPermission(folder) === null)) throw new Error(t`Save or open this project in a folder and allow write access first.`);
    const work = this.runCopyWork.then(async () => {
      if (enabled) await db.put(`run-copy:${this.session.projectId}`, { folder });
      else await db.delete(`run-copy:${this.session.projectId}`);
      if (enabled) await this.copyRunLogs();
      this.runCopyFailure = null;
      this.bump();
    });
    this.runCopyWork = work.catch(() => undefined);
    await work;
  }

  protected override async copyRunLogs(runId?: string): Promise<void> {
    if (!await this.folderCopyEnabled()) return;
    const folder = this.session.folderBaseline()?.folder;
    if (folder === undefined) throw new Error(t`No project folder is attached. Save or open this project in its folder first.`);
    const { writeRunLogMirror } = await import('./run-log-export.js');
    const rows = runId === undefined ? await readRuns(this.session.runtimeStore(), this.session.projectId) : [await readRun(this.session.runtimeStore(), runId)];
    for (const run of rows) {
      if (run === undefined || run.projectId !== this.session.projectId) continue;
      const events = await this.loggedEvents(run.runId);
      if (this.session.folderBaseline()?.folder !== folder) throw new Error(t`The attached project folder changed. Enable copying for the new folder explicitly.`);
      await writeRunLogMirror(folderArtifactFs(folder), run, events);
    }
    this.runCopyFailure = null;
  }

  async retryFolderCopy(): Promise<void> {
    const folder = this.session.folderBaseline()?.folder;
    if (folder === undefined || await folderWithPermission(folder) === null) throw new Error(t`Allow write access to the project folder, then retry the folder copy.`);
    const work = this.runCopyWork.then(() => this.copyRunLogs());
    this.runCopyWork = work.catch(() => undefined);
    await work;
    this.bump();
  }

  async exportRun(runId: string, format: 'jsonl' | 'markdown'): Promise<void> {
    if (!this.claimRunAction(runId, 'export')) return;
    await this.holdingRun(runId, async () => {
      const run = await readRun(this.session.runtimeStore(), runId);
      if (run?.projectId !== this.session.projectId) throw new Error(t`That run is no longer in this project.`);
      const events = await this.loggedEvents(runId);
      const { exportRunLog } = await import('./run-log-export.js');
      const output = exportRunLog(run, events);
      const outcome = await saveDownloadedFile(
        new TextEncoder().encode(output[format]),
        `${runId}.${format === 'markdown' ? 'md' : 'jsonl'}`,
        format === 'markdown' ? 'text/markdown' : 'application/x-ndjson',
      );
      const notSaved = fileNotSaved(outcome);
      if (notSaved !== null) {
        this.reportRunAction(runId, notSaved.text, notSaved.tone === 'error' ? 'error' : 'status');
        return;
      }
      this.reportRunAction(runId, t`The run log export is ready.`, 'status');
    }, (reason) => t`The run log could not be exported: ${{ reason }}. Try again, or keep the log here.`);
  }

  async prepareRunRestore(runId: string): Promise<{ readonly expected: string; readonly turns: number } | null> {
    if (!this.claimRunAction(runId, 'prepare')) return null;
    const prepared = await this.holdingRun(runId, async () => ({ expected: await this.session.prepareRunRestore(runId), turns: this.turnsStarted }),
      (reason) => t`The restore point could not be prepared: ${{ reason }}. Nothing was restored. Try again after saving the project.`);
    return prepared ?? null;
  }

  async restoreRun(runId: string, prepared: { readonly expected: string; readonly turns: number }): Promise<void> {
    if (!this.claimRunAction(runId, 'restore')) return;
    await this.holdingRun(runId, async () => {
      if (prepared.turns !== this.turnsStarted) throw new Error(t`Another turn started. Open the restore confirmation again.`);
      const outcome = await this.session.restoreRun(runId, prepared.expected, (groups) => this.noteRestored(groups));
      this.reportRunAction(runId, outcome.ok ? t`The project was restored to before this run. Conversation and recorded spend were kept.` : outcome.message, outcome.ok ? 'status' : 'error');
    }, (reason) => t`The restore could not finish: ${{ reason }}. Check the project’s save status before trying again.`);
    await this.loadInterrupted();
  }

  /**
   * Resumes an interrupted run. The writer's click calls it, and nothing else does. A card the run was showing comes back needing its own
   * Approve; a run that was waiting on the model asks it again, and the call the stop lost counts as spent against the run's limits.
   */
  async resumeRun(runId: string): Promise<TurnReport | null> {
    if (this.busy) return this.say(t`The agent is working on another turn. Resume the run when it has finished.`, null);
    const view = this.interrupted.find((entry) => entry.runId === runId);
    if (view === undefined || !view.resumable) return this.say(t`That run can no longer be resumed.`, null);
    if (!this.claimRunAction(runId, 'resume')) return null;
    // The resumed meter starts from the logged spend. A log that cannot be read gives no spend to start from, so the run is not resumed.
    let restoredSpend: BudgetSpend | undefined;
    let readError: string | undefined;
    let goalOwned = false;
    try {
      goalOwned = (await this.goalOwnedRuns()).has(runId);
      if (!goalOwned) restoredSpend = (await this.summarizeLogged(runId))?.restoredSpend;
    } catch (error) {
      readError = messageOf(error);
    }
    this.releaseRunAction(runId);
    if (this.detached) return null;
    if (goalOwned) return this.say(t`This turn belongs to a goal. Resume the goal instead.`, null);
    if (restoredSpend === undefined) {
      // A read that failed may work next time; a log that was read and cannot be summarized will not.
      return this.say(readError !== undefined
        ? t`The run log could not be read: ${readError}. The run was not resumed. Try again, or discard the log.`
        : t`This run’s log is damaged or was written by another version of Caotang, so the run was not resumed. You can discard the log.`, null);
    }
    this.announcement = t`Resuming the run.`;
    return this.turnWith(view.intent, { restoredSpend }, (agent, turn) => agent.resume(runId, turn));
  }

  /** "Discard log": deletes the run's log and nothing else. What the run wrote stays in the project. */
  async discardRun(runId: string, confirmedSessions?: number): Promise<void> {
    if (!this.claimRunAction(runId, 'discard')) return;
    const discarded = await this.holdingRun(runId, async () => {
      const count = await agentSessionReferences(this.session.runtimeStore(), this.session.projectId, runId);
      if (count > 0 && count !== confirmedSessions) throw new Error(t`This log belongs to ${{ count }} sessions. Open Discard log again to confirm removing the turn from all of them.`);
      await this.runLog.discard(runId);
      for (const row of this.conversations) if (row.turns.some((ref) => ref.runId === runId)) this.conversationAgents.delete(row.sessionId);
      await this.readConversations();
      const current = this.conversations.find((row) => row.sessionId === this.sessionId);
      if (current !== undefined) await this.showConversation(current);
      return true;
    }, (reason) => t`The run log could not be discarded: ${reason}`);
    if (discarded !== true) return;
    this.announcement = t`Run log discarded. What the agent wrote stays in the project.`;
    await this.loadInterrupted();
    this.bump();
  }
}

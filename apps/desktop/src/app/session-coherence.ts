/**
 * The session's findings file and its scans (coherence.md §3, §5–§8): the file the lifecycle attached, where it is saved, what the
 * Findings tab reads about it, and the deterministic scan, on the main thread or in the harness worker.
 */

import { t } from '@lingui/core/macro';
import { messageOf } from '@caotang/ids';
import { publishScan, scanTool, type CoherenceFile, type DeterministicCheckId, type ScanComputeOutcome, type ScanData, type ScopeSpec, type ToolFailure, type ToolResult } from '@caotang/coherence';
import { compileCodex, countMentions, type DocumentTerm } from '@caotang/codex';
import { InkCompilerNotLoaded } from '@caotang/dialogue';
import { dialogueFactsOf, excludedBy, projectScanInput, type Harness } from '@caotang/harness';
import type { CodexEntry, ProjectState } from '@caotang/store';

import type { DirectoryHandleLike } from './fs-access.js';
import { requestInkCompiler } from './ink-compiler.js';
import { SaveChannel } from './save-channel.js';
import type { HarnessWorkerHandle } from '../workers/harness-worker-port.js';

/* lingui-set comment="Interpolated values: error is why the findings file could not be saved." */

/** The folder's copy of the findings file was not written, while the browser's was (`CoherencePort.save`). The message says why, in words. */
export class CoherenceFolderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CoherenceFolderError';
  }
}

/**
 * Where a session's coherence file is written (coherence.md §3): the browser's copy, and the open folder's when one is
 * attached. `save` receives the file as it is when the save runs, so a save never writes an older state than the latest.
 */
export interface CoherencePort {
  storedText?(): string | null;
  restored?(text: string): Promise<void>;
  /** Saves `file` in the browser and in the attached folder. Throws a `CoherenceFolderError` when only the folder's copy was not written. */
  save(file: CoherenceFile): Promise<void>;
  /**
   * Makes an open folder a place the file is saved to from now on, and writes `file` into it now. The folder's own copy is read
   * first, and a copy that cannot be read is not written over: the call fails with the file named, and no folder is attached.
   */
  attachFolder(root: DirectoryHandleLike, file: CoherenceFile): Promise<void>;
}

/** What the writer chose for one scan on the Findings tab (coherence.md §6.2, §8): the scope and the checks. Both default. */
export interface ScanOptions {
  /** The writer agreed to a scope over the document guard, in the card (coherence.md §6.2). */
  readonly approvedLargeScope: boolean;
  /** Absent means the whole manuscript, as the scan has always run. */
  readonly scope?: ScopeSpec;
  /** Absent means every deterministic check. An empty list runs none, and the tab says so before it asks. */
  readonly checks?: readonly DeterministicCheckId[];
  /**
   * The documents a read rule keeps from the agent (`harness.withheld`), for a scan the agent's rules govern: they are left out like archived
   * ones and their dialogue is not read, so no finding quotes them. The writer's own scan on the Findings tab passes none.
   */
  readonly withheld?: ReadonlySet<string>;
}

/** What the findings tab says about the coherence file: whether it is attached and writable, what the load noticed, and
 * why the last save did not reach the browser or the folder. */
export interface CoherenceStatus {
  readonly attached: boolean;
  readonly writable: boolean;
  readonly notices: readonly string[];
  readonly saveFailure: string | null;
  readonly canRetrySave: boolean;
}

/** What the findings read of their session. */
export interface FindingsHost {
  readonly state: ProjectState;
  /** Whether a stale write stopped the session: it then writes nothing, the findings included (persistence.ts). */
  stopped(): boolean;
  /** The held file changed: save it and re-render, as after a command. */
  changed(): void;
  bump(): void;
  /** The agent's harness, once loaded: a scan the agent's read rules govern checks them again before it publishes. */
  harness(): Harness | undefined;
  /** Whether a model review is running, which a scan waits for. */
  reviewRunning(): boolean;
  worker(): HarnessWorkerHandle;
}

const refused = {
  noFile: (): ToolFailure => ({ ok: false, code: 'no-file', message: t`No findings file is open for this project.` }),
  closed: (): ToolFailure => ({ ok: false, code: 'closed', message: t`The project closed before the scan finished. Your findings are unchanged.` }),
  cancelled: (): ToolFailure => ({ ok: false, code: 'cancelled', message: t`The scan was cancelled. Your findings are unchanged.` }),
};

export class SessionFindings {
  /** The coherence file's write port, once the file is attached (coherence.md §3). */
  private port: CoherencePort | null = null;
  private writable = false;
  private notices: readonly string[] = [];
  /**
   * Why the last write of the findings into a folder the project was saved to failed. The browser's copy is unaffected, so this
   * is shown on the findings tab but does not make the save indicator read failed.
   */
  private folderFailure: string | null = null;
  /** The file as it was last queued for saving, as text: a save is queued only when the file has changed from it. */
  private queued: string | null = null;
  private scanController: AbortController | null = null;
  readonly saves = new SaveChannel('findings');

  constructor(private readonly host: FindingsHost) {}

  /**
   * Takes the coherence file as the lifecycle loaded and reconciled it. From now on the file is the state's own copy: the bus's
   * coherence commands change it in memory, and every change is saved through `port` (see `queueSave`).
   */
  attach(loaded: { readonly file: CoherenceFile; readonly writable: boolean; readonly notices: readonly string[] }, port: CoherencePort): void {
    this.host.state.coherence = loaded.file;
    this.port = port;
    this.writable = loaded.writable;
    this.notices = loaded.notices;
    this.queued = JSON.stringify(loaded.file);
    this.host.bump();
  }

  /**
   * The coherence file as the session holds it, or `undefined` when none is attached. The state carries the store's structural
   * type; every value in it came through `attach` or a scan, both of which hold a whole `CoherenceFile`, so the downcast is to the
   * type the value already is.
   */
  file(): CoherenceFile | undefined {
    return this.host.state.coherence as CoherenceFile | undefined;
  }

  restoreText(fallback: string | null): string | null {
    if (this.port !== null && !this.writable) throw new Error(t`The findings file is read-only. Reopen the project with a readable findings file before restoring a run.`);
    if (this.port?.storedText !== undefined) return this.port.storedText();
    return fallback;
  }

  async acknowledgeRestore(text: string): Promise<void> {
    await this.port?.restored?.(text);
    this.queued = null;
  }

  status(): CoherenceStatus {
    const failure = this.saves.getSnapshot().failure;
    return {
      attached: this.host.state.coherence !== undefined,
      writable: this.writable,
      notices: this.notices,
      saveFailure: failure ?? this.folderFailure,
      canRetrySave: failure !== null && !this.host.stopped(),
    };
  }

  /** The port, when the file is attached and may be written now. */
  private writablePort(): CoherencePort | null {
    if (this.host.stopped() || this.host.state.coherence === undefined || !this.writable) return null;
    return this.port;
  }

  /**
   * Queues a save when the coherence file has changed since it was last queued. A body write does not change it, so typing
   * never saves the file. The save runs after the ones before it and never throws: a failure is kept for the findings tab,
   * and the file counts as not queued again, so the next command of any kind (typing included) tries the save again.
   */
  queueSave(): void {
    const port = this.writablePort();
    if (port === null) return;
    const signature = JSON.stringify(this.host.state.coherence);
    if (signature === this.queued) return;
    this.queued = signature;
    void this.saves.enqueue(async () => {
      const file = this.file();
      if (file === undefined) return null;
      try {
        await port.save(file);
        return null;
      } catch (error) {
        // Unless a newer file has been queued behind this one, the next change queues this file again.
        if (this.queued === signature) this.queued = null;
        if (error instanceof CoherenceFolderError) {
          // The browser's copy was saved; the folder's was not, and the findings tab says why.
          this.folderFailure = t`Your findings could not be saved to the folder: ${{ error: error.message }}`;
          return null;
        }
        return t`Your findings could not be saved in this browser: ${{ error: messageOf(error) }}`;
      }
    });
  }

  /**
   * Makes a folder a place the findings file is saved to, and writes the file into it now. Called when the writer saves the
   * project to a folder, so the folder's copy of the findings is current from then on. The write waits behind the saves queued
   * before it, so two writes to the file never run at once, and a file that is not writable is not written to a folder either.
   */
  async attachFolder(root: DirectoryHandleLike): Promise<void> {
    const port = this.writablePort();
    if (port === null) return;
    await this.saves.enqueue(async () => {
      const file = this.file();
      if (file === undefined) return null;
      try {
        await port.attachFolder(root, file);
        this.folderFailure = null;
      } catch (error) {
        this.folderFailure = t`Your findings could not be saved to the folder: ${{ error: messageOf(error) }}`;
      }
      return this.saves.getSnapshot().failure;
    });
  }

  /**
   * The deterministic scan over the manuscript (coherence.md §5.1, §7 tool 15): the checks run, the findings are upserted and
   * the run is recorded. The scan appends derived state and is not a command (command-bus §9), so it changes no manuscript
   * text. A scope over the guard is refused until the writer approves it, which the caller passes as `approvedLargeScope`.
   */
  scan(options: ScanOptions): ToolResult<ScanData> {
    const file = this.file();
    if (file === undefined) return refused.noFile();
    const { state } = this.host;
    // The scope and the checks are the writer's choice on the Findings tab, and default to the whole manuscript and every
    // check. The dialogue facts are the branch checks' input (coherence.md §5.1, dialogue-narrative.md §5), read here so a scan
    // of the open project always sees the containers as they are now.
    const params: Record<string, unknown> = { scope: options.scope ?? { mode: 'full' } };
    if (options.checks !== undefined) params['checks'] = [...options.checks];
    // The branch checks compile Ink, which needs the compiler loaded. A scan that cannot compile says so and runs nothing, rather than
    // reporting a project with no branch findings.
    const projected = options.withheld === undefined ? undefined : projectScanInput(state, file, options.withheld, options.scope);
    const view = projected?.state ?? state;
    let dialogue: ReturnType<typeof dialogueFactsOf>;
    try {
      dialogue = dialogueFactsOf(view);
    } catch (error) {
      if (!(error instanceof InkCompilerNotLoaded)) throw error;
      void requestInkCompiler();
      return { ok: false, code: 'ink-loading', message: t`The Ink compiler is still loading, so the dialogue checks cannot run yet. Run the scan again in a moment.` };
    }
    const result = scanTool(params, {
      state: view,
      file,
      excludedDocIds: projected?.excludedDocIds,
      now: new Date(),
      detector: countInEntries,
      approvedLargeScope: options.approvedLargeScope,
      dialogue,
      ...(excludedBy(options.withheld) === undefined ? {} : { isExcluded: excludedBy(options.withheld) }),
    });
    this.publish(result);
    return result;
  }

  inFlight(): boolean {
    return this.scanController !== null;
  }

  cancel(): void {
    this.scanController?.abort();
  }

  /** `scan` in the harness worker, cancellable, and refused when what it read changed while it ran. */
  async scanAsync(options: ScanOptions, signal?: AbortSignal): Promise<ToolResult<ScanData>> {
    if (this.host.stopped()) return refused.closed();
    const file = this.file();
    if (file === undefined) return refused.noFile();
    if (this.scanController !== null) return { ok: false, code: 'busy', message: t`A scan is already running. Wait for it to finish, or cancel it.` };
    if (this.host.reviewRunning()) return { ok: false, code: 'busy', message: t`A review is running. Wait for it to finish before scanning.` };

    const controller = new AbortController();
    this.scanController = controller;
    this.host.bump();
    const onExternalAbort = (): void => controller.abort();
    signal?.addEventListener('abort', onExternalAbort, { once: true });
    if (signal?.aborted === true) controller.abort();

    const { state } = this.host;
    const scope = options.scope;
    const params: Record<string, unknown> = { scope: scope?.mode === 'doc' ? { mode: 'doc', docIds: [...scope.docIds] } : { mode: scope?.mode ?? 'full' } };
    if (options.checks !== undefined) params['checks'] = [...options.checks];
    const withheld = options.withheld === undefined ? undefined : new Set(options.withheld);
    const readPolicy = withheld === undefined ? undefined : this.host.harness()?.readPolicy();
    try {
      if (controller.signal.aborted) return refused.cancelled();
      const signature = JSON.stringify(file);
      const capturedScope = params['scope'] as ScopeSpec;
      const projected = projectScanInput(state, file, withheld, capturedScope);
      const inputVersion = (input: typeof projected): string => JSON.stringify({
        manifest: input.state.manifest,
        documents: [...input.state.documents].map(([id, document]) => [id, document.revision]),
        excludedDocIds: input.excludedDocIds,
      });
      const version = inputVersion(projected);
      let outcome: ScanComputeOutcome;
      try {
        outcome = await this.host.worker().scan(
          { ...projected, params, ...(options.approvedLargeScope ? { approvedLargeScope: true } : {}) },
          controller.signal,
        );
      } catch {
        if (controller.signal.aborted) return refused.cancelled();
        return { ok: false, code: 'worker-unavailable', message: t`The scan could not run in the background. Nothing was written. Try again, or reopen the project in a browser with worker support.` };
      }
      if (controller.signal.aborted) return refused.cancelled();
      if (this.host.stopped()) return refused.closed();
      if (JSON.stringify(this.file()) !== signature) return { ok: false, code: 'stale', message: t`The findings changed while this scan ran. Run the scan again to see the current result.` };
      if (withheld !== undefined) {
        const live = this.host.harness()?.withheld('coherence.scan');
        if (this.host.harness()?.readPolicy() !== readPolicy || live === undefined || live.size !== withheld.size || [...withheld].some((id) => !live.has(id))) {
          return { ok: false, code: 'stale', message: t`The read rules changed while this scan ran. Run the scan again to see the current result.` };
        }
      }
      if (inputVersion(projectScanInput(state, file, withheld, capturedScope)) !== version) return { ok: false, code: 'stale', message: t`The project changed while this scan ran. Run the scan again to see the current result.` };
      if (!outcome.ok) return outcome;
      const result = publishScan(outcome, { state, file, now: new Date() });
      this.publish(result);
      return result;
    } finally {
      signal?.removeEventListener('abort', onExternalAbort);
      this.scanController = null;
      this.host.bump();
    }
  }

  /** A scan that wrote a new file makes it the held one, saved like every other coherence change. */
  private publish(result: ToolResult<ScanData>): void {
    if (!result.ok || result.file === undefined) return;
    this.host.state.coherence = result.file;
    this.host.changed();
  }
}

/**
 * The mention counts of one body against the codex, for a scan: the codex's own detector, run over the text, with the spellings
 * the body adds (a screenplay's cue names). A scan has no per-document cache of its own, so it counts here.
 */
function countInEntries(body: string, entries: readonly CodexEntry[], terms: readonly DocumentTerm[] = []): ReadonlyMap<string, number> {
  return countMentions(body, compileCodex(entries), terms);
}

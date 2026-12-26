/**
 * The session's exporter (exporter.md §4–§5): a separate download loaded at the first compile or folder attach, the port the registry's
 * `export.compile` reaches it through, the project's export hooks around a writer's compile, and the export baseline of a bundle.
 */

import { t } from '@lingui/core/macro';
import { err, refusal, type Command, type CommandError, type ExecutionOutcome, type Result } from '@caotang/bus';
import type { EmitFailure, ExportJob, ExportPreview, ExportPreviewRequest, ExportProof, ExporterService } from '@caotang/exporter';
import { blockOf, createHookRunner, exportHookNodes, hookMessages, type HookRun } from '@caotang/harness';
import type { ExportCommandPort, ProjectState } from '@caotang/store';

import type { ExportStore } from './exports.js';
import { requestInkCompilerFor } from './ink-compiler.js';
import type * as LazyExporter from './lazy-exporter.js';
import type { ProjectAssets } from './project-assets.js';
import { retryingImport } from './retrying-import.js';
import { exportNotReady, type SessionPictures } from './session-pictures.js';

/**
 * What the compile dialog shows for a blocking `export.before` hook: the hook's sentence and, when the check gave one, its
 * detail lines (a coherence check's findings) after it. The detail never rides in the decision's reason, so a refusal handed
 * to the model still carries counts and titles only (hooks.md §5).
 */
function blockedText(run: HookRun): string {
  const said = hookMessages([run]).join(' ');
  const lines = (run.detail ?? '')
    .split('\n')
    .map((line) => line.replace(/^- /, '').trim())
    .filter((line) => line !== '');
  return lines.length === 0 ? said : `${said} ${lines.join(' ')}`;
}

/** What the exporter reads of its session. */
export interface ExportsHost {
  readonly state: ProjectState;
  readonly exports: ExportStore;
  readonly assets: ProjectAssets;
  readonly pictures: SessionPictures;
}

export class SessionExports {
  /** The exporter (lazy-exporter.ts), or `null` until the first compile or a folder's attach has loaded it. */
  private service: ExporterService | null = null;
  /** The download; one that failed is not kept, so the next compile asks for it again. */
  private readonly module = retryingImport<typeof LazyExporter>(() => import('./lazy-exporter.js'));
  /** What the project's `export.after` hooks say, for the compile that runs now; `undefined` outside a hooked compile. */
  private hookNotes: (() => readonly string[]) | undefined;
  /** The project as it stood when the writer last had a copy of it (`mark`), as a signature (`changedSinceMark`). */
  private baseline: string | null = null;

  constructor(private readonly host: ExportsHost) {}

  /**
   * The registry's exporter port: this one function, which always asks the current exporter, so attaching a folder swaps the exporter
   * behind it and the registry the harness holds never goes stale. A compile that reaches it before the exporter has loaded is refused
   * as not ready yet, and starts the load.
   */
  readonly port: ExportCommandPort = {
    compile: (state, request) => {
      const service = this.service;
      if (service === null) {
        void this.load().catch(() => undefined);
        throw exportNotReady();
      }
      return service.commandPort().compile(state, { ...request, ...(this.hookNotes === undefined ? {} : { notes: this.hookNotes }) });
    },
  };

  /**
   * Runs `execute` with the project's export hooks around a writer's compile: an `export.before` hook that blocks refuses it unless the
   * writer chose Compile anyway, and the compile's notes carry what the `export.before` and `export.after` hooks said.
   */
  withHooks(command: Command, compileAnyway: boolean, execute: () => Result<ExecutionOutcome, CommandError>): Result<ExecutionOutcome, CommandError> {
    const { state } = this.host;
    const exporting = command.issuedBy === 'user' && (command.name === 'export.compile' || command.name === 'export.compileSelection');
    const runner = exporting && (state.manifest.agent?.hooks?.length ?? 0) > 0 ? createHookRunner(() => state.manifest.agent?.hooks, { state }) : undefined;
    const params = command.params as Readonly<Record<string, unknown>>;
    const input = { issuedBy: 'user' as const, tool: 'export.compile', params, affected: runner === undefined ? [] : exportHookNodes(state, params) };
    const runs: HookRun[] = [...(runner?.run({ ...input, event: 'export.before' }) ?? [])];
    const blocked = blockOf(runs);
    const previous = this.hookNotes;
    this.hookNotes = runner === undefined ? undefined : () => {
      runs.push(...runner.run({ ...input, event: 'export.after' }));
      return hookMessages(runs);
    };
    try {
      return blocked !== undefined && !compileAnyway
        ? err(refusal('permission-denied', blockedText(blocked), { correctiveHint: t`change the hook in Settings › Hooks, or choose Compile anyway for this export`, details: { hookBlocked: true } }))
        : execute();
    } finally {
      this.hookNotes = previous;
    }
  }

  private make(module: typeof LazyExporter): ExporterService {
    const { host } = this;
    return module.exporterFor(() => host.state, host.exports, host.assets, () => host.pictures.forExport());
  }

  /**
   * The exporter, loaded on first use: its download holds the renderers, which nothing before the first compile needs. A folder attached
   * before it is loaded is already in the export store, so the first exporter lists `exports/` with the folder's files in it.
   */
  async load(): Promise<ExporterService> {
    const module = await this.module();
    this.service ??= this.make(module);
    return this.service;
  }

  /**
   * After a folder is attached: an exporter that was already made has listed `exports/` without the folder, so it is made again. One
   * that was never loaded is made, later, over the store the folder is already in. One whose load failed is tolerated: the next compile
   * loads it again.
   */
  async remake(): Promise<void> {
    const started = this.module.started();
    const loaded = started === null ? null : await started.catch(() => null);
    if (loaded !== null) this.service = this.make(loaded);
  }

  /**
   * Resolves when the exporter has listed `exports/`, and the project's images are listed again. A compile waits for it, because the
   * names it reserves come from that listing and the images it names come from the one just read.
   */
  async ready(): Promise<void> {
    // The Ink story and the dialogue tables compile the containers' Ink, which needs the compiler (ink-compiler.ts).
    await requestInkCompilerFor(this.host.state);
    await this.host.pictures.refresh();
    await (await this.load()).ready();
  }

  /** Resolves when the exporter that is made has listed `exports/`; at once when none is. */
  async listed(): Promise<void> {
    await this.service?.ready();
  }

  /**
   * The Draft of a compile (exporter.md §4): what the same request would write and leave out, from the project as it is now. A read: no bus
   * command runs, so there is no gate, activity row or undo entry, and nothing is written to `exports/` or the compile log. A media format
   * renders in its plan, so its gates and counts are only as current as `ready` (the Ink compiler, the image listing).
   */
  preview(request: ExportPreviewRequest): ExportPreview {
    if (this.service === null) throw new Error('The exporter is not loaded yet: await session.exportsReady() first.');
    return this.service.preview(request);
  }

  /**
   * The Proof of a compile (exporter.md §4): the file the same request would write, made by the compile's own plan and renderer, for a format
   * whose file is text; a binary format has none. A read, like `preview`: no bus command, gate, activity row or undo entry, and nothing is
   * written to `exports/` or the compile log.
   */
  async proof(request: ExportPreviewRequest): Promise<ExportProof> {
    return (await this.load()).proof(request);
  }

  /** Resolves when every queued export write has settled, so the bytes of a finished compile are in the store. */
  idle(): Promise<void> {
    return this.service?.idle() ?? Promise.resolve();
  }

  async jobSettled(id: string): Promise<ExportJob> {
    return (await this.load()).settled(id);
  }

  /** The export jobs that failed, oldest first. An export that wrote nothing has its reason here. */
  failures(): readonly EmitFailure[] {
    return this.service?.failures() ?? [];
  }

  /**
   * Records that the writer has a copy of the project as it stands: a bundle was just made, or the project was just opened.
   * `changedSinceMark` is measured from here.
   */
  mark(): void {
    this.baseline = this.signature();
  }

  /**
   * Whether the project has changed since `mark` last ran. `false` before the first mark, so a session nobody has taken a baseline
   * for is never nagged to export. Across a reload there is no baseline (the copy the browser holds is not a copy the writer made),
   * which is the limit of this check.
   */
  changedSinceMark(): boolean {
    return this.baseline !== null && this.baseline !== this.signature();
  }

  /** What makes two states the same project for the export check: the manifest, every body and revision, and the findings. */
  private signature(): string {
    const { state } = this.host;
    const documents = [...state.documents.values()]
      .map((doc) => [doc.id, doc.revision, doc.body] as const)
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    return JSON.stringify([state.manifest, documents, state.coherence ?? null]);
  }
}

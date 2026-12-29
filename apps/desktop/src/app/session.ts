/**
 * One open project as the app sees it: every command, read and lifecycle step a view or the agent controller asks of it. The wiring
 * behind them (the bus, the undo store and log, the autosave, the persistence, the pending journal, the save state and the close) is
 * `SessionCore` (session-core.ts); undo, findings, pictures and exports are their own modules, and ProjectSession reaches each through
 * the part of the session it lends them.
 */

import { t } from '@lingui/core/macro';
import { type CoherenceFile, type ScanData, type ToolResult } from '@caotang/coherence';
import {
  err,
  executeAsync,
  type CommandError,
  type CommandParams,
  type ExecutionOutcome,
  type MacroDraft,
  type ProjectMacro,
  type ResearchGapParams,
  type ResearchSaveParams,
  type RestorePlan,
  type Result,
  type UndoOutcome,
} from '@caotang/bus';
import {
  readSessions,
  isBodyType,
  type RelinkPlan,
  type RetentionRoot,
  type SweepPreview,
  type PermissionRule,
  type SessionRecord,
  type StagedSourceExtraction,
} from '@caotang/store';
import type { EmitFailure, ExportJob, ExportPreview, ExportPreviewRequest, ExportProof } from '@caotang/exporter';
import { checkMacro, createHookRunner, macroPin, dialogueFactsOf, hookMessages, type GoalOptions, type PictureOutbox, type SourcedRule, type TranscriptionGenerationInput } from '@caotang/harness';
import type { McpClient, UntrustedResource } from '@caotang/mcp-client';
import type { SkillFile } from '@caotang/skills';
import { carriedNotices, readCarriedState, type CarriedNoticeView } from './carried-extensions.js';

import { resizePictureInBrowser } from './picture-transcoder.js';
import type * as RecoveryModule from './run-recovery.js';
import { runRecoveryUrl } from './run-recovery-url.js';
import { withAccess, type AgentAccess } from './agent-rules-model.js';
import type { runPictureTranscription } from '../media/picture-transcription.js';
import { coverFileHeld } from './project-assets.js';
import { skillsView, type SkillsView } from './skills-model.js';
import type { DirectoryHandleLike } from './fs-access.js';
import type { TasksHome } from './tasks-io.js';

import { OfficeImportError } from './source-office-error.js';
import { retryingImport } from './retrying-import.js';
import { type CoherencePort, type CoherenceStatus, type ScanOptions } from './session-coherence.js';
import { type RestoreResult, type SessionUndoOutcome } from './session-undo.js';
import type { FolderBaseline } from './session-types.js';
import { SessionCore, userCommand } from './session-core.js';

export type { SaveState } from './save-channel.js';
export { CoherenceFolderError, type CoherencePort, type CoherenceStatus, type ScanOptions } from './session-coherence.js';
export type { RestoreResult, SessionUndoOutcome } from './session-undo.js';
export type { Durability, FolderBaseline, RejectedDispatch, SessionCoherence, SessionOptions, WrittenBody } from './session-types.js';

let recoveryFailures = 0;

/** The run-recovery download; a retry after a failure asks for a fresh URL, so a cached failed response is not served again. */
function importRunRecovery(): Promise<typeof RecoveryModule> {
  if (recoveryFailures === 0 || runRecoveryUrl === undefined) return import('./run-recovery.js');
  const url = new URL(runRecoveryUrl, import.meta.url);
  url.searchParams.set('retry', String(recoveryFailures));
  return import(/* @vite-ignore */ url.href) as Promise<typeof RecoveryModule>;
}

export class ProjectSession extends SessionCore {
  /** The run-recovery helper (run-recovery.ts), a separate download made on the first run restore or baseline. */
  private readonly recovery = retryingImport(() =>
    importRunRecovery()
      .then(({ RunRecovery }) => new RunRecovery(this, this.persistence, this.undoRetention, (id) => { this.history.undoNow(id); }, this.registry))
      .catch((error: unknown) => {
        recoveryFailures += 1;
        throw error;
      }),
  );
  /** What the open folder's copy said when this session last loaded it or saved to it, and the folder it was in (`setFolderBaseline`). */
  private folderCopy: FolderBaseline | null = null;
  /** How many writes this session has outstanding into its folder copy, and what to resolve when the last of them ends. */
  private folderWrites = 0;
  private readonly folderWriteEnds = new Set<() => void>();
  /** The project this one is a separate copy of, when an import or folder open made it with a fresh id (`setCopiedFrom`). */
  private copiedFromId: string | null = null;

  /** The transient hand-off between the picture view host and this project's agent session; available once `harnessReady` has resolved. */
  get pictureOutbox(): PictureOutbox {
    return this.loadedHarness().pictureOutbox;
  }

  /** Runs the approved transcription reads against this project's stored bytes; the loop supplies its budgeted model calls. */
  async transcribePictures(input: TranscriptionGenerationInput): ReturnType<typeof runPictureTranscription> {
    const { runPictureTranscription: run } = await import('../media/picture-transcription.js');
    return run({
      ...input,
      state: this.state,
      assets: this.assets,
      ...(typeof createImageBitmap === 'function' ? { resize: resizePictureInBrowser } : {}),
    });
  }

  /** Writes source shelf annotations through the command bus. Their apply is asynchronous because it validates the shelf before writing it. */
  annotateSource(params: CommandParams['source.annotate']): Promise<Result<ExecutionOutcome, CommandError>> {
    return this.dispatchAsync('source.annotate', params);
  }

  /** Re-extracts one source's reading projection through the command bus (§5.4). */
  retextSource(params: CommandParams['source.retext']): Promise<Result<ExecutionOutcome, CommandError>> {
    return this.dispatchAsync('source.retext', params);
  }

  /** Re-points one source annotation's anchor at a passage of the current projection through the command bus (§5.5). */
  reanchorSource(params: CommandParams['source.reanchor']): Promise<Result<ExecutionOutcome, CommandError>> {
    return this.dispatchAsync('source.reanchor', params);
  }

  /** Renames one source through the command bus. */
  renameSource(params: CommandParams['source.rename']): Promise<Result<ExecutionOutcome, CommandError>> {
    return this.dispatchAsync('source.rename', params);
  }

  /** Writes one source's editable metadata through the command bus. */
  setSourceMeta(params: CommandParams['source.setMeta']): Promise<Result<ExecutionOutcome, CommandError>> {
    return this.dispatchAsync('source.setMeta', params);
  }

  saveHookWarnings(): readonly string[] {
    return hookMessages(createHookRunner(() => this.state.manifest.agent?.hooks, { state: this.state }).run({
      event: 'project.save', issuedBy: 'user', tool: '', params: {}, affected: this.state.manifest.tree.filter((node) => node.type === 'document').map((node) => node.id),
    }));
  }

  /* ------------------------------------------------------------------ *
   * Writing sessions (sessions.jsonl)
   * ------------------------------------------------------------------ */

  /** Words written so far in the open sitting, net per document (sessions.ts). Zero when no sitting is open. */
  sittingWords(): number {
    return this.sitting.pending()?.wordsWritten ?? 0;
  }

  /** Whether a writing session is open right now. */
  sittingOpen(): boolean {
    return this.sitting.isOpen();
  }

  /* ------------------------------------------------------------------ *
   * Imports: covers, sources and pictures, staged and named by their command
   * ------------------------------------------------------------------ */

  /**
   * Imports an image as the project's cover (`project.importAsset`, the one asynchronous command). The bytes are staged and
   * the command names them, so an image is never a param: a param is JSON and would be copied into the undo group. A
   * refusal is kept for the status line, as every dispatch's is, and a success changes the cover in one undo group.
   */
  importCover(bytes: Uint8Array): Promise<Result<ExecutionOutcome, CommandError>> {
    return this.dispatchAsync('project.importAsset', { stagingId: this.assetStaging.stage(bytes), target: 'cover' }, { refreshAssets: true });
  }

  /**
   * Extracts one chosen PDF in the source worker and stages its bytes and projection for a later `source.import`. The token is
   * scoped to this project and never becomes a command param; the UI owns retry and discard because a failed write leaves it usable.
   */
  async stageSourcePdf(bytes: Uint8Array, signal?: AbortSignal): Promise<string> {
    return (await this.stageSourcePdfWithExtraction(bytes, signal)).stagingId;
  }

  /** `stageSourcePdf` that also hands the extraction back, for the re-extraction plan the inspector confirms before dispatching (§5.4). */
  async stageSourcePdfWithExtraction(bytes: Uint8Array, signal?: AbortSignal): Promise<{ readonly stagingId: string; readonly extraction: StagedSourceExtraction }> {
    if (this.sourcePdfHost === null) {
      const module = await import('../source-pdf/host.js');
      this.sourcePdfHost ??= new module.SourcePdfHost();
    }
    const extraction = await this.sourcePdfHost.extract(bytes, signal);
    return { stagingId: this.sourceStaging.stage({ bytes, kind: 'pdf', extraction }), extraction };
  }

  /**
   * Reads one chosen plain-text file into blocks and stages it for a later `source.import` (sources-and-evidence.md §2.5). The
   * readers the import preview uses are pure, so no worker is needed; an undecodable encoding reads as the detection's best
   * candidate, the same pick the import preview pre-selects.
   */
  async stageSourceText(bytes: Uint8Array): Promise<string> {
    const { decodePlainText, plainTextBlocks } = await import('@caotang/import-read/text');
    let decoded = decodePlainText(bytes);
    if (decoded.status === 'ask') {
      // The import dialog cannot pick an encoding in this slice, so the detection's best candidate reads the file —
      // the same pick the import preview pre-selects in its picker.
      if (decoded.suggested === undefined) throw new Error('the encoding of this text file cannot be read');
      decoded = decodePlainText(bytes, { encoding: decoded.suggested });
    }
    if (decoded.status !== 'decoded') throw new Error('the text file could not be read');
    const read = plainTextBlocks(decoded.text);
    const { projectionFromBlocks } = await import('@caotang/sources');
    const extraction: StagedSourceExtraction = {
      projection: projectionFromBlocks(read.doc.blocks, 'plaintext-1'),
      metadata: {},
      scan: false,
    };
    return this.sourceStaging.stage({ bytes, kind: 'text', extraction });
  }

  /**
   * Reads one chosen HTML page into blocks and stages it for a later `source.import` (sources-and-evidence.md §2.5). The walk is the
   * same XHTML walker the import preview uses — no script runs, no image is fetched — but a source keeps only the text: pictures
   * are not resolved because the projection never quotes them. The encoding follows the plain-text rule: what decodes straight
   * decodes, an exotic encoding reads as the detection's suggested candidate, and what even that cannot read is refused.
   */
  async stageSourceHtml(bytes: Uint8Array): Promise<string> {
    const { decodePlainText } = await import('@caotang/import-read/text');
    const { htmlToBlocks } = await import('@caotang/import-html');
    let decoded = decodePlainText(bytes);
    if (decoded.status === 'ask') {
      if (decoded.suggested === undefined) throw new Error('the encoding of this HTML file cannot be read');
      decoded = decodePlainText(bytes, { encoding: decoded.suggested });
    }
    if (decoded.status !== 'decoded') throw new Error('the HTML file could not be read');
    const walked = htmlToBlocks(decoded.text);
    if (!walked.ok) throw new Error('the HTML file could not be read');
    // The page's <title> is the source's title metadata, as the import preview's reader answers it; the file name is the fallback.
    const titleMatch = decoded.text.match(/<title[^>]*>([\s\S]*?)<\/title>/iu);
    const title = (titleMatch?.[1] ?? '').replace(/\s+/gu, ' ').trim();
    const { projectionFromBlocks } = await import('@caotang/sources');
    const extraction: StagedSourceExtraction = {
      projection: projectionFromBlocks(walked.value.blocks, 'xhtml-walker-1'),
      metadata: title === '' ? {} : { title },
      scan: false,
    };
    return this.sourceStaging.stage({ bytes, kind: 'html', extraction });
  }

  /**
   * Stages an EPUB for the shelf (sources-and-evidence.md §2.5): the shared EPUB reader walks the spine in reading
   * order — no script runs, no picture is fetched — and its blocks are the projection, so the block reader, the
   * highlights and the agent's tools work as they do for any block source. The book's title names the source. A
   * DRM-protected book is refused with the protection named; what the reader cannot parse is refused unread.
   */
  async stageSourceEpub(bytes: Uint8Array): Promise<string> {
    const { readEpub } = await import('@caotang/import-epub');
    const result = await readEpub(bytes);
    if (!result.ok) {
      if (result.error.kind === 'drm') throw new Error('This ebook is protected by DRM, so it cannot be read.');
      throw new Error('The ebook could not be read.');
    }
    const { projectionFromBlocks } = await import('@caotang/sources');
    const extraction: StagedSourceExtraction = {
      projection: projectionFromBlocks(result.value.document.blocks, 'epub-1'),
      metadata: result.value.title === '' ? {} : { title: result.value.title },
      scan: false,
    };
    return this.sourceStaging.stage({ bytes, kind: 'epub', extraction });
  }

  /**
   * Stages an RTF file for the shelf (sources-and-evidence.md §2.5): the shared RTF reader answers its blocks — the
   * same reader the manuscript import uses — and they are the projection, so the block reader, the highlights and the
   * agent's tools work as they do for any block source. RTF carries no script and fetches nothing. What the reader
   * cannot parse is refused with its reason.
   */
  async stageSourceRtf(bytes: Uint8Array): Promise<string> {
    const { readRtf } = await import('@caotang/import-rtf');
    const result = readRtf(bytes);
    if (!result.ok) throw new Error(result.error.message);
    const { projectionFromBlocks } = await import('@caotang/sources');
    const extraction: StagedSourceExtraction = {
      projection: projectionFromBlocks(result.value.document.blocks, 'rtf-1'),
      metadata: {},
      scan: false,
    };
    return this.sourceStaging.stage({ bytes, kind: 'rtf', extraction });
  }

  /**
   * Stages a Word file for the shelf (sources-and-evidence.md §2.5): the shared Word reader answers its blocks — the
   * same reader the manuscript import uses — and they are the projection, so the block reader, the highlights and the
   * agent's tools work as they do for any block source. The reader's title and author name the source. What the
   * reader cannot parse is refused with its reason.
   */
  async stageSourceDocx(bytes: Uint8Array): Promise<string> {
    const { readDocx } = await import('@caotang/import-docx');
    const result = await readDocx(bytes);
    if (!result.ok) {
      if (result.error.kind === 'not-docx') throw new OfficeImportError('not-docx');
      if (result.error.kind === 'empty') throw new OfficeImportError('empty-docx', result.error.message ?? 'empty-docx');
      throw new Error(result.error.message);
    }
    const { projectionFromBlocks } = await import('@caotang/sources');
    const title = result.value.title.trim();
    const author = result.value.author.trim();
    const projection = projectionFromBlocks(result.value.document.blocks, 'docx-1');
    if (projection.blocks === undefined || projection.blocks.length === 0) throw new OfficeImportError('empty-docx');
    const extraction: StagedSourceExtraction = {
      projection,
      metadata: { ...(title === '' ? {} : { title }), ...(author === '' ? {} : { authors: [author] }) },
      scan: false,
    };
    return this.sourceStaging.stage({ bytes, kind: 'docx', extraction });
  }

  /**
   * Stages an OpenDocument file for the shelf (sources-and-evidence.md §2.5): the shared OpenDocument reader answers
   * its blocks — the same reader the manuscript import uses — and they are the projection, so the block reader, the
   * highlights and the agent's tools work as they do for any block source. The reader's title and author name the
   * source. What the reader cannot parse is refused with its reason.
   */
  async stageSourceOdt(bytes: Uint8Array): Promise<string> {
    const { readOdt } = await import('@caotang/import-odt');
    const result = await readOdt(bytes);
    if (!result.ok) {
      if (result.error.kind === 'not-odt') throw new OfficeImportError('not-odt');
      if (result.error.kind === 'empty') throw new OfficeImportError('empty-odt');
      throw new Error(result.error.message);
    }
    const { projectionFromBlocks } = await import('@caotang/sources');
    const title = result.value.title.trim();
    const author = result.value.author.trim();
    const projection = projectionFromBlocks(result.value.document.blocks, 'odt-1');
    if (projection.blocks === undefined || projection.blocks.length === 0) throw new OfficeImportError('empty-odt');
    const extraction: StagedSourceExtraction = {
      projection,
      metadata: { ...(title === '' ? {} : { title }), ...(author === '' ? {} : { authors: [author] }) },
      scan: false,
    };
    return this.sourceStaging.stage({ bytes, kind: 'odt', extraction });
  }

  /** Lets go of staged source PDFs: the writer cancelled, or the import was refused for good. Safe for an id already imported. */
  discardStagedSources(ids: readonly string[]): void {
    this.sourceStaging.discard(ids);
  }

  /**
   * Imports staged source PDFs through the command bus. One file is one `source.import`; several are the batch's all-or-nothing
   * undo group. A refusal is kept for the status line, as every dispatch's is, and a failed write leaves its token retryable.
   */
  async importStagedSources(items: readonly { readonly stagingId: string; readonly fileName: string; readonly via?: 'file' | 'drop' | 'import' }[]): Promise<Result<ExecutionOutcome, CommandError>> {
    const first = items[0];
    if (first === undefined) throw new Error('at least one staged source is required');
    const item = ({ stagingId, fileName, via }: (typeof items)[number]) => ({ stagingId, fileName, ...(via === undefined ? {} : { via }) });
    return items.length === 1
      ? this.dispatchAsync('source.import', item(first))
      : this.dispatchAsync('source.importBatch', { items: items.map(item) });
  }

  /** Saves an answer or finding into the research record (sources-and-evidence.md §6.1), through `research.save`. */
  saveResearchRecord(params: ResearchSaveParams): Promise<Result<ExecutionOutcome, CommandError>> {
    return this.dispatchAsync('research.save', params);
  }

  /** Opens, changes, resolves or supersedes a research gap (sources-and-evidence.md §6.1), through `research.gap`. */
  saveResearchGap(params: ResearchGapParams): Promise<Result<ExecutionOutcome, CommandError>> {
    return this.dispatchAsync('research.gap', params);
  }

  /**
   * Imports an image as a shot's picture (`shot.importImage`, storyboard.md §3.1): the bytes are staged, the command names them
   * and the shot, and the file and the shot's `image` are one undo group.
   */
  importShotImage(nodeId: string, bytes: Uint8Array): Promise<Result<ExecutionOutcome, CommandError>> {
    return this.dispatchAsync('shot.importImage', { nodeId, stagingId: this.assetStaging.stage(bytes) }, { refreshAssets: true });
  }

  /**
   * Imports several pictures, each as its own shot's image (`shot.importImages`, storyboard.md §6): the bytes are staged, one command
   * names them and the shots, and the files and every shot's `image` are one undo group. A refusal writes no file.
   */
  importShotImages(items: readonly { readonly nodeId: string; readonly bytes: Uint8Array }[]): Promise<Result<ExecutionOutcome, CommandError>> {
    const staged = items.map(({ nodeId, bytes }) => ({ nodeId, stagingId: this.assetStaging.stage(bytes) }));
    return this.dispatchAsync('shot.importImages', { items: staged }, { refreshAssets: true });
  }

  /** Holds the bytes of a picture the writer chose until an `asset.importBatch` names them (pictures.md §6.4.2). Never a command param. */
  stagePicture(bytes: Uint8Array): string {
    return this.assetStaging.stage(bytes);
  }

  /** Lets go of staged pictures: the writer cancelled, or the import was refused for good. Safe for an id already imported. */
  discardStagedPictures(ids: readonly string[]): void {
    this.assetStaging.discard(ids);
  }

  /** The large-photo answer the writer gave while this project is open, or `undefined` before they were asked (pictures.md §6.4). */
  largePhotoChoice(): CommandParams['asset.importBatch']['largePhotos'] {
    return this.pictures.largePhotos;
  }

  /**
   * Imports staged pictures as one `asset.importBatch`, one undo group (pictures.md §2.4). The large-photo question is the host's,
   * asked before the command when the batch holds a large photo; without an answer the command keeps originals. The answer is
   * remembered while the project is open (pictures.md §6.4 step 3), so a later batch without `largePhotos` reuses it and the question
   * is not asked again. The refusal that asks it is not kept as a refusal.
   */
  importPictures(
    items: CommandParams['asset.importBatch']['items'],
    chosen?: CommandParams['asset.importBatch']['largePhotos'],
  ): Promise<Result<ExecutionOutcome, CommandError>> {
    if (chosen !== undefined) this.pictures.largePhotos = chosen;
    const largePhotos = this.pictures.largePhotos;
    return this.dispatchAsync('asset.importBatch', { items: [...items], ...(largePhotos === undefined ? {} : { largePhotos }) }, {
      refreshAssets: true,
      quiet: (error) => (error.details as { largePhotoPrompt?: unknown } | undefined)?.largePhotoPrompt === true,
    });
  }

  /**
   * Commits an import preview (`binder.importTree`, import-preview.md §5): the whole proposed tree, its notes, the terms and codex rows
   * it adds, and its pictures, as one command and so one undo step. The pictures' bytes are staged here and the command names them by
   * `ref`, as the shot imports do; a refusal writes nothing and is kept for the status line.
   */
  importTree(
    params: Omit<CommandParams['binder.importTree'], 'pictures'>,
    pictures: readonly { readonly ref: string; readonly bytes: Uint8Array; readonly alt?: string; readonly caption?: string }[] = [],
  ): Promise<Result<ExecutionOutcome, CommandError>> {
    const staged = pictures.map(({ ref, bytes, alt, caption }) => ({
      ref,
      stagingId: this.assetStaging.stage(bytes),
      ...(alt === undefined ? {} : { alt }),
      ...(caption === undefined ? {} : { caption }),
    }));
    return this.dispatchAsync('binder.importTree', { ...params, ...(staged.length === 0 ? {} : { pictures: staged }) }, { refreshAssets: pictures.length > 0 });
  }

  /* ------------------------------------------------------------------ *
   * Skills (extensibility.md §10): the writer's own instructions for the agent
   * ------------------------------------------------------------------ */

  /** The project's skills as the Skills panel lists them, with where each stands with the writer's review. */
  skills(): SkillsView {
    return skillsView(this.state, (name) => this.skillReviews.pinOf(name));
  }

  /**
   * The carried extensions the writer has not reviewed, for the project window's banner (extensions.md §7). Computed at each call
   * from the state's bytes: nothing is cached, and a folder that does not read as a bundle is not here — it is not an extension.
   */
  carriedNotices(): readonly CarriedNoticeView[] {
    return carriedNotices(readCarriedState(this.state.carriedExtensions), this.options.installedExtensions?.() ?? []);
  }

  /** One carried extension's files as the install command takes them, inner path to bytes; undefined when the project carries none by that name. */
  carriedFiles(name: string): ReadonlyMap<string, Uint8Array> | undefined {
    const files = this.state.carriedExtensions.get(name);
    if (files === undefined) return undefined;
    return new Map(files.map((file) => [file.path, file.bytes]));
  }

  commandClient(): McpClient | undefined {
    return this.options.mcp?.client;
  }

  /**
   * Reads one resource the writer picked in the composer (`mcp.readResource`, extensibility.md §6). The read is a bus command
   * so the activity log carries it with its MCP badge; the command is `agentRisk: 'never'`, and the harness's injected registration
   * is the one that checks the live catalog before it reaches the server.
   */
  async readMcpResource(serverKey: string, uri: string, viaTemplate?: string): Promise<Result<UntrustedResource, CommandError>> {
    await this.harnessReady();
    const params = { serverKey, uri, pickedBy: 'writer' as const, ...(viaTemplate === undefined ? {} : { viaTemplate }) };
    const outcome = await executeAsync(userCommand('mcp.readResource', params), this.bus, this.harness.registry);
    if (!outcome.ok) {
      this.reject('mcp.readResource', 'user', outcome.error.code);
      return outcome;
    }
    return { ok: true, value: outcome.value.result as UntrustedResource };
  }

  goalChecks(): GoalOptions['checks'] {
    const coherence = this.options.coherence;
    return {
      ...(coherence === undefined ? {} : { get enabled() { return coherence.checks(); } }),
      dialogue: dialogueFactsOf,
    };
  }

  /** Takes one skill folder into the project (`skill.import`): the files are staged, and the command names them. */
  importSkill(folder: string, files: readonly SkillFile[]): Result<ExecutionOutcome, CommandError> {
    return this.dispatch('skill.import', { stagingId: this.skillStaging.stage({ folder, files }) });
  }

  /** Writes one text file of a skill (`skill.write`). A skill changed this way is unreviewed until the writer approves it again. */
  writeSkillFile(name: string, path: string, text: string): Result<ExecutionOutcome, CommandError> {
    return this.dispatch('skill.write', { name, path, text });
  }

  deleteSkill(name: string): Result<ExecutionOutcome, CommandError> {
    return this.dispatch('skill.delete', { name });
  }

  setSkillEnabled(name: string, enabled: boolean): Result<ExecutionOutcome, CommandError> {
    return this.dispatch('skill.setEnabled', { name, enabled });
  }

  /**
   * Records that the writer read the skill as it is now and approved it. The approval is of these bytes: any change to any file of the
   * skill makes it unreviewed again. Resolves with false when there is no such skill.
   */
  async approveSkill(name: string): Promise<boolean> {
    const row = this.skills().rows.find((candidate) => candidate.name === name);
    if (row === undefined) return false;
    await this.skillReviews.approve(name, row.skill.pin);
    this.bump();
    return true;
  }

  /* ------------------------------------------------------------------ *
   * The writer's macros (extensibility.md §10): plan templates in the manifest
   * ------------------------------------------------------------------ */

  /** The project's macros, in the order it holds them. */
  macros(): readonly ProjectMacro[] {
    return this.state.manifest.macros ?? [];
  }

  /**
   * Saves a macro (`macro.save`): a new one, or the one at `draft.id`. The harness's `checkMacro` runs first, which the bus cannot (it cannot
   * see the tools), so a macro that names a tool this build lacks, or puts a param in a field it cannot fill, is refused here with the reason.
   */
  saveMacro(draft: MacroDraft): Result<ExecutionOutcome, CommandError> {
    const checked = checkMacro({ ...draft, id: draft.id ?? 'm_0000000000' });
    if (!checked.ok) return err(checked.error);
    const result = this.dispatch('macro.save', { macro: draft });
    // Saving is this writer's own act: the macro as it landed is reviewed by the saving, so the writer's own macros never
    // ask to be read again. A macro that arrived in a shared project is never saved this way until the writer edits it —
    // and editing it is reading it closely enough that the same holds (extensibility.md §10).
    if (result.ok) {
      const stored = this.state.manifest.macros?.find((macro) => macro.slug === draft.slug);
      if (stored !== undefined) void this.macroReviews.approve(stored.slug, macroPin(stored));
    }
    return result;
  }

  deleteMacro(macroId: string): Result<ExecutionOutcome, CommandError> {
    return this.dispatch('macro.delete', { macroId });
  }

  /**
   * Whether the agent may be told of this macro: the writer's review is of exactly the bytes the project holds now. Read at
   * each listing, so a macro edited outside Caotang is unreviewed again the moment the file is read back.
   */
  macroTrusted(macro: ProjectMacro): boolean {
    return this.macroReviews.pinOf(macro.slug) === macroPin(macro);
  }

  /**
   * Approves exactly the macro the writer read: `pin` is the pin of the bytes the review screen showed. A macro that changed since —
   * a sync, a hand-edited file — does not match, and the approval is refused rather than trusting steps the writer never inspected.
   * Resolves with false when there is no such macro.
   */
  async approveMacro(slug: string, pin: string): Promise<boolean> {
    const macro = this.macros().find((candidate) => candidate.slug === slug);
    if (macro === undefined || macroPin(macro) !== pin) return false;
    await this.macroReviews.approve(slug, pin);
    this.bump();
    return true;
  }

  /* ------------------------------------------------------------------ *
   * The agent's files (context-assembly.md §2, layer LI): CAOTANG.md and the memory notes
   * ------------------------------------------------------------------ */

  /** Replaces CAOTANG.md (`project.setInstructions`). `expectedDigest` is the digest of the text the panel showed, so a change made since is a conflict. */
  setInstructions(text: string, expectedDigest?: string): Result<ExecutionOutcome, CommandError> {
    return this.dispatch('project.setInstructions', { text, ...(expectedDigest === undefined ? {} : { expectedDigest }) });
  }

  /** Saves one memory note (`memory.write`): a new one, or the one at `slug` with `expectedDigest` the digest of the body the panel showed. */
  writeMemoryNote(note: { slug: string; type: 'style' | 'preference' | 'process' | 'reference'; title: string; body: string }, expectedDigest?: string): Result<ExecutionOutcome, CommandError> {
    return this.dispatch('memory.write', { ...note, ...(expectedDigest === undefined ? {} : { expectedDigest }) });
  }

  /** Forgets one memory note (`memory.forget`). The writer's alone: the panel asks first, and one undo brings the note back. */
  forgetMemoryNote(slug: string): Result<ExecutionOutcome, CommandError> {
    return this.dispatch('memory.forget', { slug });
  }

  /* ------------------------------------------------------------------ *
   * Picture storage: the sweep, the re-link and the working copies (pictures.md §6.3, §6.4 step 3, §6.6.1; session-pictures.ts)
   * ------------------------------------------------------------------ */

  /** Registers a root of the sweep's inventory that something outside the session holds (an agent card's drafts). Returns the way to let go of it. */
  addRetentionRoot(root: RetentionRoot): () => void {
    return this.pictures.addRetentionRoot(root);
  }

  previewPictureSweep(): Promise<SweepPreview> {
    return this.pictures.previewSweep();
  }

  planPictureRelink(): Promise<RelinkPlan> {
    return this.pictures.planRelink();
  }

  /** Runs `asset.sweep`: writer-confirmed, not undoable, and never the agent's. The result names what was removed and what remains. */
  sweepPictures(): Promise<Result<ExecutionOutcome, CommandError>> {
    return this.dispatchAsync('asset.sweep', {}, { refreshAssets: true });
  }

  /** Runs `asset.relink` over the pairs the writer was shown, in one batch and one undo group. */
  relinkPictures(pairs: readonly CommandParams['asset.relink']['pairs'][number][]): Promise<Result<ExecutionOutcome, CommandError>> {
    return this.dispatchAsync('asset.relink', { pairs: pairs.map((pair) => ({ ...pair })) }, { refreshAssets: true });
  }

  /**
   * Runs `asset.storeWorkingCopies` over the chosen pictures: one batch, one undo group, the originals kept for the undo.
   *
   * The batch rewrites every inline reference to a replaced picture in the stored bodies, and a mounted editor drops its own copy of a
   * body the store rewrote. So the typing the editors hold is saved first, and when any of it could not be saved (a revision conflict,
   * a failed write) nothing is stored and no reference is rewritten: the rewrite would land on the stored text and the unsaved typing
   * would be lost without a word.
   */
  async storeWorkingCopies(assetIds: readonly string[]): Promise<Result<ExecutionOutcome, CommandError>> {
    await this.autosave.flush();
    if (this.autosave.dirtyDocIds().length > 0) {
      const error: CommandError = {
        code: 'revision-conflict',
        message: t`Some of your typing could not be saved yet, so no working copy was stored and nothing was changed. Try again once it is saved.`,
        target: 'assetIds',
      };
      this.reject('asset.storeWorkingCopies', 'user', error.code);
      return { ok: false, error };
    }
    return this.dispatchAsync('asset.storeWorkingCopies', { assetIds: [...assetIds] }, { refreshAssets: true });
  }

  /** Lists the project's stored images again, for the exporter (`SessionPictures.refresh`). */
  refreshAssetRecords(): Promise<void> {
    return this.pictures.refresh();
  }

  /** The version of the project's images: it moves when they have been listed again (`SessionPictures.version`, media/hooks.ts). */
  assetsVersion(): number {
    return this.pictures.version();
  }

  /** The image references the open dropped because `assets/` does not hold their files, one line each (storyboard.md §2.2). */
  imageNotices(): readonly string[] {
    return this.pictures.notices();
  }

  /** The open's image check and picture-registry backfill (`SessionPictures.checkReferences`). */
  checkImageReferences(): Promise<void> {
    return this.pictures.checkReferences();
  }

  /* ------------------------------------------------------------------ *
   * Exports (exporter.md §4; session-exports.ts)
   * ------------------------------------------------------------------ */

  /** Resolves when the exporter has listed `exports/`, and the project's images are listed again. A compile waits for it. */
  exportsReady(): Promise<void> {
    return this.exporter.ready();
  }

  /** The Draft of a compile (exporter.md §4): what the same request would write and leave out. A read; no command runs. */
  previewExport(request: ExportPreviewRequest): ExportPreview {
    return this.exporter.preview(request);
  }

  /** The Proof of a compile (exporter.md §4): the text file the same request would write. A read; no command runs. */
  proofExport(request: ExportPreviewRequest): Promise<ExportProof> {
    return this.exporter.proof(request);
  }

  /** Resolves when every queued export write has settled, so the bytes of a finished compile are in the store. */
  exportsIdle(): Promise<void> {
    return this.exporter.idle();
  }

  exportJobSettled(id: string): Promise<ExportJob> {
    return this.exporter.jobSettled(id);
  }

  /** The export jobs that failed, oldest first. An export that wrote nothing has its reason here. */
  exportFailures(): readonly EmitFailure[] {
    return this.exporter.failures();
  }

  /** The bytes of an artifact this session wrote at `path`, for a download. */
  readExport(path: string): Promise<Uint8Array | null> {
    return this.exports.read(path);
  }

  /** Whether the file the project's cover names is held, in the project folder or in this page's memory. */
  coverFileHeld(): Promise<boolean> {
    return coverFileHeld(this.assets, this.state.manifest.project.coverAssetId);
  }

  /** Whether the project's images are written into a project folder, or are held in this page only. */
  assetsInFolder(): boolean {
    return this.assets.hasFolder();
  }

  /** Whether an export is also written into the project folder, which is the case once a folder is attached. */
  exportsToFolder(): boolean {
    return this.exports.hasFolder();
  }

  /**
   * Mirror this project's exports into `root` from now on. Rejects, and changes nothing, when the folder's compile log
   * cannot be read as one, or when the folder already holds a different file under the name of an export this session
   * made before the folder was known (see `ExportStore.attach`). The exporter is made again afterwards, so its listing of
   * `exports/` includes the folder's files and a new export cannot take a name one of them holds. A load of the exporter
   * that failed is not a refusal: the folder stays attached, and the next compile asks for the exporter again.
   */
  async attachFolder(root: DirectoryHandleLike): Promise<void> {
    // The folder's pictures are listed before anything can refuse the attach, so a refused folder's pictures are still present.
    await this.assets.listFolder(root);
    // Each store refuses before it writes, and the images are checked first, so a folder refused for its compile log keeps no image.
    await this.assets.checkAttach(root);
    await this.exports.attach(root);
    await this.assets.attach(root);
    await this.exporter.remake();
    await this.refreshAssetRecords();
    await this.exporter.listed();
    this.bump();
    // A check that waited for a folder's list (the project had no browser copy) runs now that the list is in.
    await this.checkImageReferences();
  }

  /**
   * Records that the writer has a copy of the project as it stands: a bundle was just made, or the project was just opened.
   * `changedSinceExport` is measured from here.
   */
  markExported(): void {
    this.exporter.mark();
  }

  /** Whether the project has changed since `markExported` last ran; `false` before the first mark (`SessionExports.changedSinceMark`). */
  changedSinceExport(): boolean {
    return this.exporter.changedSinceMark();
  }

  /* ------------------------------------------------------------------ *
   * Undo (session-undo.ts)
   * ------------------------------------------------------------------ */

  /** The most recent undo group, phrased for the Undo button; `null` when there is nothing to undo. */
  undoLabel(): string | null {
    return this.history.label();
  }

  /** The group `undoLast` takes back, and the only one the activity panel offers an Undo for; `null` when there is none. */
  newestUndoGroupId(): string | null {
    return this.history.newestGroupId();
  }

  /** Undo the most recent group, once pending typing is saved as a group of its own. */
  undoLast(): Promise<SessionUndoOutcome> {
    return this.history.undoLast();
  }

  /** Undo one group, but only the newest one: the Activity panel's Undo. */
  undoGroup(id: string): Promise<SessionUndoOutcome> {
    return this.history.undoGroup(id);
  }

  /** "Restore to before this turn": every group from `id` on is taken back, newest first, or `id` from one step on with `step`. */
  restoreBefore(id: string, step?: () => Result<UndoOutcome, CommandError>): Promise<RestoreResult> {
    return this.history.restoreBefore(id, step);
  }

  /** Whether the checkpoint `id` (from the step `fromCallId` on) can be taken back without the changes made after it. */
  restorePlanFor(id: string, fromCallId?: string): Promise<RestorePlan> {
    return this.history.restorePlanFor(id, fromCallId);
  }

  /** "Restore only this (keep your later edits)": the checkpoint `id`, or its steps from `fromCallId` on, and nothing after it. */
  restoreExact(id: string, fromCallId?: string): Promise<RestoreResult & { readonly kept: number }> {
    return this.history.restoreExact(id, fromCallId);
  }

  /** The changes a restore to before `id` would also take back: each later group, oldest first, in the words the log gives it. */
  laterChangesAfter(id: string): readonly string[] {
    return this.history.laterChangesAfter(id);
  }

  /* ------------------------------------------------------------------ *
   * Agent rules (agent-harness §4, Rules)
   * ------------------------------------------------------------------ */

  /** The rules this project's file carries. */
  agentRules(): readonly PermissionRule[] {
    return this.state.manifest.agent?.rules ?? [];
  }

  /** Every rule the agent is held to now, each with where it came from: the project's file, then the app's settings. */
  rulesNow(): readonly SourcedRule[] {
    return [
      ...this.agentRules().map((rule): SourcedRule => ({ ...rule, source: 'project' })),
      ...this.appRules().map((rule): SourcedRule => ({ ...rule, source: 'app' })),
      // The folder-scoped allows of this project, kept in the app's storage keyed by it and never in the project itself (#520).
      ...this.scopedRules.list().map((rule): SourcedRule => ({ ...rule, source: 'app' })),
    ];
  }

  /**
   * Replaces the project's rules. Not a bus command: nothing the agent can reach writes a rule, and the writer undoes a rule by
   * changing it back. The change is saved with the manifest, and the next agent call reads it. The project's hooks are not touched.
   */
  setAgentRules(rules: readonly PermissionRule[]): void {
    // The rules are one key of `agent`: the writer's hooks and any key a newer build wrote stay as they are.
    const { rules: _replaced, ...kept } = this.state.manifest.agent ?? {};
    if (rules.length === 0 && Object.keys(kept).length === 0) delete this.state.manifest.agent;
    else this.state.manifest.agent = { ...(rules.length === 0 ? {} : { rules: rules.map((rule) => ({ ...rule })) }), ...kept };
    this.persistence.schedule();
    this.bump();
  }

  /** Sets how far the agent may go in one folder or document (binder menu): its menu rule is replaced and the rest are kept. */
  setAgentAccess(nodeId: string, access: AgentAccess): void {
    this.setAgentRules(withAccess(this.agentRules(), nodeId, access));
  }

  /** Removes one of the project's rules by its place in the list (Settings › Agent). */
  removeAgentRule(index: number): void {
    this.setAgentRules(this.agentRules().filter((_, at) => at !== index));
  }

  /* ------------------------------------------------------------------ *
   * Coherence (coherence.md §3, §6–§8; session-coherence.ts)
   * ------------------------------------------------------------------ */

  /** Gives the session its coherence file, as the lifecycle loaded and reconciled it, and the port every change is saved through. */
  attachCoherence(loaded: { readonly file: CoherenceFile; readonly writable: boolean; readonly notices: readonly string[] }, port: CoherencePort): void {
    this.findings.attach(loaded, port);
  }

  /** The coherence file as the session holds it, or `undefined` when none is attached. */
  coherenceFile(): CoherenceFile | undefined {
    return this.findings.file();
  }

  runRestoreCoherenceText(fallback: string | null): string | null {
    return this.findings.restoreText(fallback);
  }

  acknowledgeRunRestore(text: string): Promise<void> {
    return this.findings.acknowledgeRestore(text);
  }

  /** What the findings tab reads about the file: attached, writable, what the load noticed, and the last save's failure. */
  coherenceStatus(): CoherenceStatus {
    return this.findings.status();
  }

  /** The deterministic scan over the manuscript (coherence.md §5.1, §7 tool 15), on the main thread. */
  scanCoherence(options: ScanOptions): ToolResult<ScanData> {
    return this.findings.scan(options);
  }

  scanInFlight(): boolean {
    return this.findings.inFlight();
  }

  cancelScan(): void {
    this.findings.cancel();
  }

  /** The deterministic scan in the harness worker: cancellable, and refused when what it read changed while it ran. */
  scanCoherenceAsync(options: ScanOptions, signal?: AbortSignal): Promise<ToolResult<ScanData>> {
    return this.findings.scanAsync(options, signal);
  }

  /**
   * The agent's coherence tools change the held findings file without a bus command (coherence.md §7 tools 15 and 16), so no
   * command reports the change. A turn that ends calls this, which queues the file's save like any other coherence change.
   */
  coherenceChanged(): void {
    this.afterCommand();
  }

  /** Makes a folder a place the findings file is saved to, and writes the file into it now (`SessionFindings.attachFolder`). */
  attachCoherenceFolder(root: DirectoryHandleLike): Promise<void> {
    return this.findings.attachFolder(root);
  }

  /** Gives the session its recurring tasks, as the lifecycle loaded them (agent-harness.md §12). They are not project state: no command changes them. */
  attachTasks(home: TasksHome): void {
    this.detachTasks?.();
    this.tasksHome_ = home;
    // A tasks save is in the store only once it lands, so the save indicator follows it as it follows a findings write.
    this.detachTasks = home.subscribe(() => this.bump());
    this.bump();
  }

  /** The project's recurring tasks and where they are saved, or `null` when none were loaded. */
  tasksHome(): TasksHome | null {
    return this.tasksHome_;
  }

  /** Makes a folder a place the tasks file is saved to, as `attachCoherenceFolder` does for the findings. */
  async attachTasksFolder(root: DirectoryHandleLike): Promise<void> {
    if (this.persistence.isStopped()) return;
    await this.tasksHome_?.attachFolder(root);
  }

  async captureRunBaseline(runId: string): Promise<void> {
    await (await this.recovery()).capture(runId);
  }

  async prepareRunRestore(runId: string): Promise<string> {
    return (await this.recovery()).prepare(runId);
  }

  async restoreRun(runId: string, expected: string, onRestored?: (groups: readonly string[]) => () => void): Promise<RestoreResult> {
    return (await this.recovery()).restore(runId, expected, onRestored);
  }

  /* ------------------------------------------------------------------ *
   * The project folder's copy (lifecycle `saveFolder`)
   * ------------------------------------------------------------------ */

  /**
   * Records what `folder` held when this session loaded it or last saved to it: its `caotang.json` text, which documents that copy named,
   * and the digests and titles of its document and codex files (`FolderBaseline`). A save into that folder is refused when the folder no
   * longer holds that text or those files (lifecycle `saveFolder`).
   */
  setFolderBaseline(
    folder: DirectoryHandleLike,
    manifestText: string,
    documentIds: readonly string[],
    digests: ReadonlyMap<string, string>,
    titles: ReadonlyMap<string, string>,
  ): void {
    this.folderCopy = { folder, manifestText, documentIds: [...documentIds], digests: new Map(digests), titles: new Map(titles) };
  }

  /**
   * Records that this session has started writing into its folder copy, until `endFolderWrite`: the copy the session holds is out of
   * date from here until that write has re-digested what it wrote (`folderWritesSettled`).
   */
  beginFolderWrite(): void {
    this.folderWrites += 1;
  }

  /** Records that one write into the folder copy has ended, and lets `folderWritesSettled` go when it was the last. */
  endFolderWrite(): void {
    this.folderWrites -= 1;
    if (this.folderWrites > 0) return;
    for (const done of this.folderWriteEnds) done();
    this.folderWriteEnds.clear();
  }

  /**
   * Resolves once this session has no write of its own into its folder copy outstanding, so a reader can judge the folder against a copy
   * that is not halfway through a save: a save of this tab's own advances `folderBaseline()` only as it ends, however long that takes.
   */
  async folderWritesSettled(): Promise<void> {
    while (this.folderWrites > 0) {
      await new Promise<void>((done) => this.folderWriteEnds.add(done));
    }
  }

  /** The session log this session reads: the native project folder's `sessions.jsonl` when the session was given a `sessionLog`, and the runtime store's otherwise (project-format §4). */
  sessionLog(): Promise<SessionRecord[]> {
    return this.options.sessionLog?.read() ?? readSessions(this.runtime, this.projectId);
  }

  /**
   * Records that this project is a separate copy of the project `originalId`, made with a fresh id because the original was already in this
   * browser (lifecycle `adopt`). A save into a folder holding the original is refused (lifecycle `saveFolder`).
   */
  setCopiedFrom(originalId: string): void {
    this.copiedFromId = originalId;
  }

  /** The project this one was copied from, as this session knows it (`setCopiedFrom`), or `null`. The app database keeps it across reloads. */
  copiedFrom(): string | null {
    return this.copiedFromId;
  }

  /** The folder copy this session last loaded or saved, with its folder, or `null` when it never has (see `FolderBaseline`). */
  folderBaseline(): FolderBaseline | null {
    return this.folderCopy;
  }

  /**
   * The body nodes (documents and dialogue containers) the folder's copy named that this session has since deleted: the only
   * files a save to that folder may remove. A file the session never owned is not in this list, so it is never removed. The caller
   * asks only about the folder the copy is for (lifecycle `saveFolder`).
   */
  documentsDeletedSinceFolder(): string[] {
    if (this.folderCopy === null) return [];
    const present = new Set(this.state.manifest.tree.filter((node) => isBodyType(node.type)).map((node) => node.id));
    return this.folderCopy.documentIds.filter((id) => !present.has(id));
  }
}

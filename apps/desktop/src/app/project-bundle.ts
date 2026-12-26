/**
 * A project into and out of this browser: the `.caotang` bundle export and import, and the adopt and stored open every other open ends
 * in (lifecycle.ts says what the lifecycle promises).
 */

import { t } from '@lingui/core/macro';
import { COHERENCE_FILE, serializeCoherenceFile, type CoherenceFile } from '@caotang/coherence';
import { isolate } from '@caotang/i18n';
import { messageOf, newId } from '@caotang/ids';
import {
  appendSession,
  exportProjectZip,
  importProjectZip,
  listProjectIds,
  ManifestUnreadableError,
  ProjectRefusedError,
  ProjectValidationError,
  readCoherenceFiles,
  readProject,
  readProjectState,
  reachableSourceProjectionPaths,
  readSessions,
  readTaskFiles,
  recoverProject,
  writeCoherenceFiles,
  writeProjectState,
  writeTaskFiles,
  type ArtifactFs,
  type LoadNotice,
  type LoadResult,
  type ProjectState,
  type RuntimeStore,
  type SessionRecord,
} from '@caotang/store';
import { TASKS_FILE } from '@caotang/tasks';

import { rememberCopiedFrom } from './folder-memory.js';
import type { DirectoryHandleLike } from './fs-access.js';
import { openNoticeLines, sentenceOf } from './integrity-model.js';
import type { AdoptedSourceArtifacts } from './lifecycle-sources.js';
import { nativeFolderId } from './native-folders.js';
import { shadowOf } from './persistence-plan.js';
import { coverFileHeld, type ProjectAssets } from './project-assets.js';
import {
  assetsFor,
  closingOnFailure,
  hookNotice,
  imageDropNotice,
  leaseFor,
  releasingOnFailure,
  sessionFor,
  settleForOpen,
  type Opened,
} from './project-list.js';
import type { EncodingResume, OpenOutcome, PendingRecovery } from './project-recovery.js';
import { hasScopedRules } from './scoped-rules.js';
import type { ProjectSession } from './session.js';

/* lingui-set comment="Interpolated values: count, path, reason" */

/** The source shelf helpers, loaded with the open, adopt or export that needs them rather than with the shell. */
export const sourceShelf = () => import('./lifecycle-sources.js');

/** Copies a folder's source shelf into the store one file at a time, for an adopt or a stored open of that folder. */
export function copySourcesFrom(fs: ArtifactFs): (store: RuntimeStore, projectId: string) => Promise<void> {
  return async (store, projectId) => (await sourceShelf()).copyFolderSourceFiles(store, projectId, fs);
}

export interface ExportedBundle {
  readonly bytes: Uint8Array;
  readonly filename: string;
  /** Things the writer should know about this copy, phrased for a person (a cover the page does not hold). */
  readonly notices: readonly string[];
  /**
   * The notices about the files whose text this copy does not carry, kept apart because they are what an adopt failure has to report: the
   * restored copy lacks those files' text, while a notice about the cover says nothing about the files.
   */
  readonly omissions: readonly string[];
}

/**
 * The project as a zip bundle (project-format §7). Saves everything first, so the bundle
 * is the state the user sees and not the state a few hundred milliseconds ago. Making one is also the
 * writer's copy, so the export check measures changes from it.
 */
export async function exportBundle(store: RuntimeStore, session: ProjectSession): Promise<ExportedBundle> {
  await session.settle();
  let sessions: SessionRecord[];
  let historyUnavailable = false;
  if (nativeFolderId(session.folderBaseline()?.folder ?? null) === undefined) {
    sessions = await readSessions(store, session.projectId);
  } else {
    try {
      sessions = await session.sessionLog();
    } catch {
      historyUnavailable = true;
      sessions = [];
    }
  }
  const sourceFiles = await sourceShelf();
  // A browser project has no folder mirror to keep in step, so its export also drops what the bundle leaves out; a project with a folder is swept by its folder save.
  if (session.folderBaseline() === null) await sourceFiles.sweepStoredSourceProjections(store, session.projectId, session.sourceProjectionSweep());
  const sources = await sourceFiles.readSourceBundleParts(store, session.projectId, () => session.sourceProjectionReach());
  const bundle = await bundleOf(session.state, {
    sessions,
    assets: session.assets,
    coherence: coherenceTextOf(session),
    tasks: session.tasksHome()?.text(),
    sources,
    copyFor: 'user',
    saveWarnings: () => session.saveHookWarnings(),
  });
  session.markExported();
  return historyUnavailable
    ? { ...bundle, notices: [...bundle.notices, t`The folder’s writing history could not be read, so it is not in the backup.`] }
    : bundle;
}

/**
 * The bundle of a project that is not open, read from the store, so this works from the project list. `copyFor` decides what the export does
 * with a file the load declined because its bytes are not UTF-8 (the store's `WriteOptions.copyFor`): a `user` copy, the default, refuses,
 * because a bundle the writer takes home has to carry the whole project; the `use-folder` flow's safety net passes `internal`.
 */
export async function exportStoredBundle(
  store: RuntimeStore,
  projectId: string,
  copyFor: 'user' | 'internal' = 'user',
): Promise<ExportedBundle> {
  const state = await readProjectState(store, projectId);
  const sessions = await readSessions(store, projectId);
  const coherence = (await readCoherenceFiles(store, projectId))[COHERENCE_FILE];
  const tasks = (await readTaskFiles(store, projectId))[TASKS_FILE];
  const assets = assetsFor(projectId);
  // The browser's copy is listed before the bundle reads the pictures, so a reloaded page's pictures are in the bundle.
  await assets.ready();
  const sources = await (await sourceShelf()).readSourceBundleParts(store, projectId, () => reachableSourceProjectionPaths(state.sources));
  return bundleOf(state, { sessions, assets, coherence, tasks, sources, copyFor });
}

/** The coherence file as the bundle carries it: the session's copy, serialised as the module saves it, or none when there is none. */
function coherenceTextOf(session: ProjectSession): string | undefined {
  const file = session.coherenceFile();
  return file === undefined ? undefined : serializeCoherenceFile(file as CoherenceFile);
}

/** What a bundle carries beside the state. `copyFor` says who it is for (zip.ts `ExportZipOptions.copyFor`). */
interface BundleParts {
  readonly sessions: readonly SessionRecord[];
  readonly assets: ProjectAssets;
  readonly coherence: string | undefined;
  readonly tasks: string | undefined;
  /** The source shelf the store keeps, as the bundle carries it. */
  readonly sources: { readonly sourcesBytes?: Uint8Array; readonly researchBytes?: Uint8Array; readonly sourceFiles: Readonly<Record<string, Uint8Array>> };
  readonly copyFor: 'user' | 'internal';
  readonly saveWarnings?: () => readonly string[];
}

/**
 * The bundle of a state, its session log and its images (zip.ts carries `assets/` byte-for-byte). A cover that neither the browser's copy nor an attached folder holds is bundled without its image, and the copy says so: one missing
 * picture is not a reason to refuse a whole backup. The writer's own copy refuses a file it cannot hold, and the app's own copy leaves
 * that file out and says so.
 */
async function bundleOf(state: ProjectState, parts: BundleParts): Promise<ExportedBundle> {
  const { sourcesBytes, researchBytes, sourceFiles } = parts.sources;
  const notices: string[] = [];
  const omissions: string[] = [];
  const cover = state.manifest.project.coverAssetId;
  if (cover && !(await coverFileHeld(parts.assets, cover))) {
    notices.push(
      t`the cover image is not available in this browser, so the bundle has no cover. A project kept in a folder has its cover there: open that folder, or choose the cover again in the project panel`,
    );
  }
  // The findings, recurring tasks and source shelf ride beside caotang.json (coherence.md §3, agent-harness.md §12, sources-and-evidence.md §2.2), and the images in assets/.
  const assetFiles = await parts.assets.snapshot();
  notices.push(...(parts.saveWarnings?.() ?? []));
  const exported = await exportProjectZip(state, {
    sessions: parts.sessions,
    assets: assetFiles,
    ...(parts.coherence === undefined ? {} : { coherence: parts.coherence }),
    ...(parts.tasks === undefined ? {} : { tasks: parts.tasks }),
    ...(sourcesBytes === undefined ? {} : { sourcesBytes }),
    ...(researchBytes === undefined ? {} : { researchBytes }),
    sourceFiles,
    copyFor: parts.copyFor,
  });
  // A file the load declined because its bytes are not UTF-8 has no text to carry, and the copy says what it does with it rather than
  // losing it silently (the writer's own copy refuses rather than getting here, write.ts `WriteOptions.copyFor`). A codex file is left out
  // of the copy, while a document is written as the empty body the browser's own copy shows: the copy holds that file empty, and a save of
  // that copy would write the empty text over the author's file, so the two are told apart.
  for (const path of exported.omitted) {
    omissions.push(t`“${{ path: isolate(path) }}” is not UTF-8 text, so this copy leaves it out; the file it was opened from still holds its text`);
  }
  for (const path of exported.emptied) {
    omissions.push(
      t`“${{ path: isolate(path) }}” is not UTF-8 text, so this copy holds an empty file in its place instead of its text; the file it was opened from still holds its text, and a save of this copy over it would write that empty text over it`,
    );
  }
  notices.push(...omissions);
  return { bytes: exported.bytes, filename: exported.filename, notices, omissions };
}

/** What an adopt carries into the working copy beside the state. */
export interface AdoptOptions {
  /** The session log the bundle, folder or account carried, appended line by line so history survives the import. */
  readonly sessions: readonly SessionRecord[];
  readonly notices?: readonly string[];
  readonly droppedFields?: readonly string[];
  /** The folder the project opens from, which keeps its exports; `null` for a bundle or an account. */
  readonly folder?: DirectoryHandleLike | null;
  readonly assets?: Readonly<Record<string, Uint8Array>>;
  readonly coherence?: string | undefined;
  readonly tasks?: string | undefined;
  readonly sources?: AdoptedSourceArtifacts;
}

/**
 * Put a loaded state into the runtime store as a working copy and open it. The state
 * is written in full on the first pass (its shadow is `null`), and the session log the
 * bundle carried is appended line by line, so history survives the import.
 */
export async function adopt(store: RuntimeStore, state: ProjectState, options: AdoptOptions): Promise<Opened> {
  const { sessions, folder = null, coherence, tasks, sources = {} } = options;
  const originalId = state.manifest.project.id;
  const taken = new Set(await listProjectIds(store));
  let copiedFrom: string | null = null;
  // An incoming project is re-keyed when its id is taken here — and whenever that id already has folder-scoped allow rules on this
  // machine, whatever store the original lives in: the rules were written for one instance of the project, and a second instance
  // with the same id is never given them (agent-harness.md §4, the lifecycle of a scoped allow; #520).
  if (taken.has(originalId) || (await hasScopedRules(originalId))) {
    state.manifest.project.id = newId('p', { taken });
    copiedFrom = originalId;
  }
  const projectId = state.manifest.project.id;
  // The state is always written first: a session's commit carries `carriedFiles` and `skillFiles` forward only from a row that already
  // holds them, and the domain files below are attached to that row. A bundle's domain files then give the working copy its set before the
  // session reads it (coherence.md §3, §7, sources-and-evidence.md §2.2); the recurring tasks come as the bundle wrote them, and nothing
  // about when they last ran or whether one may start by itself travels with them.
  await writeProjectState(store, state, { now: new Date() });
  if (coherence !== undefined) await writeCoherenceFiles(store, projectId, { [COHERENCE_FILE]: coherence });
  if (tasks !== undefined) await writeTaskFiles(store, projectId, { [TASKS_FILE]: tasks });
  if (sources.sourcesBytes !== undefined || sources.researchBytes !== undefined || Object.keys(sources.sourceFiles ?? {}).length > 0 || sources.copy !== undefined) {
    await (await sourceShelf()).writeAdoptedSourceArtifacts(store, projectId, sources);
  }
  const session = await sessionFor(store, state, null, await leaseFor(projectId), folder);
  // A copy made with a fresh id remembers the project it was copied from, so it is never saved into that project's folder (`saveFolder`).
  if (copiedFrom !== null) session.setCopiedFrom(copiedFrom);
  return closingOnFailure(session, async () => {
    for (const record of sessions) {
      await appendSession(store, { projectId: session.projectId, record });
    }
    const notices = await finishOpen(session, state, { assets: options.assets ?? {}, folder, notices: options.notices ?? [], folderIsHome: false });
    if (copiedFrom !== null) await rememberCopiedFrom(session.projectId, copiedFrom);
    return { session, notices, droppedFields: [...(options.droppedFields ?? [])], copiedFrom };
  });
}

/** What opening a project this browser already keeps reads beside the stored state. */
export interface StoredOpen {
  /** The folder this copy lives in, or `null` for a project whose home is not a folder (a hosted project's account). */
  readonly folder: DirectoryHandleLike | null;
  readonly notices: readonly string[];
  readonly droppedFields: readonly string[];
  /** The folder's session log: every line the store does not hold is carried into it, so a save can write the whole history back. */
  readonly folderLog: readonly SessionRecord[];
  readonly assets: Readonly<Record<string, Uint8Array>>;
  /**
   * A native folder's own state, written over its cache's copy rather than read from it. The folder is then the project's home: its log
   * is not carried, and a folder that cannot be attached refuses the open.
   */
  readonly artifactState?: ProjectState;
  readonly copySources?: (store: RuntimeStore, projectId: string) => Promise<void>;
}

/**
 * Opens a project this browser already keeps, as the folder's own session: the stored state, the folder attached for its exports and
 * findings, and the pictures the folder holds. A project another tab holds is refused with `ProjectOpenElsewhereError`, as the projects list
 * refuses it: the folder is not opened again as a second copy of a book that tab already has open.
 */
export async function openStored(store: RuntimeStore, projectId: string, open: StoredOpen): Promise<Opened> {
  const { artifactState, folder } = open;
  // The lease comes first, as an open takes it.
  const lease = await leaseFor(projectId);
  const state = await releasingOnFailure(lease, async () => {
    let read: ProjectState;
    if (artifactState === undefined) {
      read = await readProjectState(store, projectId);
    } else {
      await writeProjectState(store, artifactState);
      read = artifactState;
    }
    await open.copySources?.(store, projectId);
    return read;
  });
  const session = await sessionFor(store, state, shadowOf(state), lease, folder);
  return closingOnFailure(session, async () => {
    if (artifactState === undefined) await carryFolderSessions(store, projectId, open.folderLog);
    const notices = await finishOpen(session, state, { assets: open.assets, folder, notices: open.notices, folderIsHome: artifactState !== undefined });
    return { session, notices, droppedFields: [...open.droppedFields], copiedFrom: null };
  });
}

/**
 * The steps every open ends with: the pictures go into the session's asset store before any folder is attached, so the attach writes them
 * out too; the folder is attached for its exports (exporter.md §2, stage 4); the session settles; and the open's own notices follow the
 * load's. A folder whose compile log cannot be read stays unattached and the project still opens, with the reason as a notice, unless the
 * folder is the project's home.
 */
async function finishOpen(
  session: ProjectSession,
  state: ProjectState,
  open: {
    readonly assets: Readonly<Record<string, Uint8Array>>;
    readonly folder: DirectoryHandleLike | null;
    readonly notices: readonly string[];
    readonly folderIsHome: boolean;
  },
): Promise<string[]> {
  await session.assets.loadAll(open.assets);
  const notices = [...open.notices];
  if (open.folder !== null) {
    try {
      await session.attachFolder(open.folder);
    } catch (error) {
      if (open.folderIsHome) throw error;
      notices.push(exportsKeptHere(error));
    }
  }
  await settleForOpen(session);
  notices.push(...(await openCoverageNoticesOf(state)), ...imageDropNotice(session), ...hookNotice(session));
  return notices;
}

/** Coverage notices are read only when shots exist, so a project without a storyboard never loads the storyboard codec. */
async function openCoverageNoticesOf(state: ProjectState): Promise<string[]> {
  if (!state.manifest.tree.some((node) => node.type === 'shot')) return [];
  const { coverageNoticesOf } = await import('./coverage-notices.js');
  return coverageNoticesOf(state);
}

/** The open's sentence for a folder its exports cannot be written to: they are kept in this browser, and the reason follows as a sentence. */
function exportsKeptHere(error: unknown): string {
  return t`Exports are kept in this browser, not in the folder. ${{ reason: sentenceOf(messageOf(error)) }}`;
}

/**
 * The fields a load noticed that a save drops (`LoadNotice.droppedField`), by name, in the order the file names them. The open says these
 * and nothing else is dropped, so no other notice is counted as one.
 */
export function droppedFieldsOf(notices: readonly LoadNotice[]): string[] {
  return notices.flatMap((notice) => (notice.droppedField === undefined ? [] : [notice.droppedField]));
}

/**
 * The notices a load raised that are not dropped fields, as the lines the writer reads: each one's own sentence (`LoadNotice.say`), and a
 * count of those that have none, whose messages name paths, ids or spec sections (`openNoticeLines`).
 */
export function noticesOf(notices: readonly LoadNotice[]): string[] {
  return openNoticeLines(notices.filter((notice) => notice.droppedField === undefined));
}

/**
 * A session line as one string: two lines have the same key exactly when they are the same session (the same start, end, word count and
 * documents, in order).
 */
function sessionLineKey(line: SessionRecord): string {
  return JSON.stringify([line.startedAt, line.endedAt, line.wordsWritten, line.docIds]);
}

/**
 * The lines of `lines` that `held` does not hold, in the order of `lines`. Each held line answers for one line only, so a session that
 * appears twice in `lines` is missing only when `held` holds it fewer times. The held lines are counted by key, so the check is linear in
 * the two logs: it runs at every folder open and save, and a log grows with the writer's history.
 */
export function linesNotHeld(lines: readonly SessionRecord[], held: readonly SessionRecord[]): SessionRecord[] {
  const unanswered = new Map<string, number>();
  for (const line of held) {
    const key = sessionLineKey(line);
    unanswered.set(key, (unanswered.get(key) ?? 0) + 1);
  }
  const missing: SessionRecord[] = [];
  for (const line of lines) {
    const key = sessionLineKey(line);
    const left = unanswered.get(key) ?? 0;
    if (left === 0) missing.push(line);
    else unanswered.set(key, left - 1);
  }
  return missing;
}

/**
 * Brings a stored project's session log up to a folder's: every line of the folder's log that the store does not hold is appended to the
 * store, so the save that follows can write the folder's history back. Nothing the store holds is changed or reordered. A log that differs
 * from the folder's is merged, not refused (project-format §4).
 */
async function carryFolderSessions(store: RuntimeStore, projectId: string, folderLog: readonly SessionRecord[]): Promise<void> {
  const held = await readSessions(store, projectId);
  for (const record of linesNotHeld(folderLog, held)) {
    await appendSession(store, { projectId, record });
  }
}

/**
 * The errors that mean "this caotang.json will not load", where the §5 ladder applies: one that will not parse, or one whose fields fail the
 * schema. A manifest this build refuses outright (another app, a newer format: `ProjectRefusedError`) is not one of them, and is refused.
 */
export function isUnreadableManifest(error: unknown): boolean {
  if (error instanceof ProjectRefusedError) return false;
  return error instanceof ManifestUnreadableError || error instanceof ProjectValidationError;
}

/** The ladder's offer for a folder or bundle, or the plain reason it has none. Read only: nothing is written here. */
export async function recoveryFor(
  name: string,
  fs: ArtifactFs,
  sessions: readonly SessionRecord[],
  folder: DirectoryHandleLike | null,
  digests: ReadonlyMap<string, string>,
): Promise<PendingRecovery> {
  const found = await recoverProject(fs);
  if (found.status === 'unrecoverable') {
    throw new Error(
      'Caotang could not find a readable copy of this project. caotang.json cannot be read, and there is no backup or document file to rebuild it from.',
    );
  }
  return { name, offer: found.offer, fs, sessions, folder, digests };
}

/** A file's text when the file system holds it, else `undefined`. */
async function readIfPresent(fs: ArtifactFs, path: string): Promise<string | undefined> {
  return (await fs.exists(path)) ? fs.read(path) : undefined;
}

/**
 * Import a `.caotang` bundle as a fresh working copy. A bundle whose `caotang.json` will not load is offered its recovery
 * (`recover`), and is opened only when the writer accepts it (`completeRecovery`).
 */
export async function importBundle(store: RuntimeStore, bytes: Uint8Array, name: string): Promise<OpenOutcome> {
  const unpacked = await importProjectZip(bytes);
  let loaded: LoadResult;
  try {
    loaded = await readProject(unpacked.fs);
  } catch (error) {
    if (!isUnreadableManifest(error)) throw error;
    return { kind: 'recover', recovery: await recoveryFor(name, unpacked.fs, unpacked.sessions, null, new Map()) };
  }
  const resume: BundleResume = {
    kind: 'bundle',
    sessions: unpacked.sessions,
    assets: unpacked.assets,
    coherence: await readIfPresent(unpacked.fs, COHERENCE_FILE),
    tasks: await readIfPresent(unpacked.fs, TASKS_FILE),
    sourcesBytes: unpacked.sourcesBytes,
    researchBytes: unpacked.researchBytes,
    sourceFiles: unpacked.sourceFiles,
  };
  // A bundle's non-UTF-8 files pause the import the same way a folder's do: the answers are applied to the
  // unpacked copy in memory, before the project is adopted — so the working copy is made from the converted text.
  if (loaded.encodingIssues.length > 0) {
    return { kind: 'encoding', encoding: { name, issues: loaded.encodingIssues, fs: unpacked.fs, resume, cancelNote: '' } };
  }
  return { kind: 'opened', opened: await adoptBundle(store, loaded, resume, []) };
}

type BundleResume = Extract<EncodingResume, { readonly kind: 'bundle' }>;

/** Adopts an unpacked bundle's load with everything the bundle carried beside it, `lines` said ahead of the load's own notices. */
export function adoptBundle(store: RuntimeStore, loaded: LoadResult, bundle: BundleResume, lines: readonly string[]): Promise<Opened> {
  return adopt(store, loaded.state, {
    sessions: bundle.sessions,
    notices: [...lines, ...noticesOf(loaded.notices)],
    droppedFields: droppedFieldsOf(loaded.notices),
    assets: bundle.assets,
    coherence: bundle.coherence,
    tasks: bundle.tasks,
    sources: { sourcesBytes: bundle.sourcesBytes, researchBytes: bundle.researchBytes, sourceFiles: bundle.sourceFiles },
  });
}

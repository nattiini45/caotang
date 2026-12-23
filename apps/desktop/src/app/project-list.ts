/**
 * The projects this browser keeps, and the session every open makes: the session defaults, the one-tab lease, the projects list and
 * its order, create, open and remove, the leave suggestion and the demo sample (lifecycle.ts says what the lifecycle promises).
 */

import { t } from '@lingui/core/macro';
import type { McpReadHook, ModelHook } from '@caotang/harness';
import { collatorFor } from '@caotang/i18n';
import type { McpClient } from '@caotang/mcp-client';
import type { SkillState } from '@caotang/skills';
import {
  createEmptyManifest,
  createProjectState,
  deleteProject,
  listProjectIds,
  markRunsInterrupted,
  parseSessionsLog,
  readProjectState,
  SESSIONS_FILE,
  writeSessionsFile,
  type ArtifactFs,
  type PermissionRule,
  type ProjectState,
  type RetentionConfig,
  type RuntimeStore,
  type SessionRecord,
} from '@caotang/store';

import { formatterLocale } from '../i18n/format-locale.js';
import { interfaceCollator } from '../i18n/locale.js';
import { attachCoherence } from './coherence-io.js';
import { sampleProjectState } from './demo.js';
import type { ElicitationStore } from './elicitation.js';
import type { StoredExtension } from './extensions-commands.js';
import { forgetFolder } from './folder-memory.js';
import { folderArtifactFs, type DirectoryHandleLike } from './fs-access.js';
import { dropHistoryOf } from './history-store.js';
import { requestInkCompilerFor } from './ink-compiler.js';
import { sampleToReuse } from './integrity-model.js';
import { MacroReviews, dropMacroReviewsOf } from './macro-reviews.js';
import { nativeFolderId } from './native-folders.js';
import { recoverPending, recoveryNotice } from './pending-journal.js';
import { shadowOf, type Shadow } from './persistence-plan.js';
import { forgetPictureNotices } from './picture-notices.js';
import { ProjectAssets, forgetBrowserAssets } from './project-assets.js';
import { acquireProjectLease, ProjectOpenElsewhereError, type ProjectLease } from './project-lease.js';
import type { SaveChannel } from './save-channel.js';
import { ScopedRules, dropScopedRulesOf } from './scoped-rules.js';
import { ProjectSession, type SessionCoherence } from './session.js';
import { SkillReviews, dropReviewsOf } from './skill-reviews.js';
import { dropTaskConsentsOf } from './task-consents.js';
import { dropTaskRunsOf } from './task-runs.js';
import { dropTasksOf } from './task-store.js';
import { openTasksHome } from './tasks-io.js';

/* lingui-set comment="Interpolated values: count, path, reason" */

/**
 * What the settings say a session starts with: the autosave debounce and the checkpoint limits (ui-modules §5.1). The app
 * sets it at start-up and after a change; a session reads it when it is made, so a change applies to the projects opened
 * after it. The defaults are the spec's, so a session made before any setting exists behaves as it did.
 */
export interface SessionDefaults {
  readonly saveChannels?: readonly SaveChannel[];
  readonly debounceMs?: number;
  readonly retention?: RetentionConfig;
  /** The app's MCP client, so the agent's `tool.search` and `mcp.invoke` reach the servers the writer connected (extensibility §5). */
  readonly mcp?: { readonly client: McpClient };
  readonly mcpHooks?: (projectId: string) => readonly McpReadHook[];
  readonly modelHooks?: (projectId: string) => readonly ModelHook[];
  /** What the agent's coherence tools read from the app: the checks the writer has on, and the review's model (coherence.md §7). */
  readonly coherence?: SessionCoherence;
  /** The writer's own agent rules, read by every session at each agent call (Settings › Agent; agent-harness §4). */
  readonly appRules?: () => readonly PermissionRule[];
  /** The app's elicitation store, so the panel can render a server's mid-call question and carry the writer's answer back. */
  readonly elicitation?: ElicitationStore;
  /** The skills of the writer's enabled extensions, as harness states (extensions.md §5). */
  readonly extensionStates?: () => readonly SkillState[];
  /** The installed extensions, for the carried notices of extensions.md §7. */
  readonly installedExtensions?: () => readonly StoredExtension[];
}

let defaults: SessionDefaults = {};

/** Replaces the session defaults. Called by the app, never by a test that builds a session directly. */
export function setSessionDefaults(next: SessionDefaults): void {
  defaults = next;
}

export interface Opened {
  readonly session: ProjectSession;
  /** Things the load noticed, each a sentence for a person: the identity made at open, a migration, a value the load changed, an orphan. */
  readonly notices: readonly string[];
  /**
   * The fields the file carries that Caotang keeps in memory but does not use, by name (project-format §6). The next save drops them, so the
   * open says so, and says nothing else is dropped.
   */
  readonly droppedFields: readonly string[];
  /** Set when an import or folder open took a fresh id because the original was already here. */
  readonly copiedFrom: string | null;
  /**
   * Set when the writer chose to keep this browser's version of a folder's project (`answerFolderDiffers`): the workspace saves the project to
   * this folder as it opens, through the folder save and its questions.
   */
  readonly saveToFolder?: DirectoryHandleLike;
}

/**
 * The project leases a session on this page holds, by project id: each resolves when its session gives the lease back. The shell leaves a
 * project at once and closes its session after (App `goHome`), so the projects list can be shown while that close still holds the lease.
 */
const heldHere = new Map<string, Promise<void>>();

/** How long a removal waits for this page's own session on the project to close (`removeProject`). */
const OWN_CLOSE_WAIT_MS = 10_000;

/** The project's lease, or the refusal: another tab has the project open. */
export async function leaseFor(projectId: string): Promise<ProjectLease> {
  const lease = await acquireProjectLease(projectId);
  if (lease === null) throw new ProjectOpenElsewhereError(projectId);
  // The lease is recorded as this page's until it is given back, so the projects list does not take a project this page is still closing
  // for one another tab holds (`openElsewhere`).
  let given: () => void = () => undefined;
  const back = new Promise<void>((resolve) => {
    given = resolve;
  });
  heldHere.set(projectId, back);
  return {
    release() {
      lease.release();
      if (heldHere.get(projectId) === back) heldHere.delete(projectId);
      given();
    },
  };
}

/** Runs `work` under a lease no session holds yet: a failure gives the lease back and is rethrown. */
export async function releasingOnFailure<T>(lease: ProjectLease, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    lease.release();
    throw error;
  }
}

/** Runs `work` on a session no caller holds yet: a failure closes the session, which gives its lease back, and is rethrown. */
export async function closingOnFailure<T>(session: ProjectSession, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    await session.closeSafely().catch(() => undefined);
    throw error;
  }
}

/**
 * The binary assets of each project this page has opened, made or imported, by project id (project-assets.ts). A session
 * takes its project's store from here, so a project closed and opened again in the same tab keeps its cover. The store
 * lives as long as the page: a reload clears it, which is why the project panel says what keeps a cover.
 */
const assetsByProject = new Map<string, ProjectAssets>();

export function assetsFor(projectId: string): ProjectAssets {
  let assets = assetsByProject.get(projectId);
  if (assets === undefined) {
    assets = new ProjectAssets();
    // Bound where the store is made, so a project read from the projects list, with no session, reads its pictures from the browser's copy.
    void assets.persistFor(projectId);
    assetsByProject.set(projectId, assets);
  }
  return assets;
}

/**
 * Constructs a session with the current defaults, and loads its coherence file before it is returned, so the findings tab
 * and the scene declarations read the file from their first render. Every session the lifecycle opens goes through here, and
 * it holds the project's lease from the moment it is made until it closes. A session that fails to start gives the lease back.
 */
export async function sessionFor(
  store: RuntimeStore,
  state: ProjectState,
  shadow: Shadow | null,
  lease: ProjectLease,
  folder: DirectoryHandleLike | null = null,
): Promise<ProjectSession> {
  let session: ProjectSession | undefined;
  const projectId = state.manifest.project.id;
  const nativeId = nativeFolderId(folder);
  const assets = nativeId === undefined ? assetsFor(projectId) : new ProjectAssets();
  const nativeFs = nativeId !== undefined && folder !== null ? folderArtifactFs(folder) : undefined;
  try {
    // The lease allows one live tab per project, so an agent run still marked running or waiting on a card is one whose tab is gone: it is
    // interrupted, and only the writer resumes or discards it (agent-harness §5.1). A store that cannot be written does not stop the open.
    await markRunsInterrupted(store, projectId).catch(() => 0);
    session = new ProjectSession({
      ...defaults,
      store,
      projectId,
      state,
      shadow,
      ...(nativeFs === undefined ? {} : { sessionLog: {
        read: () => folderSessionsOf(nativeFs),
        append: async (record) => {
          await writeSessionsFile(nativeFs, [...await folderSessionsOf(nativeFs), record]);
        },
      } }),
      // The writer's reviews of this project's skills are kept in the app database, and never in the project (skill-reviews.ts).
      skillReviews: await SkillReviews.open(projectId),
      macroReviews: await MacroReviews.open(projectId),
      scopedRules: await ScopedRules.open(projectId),
      assets,
      // The agent's image check reads the project's images at each call (storyboard.md §4).
      presentAssets: () => assets.presentIds(),
      onClosed: () => lease.release(),
    });
    await attachCoherence(session, store, folder);
    // The recurring tasks are read the same way, and a failure to read them is a notice in the Tasks panel and never a reason not to open.
    session.attachTasks(await openTasksHome(projectId, store, folder));
    // The dialogue checks compile Ink synchronously, so a project with a dialogue container opens once the compiler has loaded (ink-compiler.ts).
    // A failed load does not stop the open: the dialogue views say so and offer Try again.
    await requestInkCompilerFor(state);
    // Words the last page held when it went away are put back (or offered) before the editor mounts (pending-journal.ts).
    if (nativeId === undefined) session.setReloadNotice(recoveryNotice(await recoverPending(session)));
    // The undo kept for a document this project no longer has goes (history-store.ts).
    void dropHistoryOf(projectId, new Set(state.documents.keys()));
  } catch (error) {
    if (session === undefined) lease.release();
    else await session.closeSafely().catch(() => undefined);
    throw error;
  }
  // The writer has a copy of what was just opened or made, so the export check measures changes from here.
  session.markExported();
  return session;
}

export async function settleForOpen(session: ProjectSession): Promise<ProjectSession> {
  return closingOnFailure(session, async () => {
    await session.settle();
    session.handle.opened();
    return session;
  });
}

/** A new project's state is never written before its session takes the lease, makes it and settles. */
async function openNew(store: RuntimeStore, state: ProjectState): Promise<ProjectSession> {
  return settleForOpen(await sessionFor(store, state, null, await leaseFor(state.manifest.project.id)));
}

/** A new project's title: the name the writer typed, or the untitled one. */
export function projectTitle(name: string): string {
  return name.trim() === '' ? t`Untitled project` : name.trim();
}

/**
 * The session log a folder holds (project-format §4), or none when the folder has no `sessions.jsonl`. A line the parser cannot read is
 * counted by it and left out here, as a bundle's log is read (zip.ts), so one damaged line does not refuse the open.
 */
export async function folderSessionsOf(fs: ArtifactFs): Promise<SessionRecord[]> {
  if (!(await fs.exists(SESSIONS_FILE))) return [];
  return parseSessionsLog(await fs.read(SESSIONS_FILE)).records;
}

export interface ProjectSummary {
  readonly id: string;
  readonly name: string;
  readonly documents: number;
  readonly words: number;
}

/**
 * The projects screen's order (i18n.md §4.3): by name in the formatter locale, then by id so the order is total and stable.
 * The list mixes projects written in different languages, so there is no one project language to sort by; these are UI rows,
 * and they sort with the interface.
 */
export function projectOrder(a: ProjectSummary, b: ProjectSummary, locale: string = formatterLocale()): number {
  return collatorFor(locale).compare(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export async function listProjects(store: RuntimeStore): Promise<ProjectSummary[]> {
  const ids = await listProjectIds(store);
  const summaries: ProjectSummary[] = [];
  for (const id of ids) {
    const state = await readProjectState(store, id);
    summaries.push({
      id,
      name: state.manifest.project.name,
      documents: state.manifest.tree.filter((node) => node.type === 'document').length,
      words: Object.values(state.manifest.derived.wordCounts).reduce((sum, count) => sum + count, 0),
    });
  }
  return orderProjects(summaries);
}

/**
 * The order of the projects on Home. Projects can each be in a different language, so their names compare by the formatter
 * locale (`interfaceCollator()`), without case or accents and with numbers by value, then by id.
 */
export function orderProjects<T extends { readonly name: string; readonly id: string }>(summaries: T[]): T[] {
  const names = interfaceCollator();
  return summaries.sort((a, b) => names.compare(a.name, b.name) || a.id.localeCompare(b.id));
}

/** A new project: the three fixed roots and nothing else (ui-modules §2.4 — the empty state carries the next step). */
export async function createProject(store: RuntimeStore, name: string): Promise<ProjectSession> {
  return openNew(store, createProjectState(createEmptyManifest(projectTitle(name))));
}

/**
 * The sample manuscript the first-run card opens (demo.ts). It is a new project each time, so a demo run always starts from
 * the sample's own text, and its id is returned so the settings can say which projects are samples.
 */
export async function createSampleProject(store: RuntimeStore): Promise<ProjectSession> {
  return openNew(store, sampleProjectState());
}

/**
 * The sample a demo run works on: the writer's existing sample when it is still in this browser, so each demo click does not
 * make another copy, or a new one when there is none. `created` says which, so the caller records a new sample id only then.
 */
export async function openOrCreateSample(
  store: RuntimeStore,
  knownSampleIds: readonly string[],
): Promise<{ readonly session: ProjectSession; readonly created: boolean }> {
  const reuse = sampleToReuse(knownSampleIds, await listProjectIds(store));
  if (reuse !== null) return { session: await openProject(store, reuse), created: false };
  return { session: await createSampleProject(store), created: true };
}

/** The part of the settings a demo run reads, and records its sample in. The app's settings store has this shape. */
export interface DemoSettings {
  current(): { readonly sampleProjectIds: readonly string[] };
  update(patch: { readonly sampleProjectIds: readonly string[] }): Promise<unknown>;
}

/**
 * The sample a demo run opens (`openOrCreateSample`), and the settings' record of a sample made here, so the next run reuses it. When
 * that record cannot be written the sample is closed, because the shell will not show it and nothing else would give its lease back.
 * The failure is passed on to the caller.
 */
export async function openDemoSample(store: RuntimeStore, settings: DemoSettings): Promise<ProjectSession> {
  const { session, created } = await openOrCreateSample(store, settings.current().sampleProjectIds);
  if (!created) return session;
  return closingOnFailure(session, async () => {
    await settings.update({ sampleProjectIds: [...settings.current().sampleProjectIds, session.projectId] });
    return session;
  });
}

/**
 * An existing project from the runtime store. Its shadow is the state it was just read from. The session is settled before it is
 * handed back, which runs the image check (storyboard.md §2.2): a reference to a file the project does not hold is dropped, and
 * named by `imageDropNotice`, when the project opens and not when the storyboard does.
 */
export async function openProject(store: RuntimeStore, projectId: string): Promise<ProjectSession> {
  // The lease comes first: the state is read only once no other tab can write it, so the shadow is never behind a write.
  const lease = await leaseFor(projectId);
  const state = await releasingOnFailure(lease, () => readProjectState(store, projectId));
  // A session that fails to settle is closed, which gives the lease back: no caller holds it.
  return settleForOpen(await sessionFor(store, state, shadowOf(state), lease));
}

/** The open's sentence for image references the check dropped (`ProjectSession.imageNotices`), or none. The storyboard names them. */
export function imageDropNotice(session: ProjectSession): string[] {
  const dropped = session.imageNotices().length;
  if (dropped === 0) return [];
  return [
    dropped === 1
      ? t`A shot lost its picture because the file is not in the project. The storyboard names it.`
      : t`${{ count: dropped }} shots lost their pictures because the files are not in the project. The storyboard names them.`,
  ];
}

export function hookNotice(session: ProjectSession): string[] {
  const count = session.state.manifest.agent?.hooks?.length ?? 0;
  return count === 0 ? [] : [count === 1
    ? t`This project defines one hook. Review it in Settings › Hooks.`
    : t`This project defines ${{ count }} hooks. Review them in Settings › Hooks.`];
}

/**
 * Removes a project from this browser. The removal takes the project's lease, as an open does, so a project another tab has open is
 * not deleted under that tab: the removal is refused with the reason. The lease is given back once the project is gone.
 */
export async function removeProject(store: RuntimeStore, projectId: string): Promise<void> {
  // A session on this page that still holds the project is closing (`heldHere`): the removal waits for it, rather than calling it another tab.
  // The wait is bounded, so a close that never ends refuses the removal instead of leaving it waiting.
  const closing = heldHere.get(projectId);
  if (closing !== undefined) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([closing, new Promise((resolve) => (timer = setTimeout(resolve, OWN_CLOSE_WAIT_MS)))]);
    clearTimeout(timer);
  }
  const lease = await acquireProjectLease(projectId);
  if (lease === null) throw new ProjectOpenElsewhereError(projectId);
  try {
    await deleteProject(store, projectId);
    // What this browser keeps beside the project goes with it: its images (a project made again later must not inherit a removed cover or
    // a shot's picture), the folder it remembers (folder-memory.ts), the writer's reviews of its skills and macros, its folder-scoped allow
    // rules (scoped-rules.ts, #520), its background tasks with the runs and consents of its recurring ones, which hold text drawn from it,
    // and what the writer answered about keeping its pictures safe (picture-notices.ts).
    assetsByProject.delete(projectId);
    const forget: readonly ((id: string) => Promise<void>)[] = [
      forgetBrowserAssets, forgetFolder, dropReviewsOf, dropMacroReviewsOf, dropScopedRulesOf,
      dropTasksOf, dropTaskRunsOf, dropTaskConsentsOf, forgetPictureNotices,
    ];
    for (const drop of forget) await drop(projectId);
  } finally {
    lease.release();
  }
}

/**
 * Whether another tab holds the project open, so that it cannot be removed from here. The list asks before it offers Remove, so it
 * can say why instead of offering a removal that would be refused. The lease is taken for a moment and given back. A lease this page
 * holds is not another tab's: the list is shown only once the workspace has left its project, so a session that holds one is closing.
 */
export async function openElsewhere(projectId: string): Promise<boolean> {
  if (heldHere.has(projectId)) return false;
  const lease = await acquireProjectLease(projectId);
  if (lease === null) return true;
  lease.release();
  return false;
}

/** What the projects screen suggests after a project was left with changes since the writer last had a copy (project-format §8). */
export interface LeaveSuggestion {
  readonly projectId: string;
  readonly name: string;
}

/** The suggestion waiting for the projects screen to show it once. */
let leaveSuggestion: LeaveSuggestion | null = null;

/** Keeps a suggestion for the projects screen, which the shell leaves for when it leaves a project with unexported changes. */
export function noteLeaveSuggestion(suggestion: LeaveSuggestion): void {
  leaveSuggestion = suggestion;
}

/** The waiting suggestion, if there is one, without taking it. A render reads it this way, so it can run twice under StrictMode. */
export function peekLeaveSuggestion(): LeaveSuggestion | null {
  return leaveSuggestion;
}

/** Takes the waiting suggestion, if there is one: the projects screen shows it once. */
export function takeLeaveSuggestion(): LeaveSuggestion | null {
  const next = leaveSuggestion;
  leaveSuggestion = null;
  return next;
}

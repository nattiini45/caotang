/**
 * The folder-save rig the integrity model spec runs on: an in-memory folder holding the fixture project, a session opened from it
 * with the folder's copy as its baseline, the writer's yes to a save's question, a damaged folder or bundle to recover, and the
 * helpers that name a refusal or a carried session log. Not a spec file: it is imported. It lives in e2e/unit because it imports app
 * modules, which only this folder's Lingui transform can load (playwright.config.ts).
 */

import { codexEntry } from '../../packages/store/src/testing.js';
import type { Finding } from '../../packages/coherence/src/index.js';
import {
  MANIFEST_FILE,
  MemoryIndexedDb,
  SESSIONS_FILE,
  ZIP_ENGINE,
  exportProjectZip,
  openRuntimeStore,
  serializeSessionsLog,
  writeDocumentBody,
  writeProject,
  writeProjectState,
  type ArtifactFs,
  type CodexEntry,
  type ProjectState,
  type RuntimeStore,
  type SessionRecord,
} from '../../packages/store/src/index.js';

import { ProjectSession } from '../../apps/desktop/src/app/session.js';
import { shadowOf } from '../../apps/desktop/src/app/persistence-plan.js';
import { acquireProjectLease } from '../../apps/desktop/src/app/project-lease.js';
import {
  answerFolderDiffers,
  folderOverwriteSnapshotFor,
  openFolder,
  previewFolderChanges,
  saveFolder,
  type FolderSaveOutcome,
  type OpenOutcome,
} from '../../apps/desktop/src/app/lifecycle.js';
import { folderArtifactFs, type DirectoryHandleLike } from '../../apps/desktop/src/app/fs-access.js';

import { expect, expectKind, IDS, project, type Track } from './fixtures.js';
import { memoryFolderNamed, type MemoryFolder } from './memory-folder.js';

/** Deletes the document `id` from `state`, body and tree node, as a delete in the tab leaves it. */
export function deleteDocument(state: ProjectState, id: string): void {
  state.documents.delete(id);
  state.manifest.tree = state.manifest.tree.filter((node) => node.id !== id);
}

/** A codex entry with the fields a folder's codex file names (the store's own fields), for the names a change is given. */
export function namedEntry(id: string, name: string): CodexEntry {
  const at = '2026-10-08T09:00:00.000Z';
  return codexEntry({ id, name, description: 'The lighthouse keeper’s daughter.', createdAt: at, updatedAt: at });
}

/** Fails unless the project's lease is free now: a lease is granted at once, and given back. */
export async function expectLeaseFree(projectId: string): Promise<void> {
  const lease = await acquireProjectLease(projectId);
  expect(lease).not.toBeNull();
  lease?.release();
}

/**
 * A session on a fresh in-memory store, as the lifecycle makes one, with the page's visibility and page-hide events stood in for. It is
 * closed when the test ends.
 */
export async function sessionOf(state: ProjectState, track: Track): Promise<{ session: ProjectSession; store: RuntimeStore }> {
  const store = await openRuntimeStore(new MemoryIndexedDb());
  await writeProjectState(store, state);
  const session = track(new ProjectSession({ store, projectId: state.manifest.project.id, state, shadow: shadowOf(state) }));
  return { session, store };
}

/** Another tab stores newer text for Scene A first, so this session's write of it is refused and the session stops. */
export async function stopByStaleWrite(session: ProjectSession, store: RuntimeStore): Promise<void> {
  await writeDocumentBody(store, {
    projectId: session.projectId,
    docId: IDS.sceneA,
    body: 'Another tab, saved first',
    expectedRevision: 0,
  });
  session.dispatch('doc.write', { docId: IDS.sceneA, body: 'This tab, typed' });
  await session.settle();
  expect(session.saveState()).toBe('conflict');
}

/** One open finding on Scene A. The cast is the store's own record of a finding, which is all a save or a dismissal reads. */
export const openFinding = (): Finding =>
  ({ id: 'f_AAAAAAAAAA', status: 'open', updatedAt: '2026-10-01T09:00:00.000Z', evidence: [{ docId: IDS.sceneA }] }) as unknown as Finding;

/** A bundle of the fixture project with its `caotang.json` cut short, and a backup of the good one beside it when asked. */
export async function corruptBundle(options: { backup: boolean; documents: boolean }): Promise<Uint8Array> {
  const exported = await exportProjectZip(project());
  const { unzipSync, zipSync } = await ZIP_ENGINE.load();
  const entries = unzipSync(exported.bytes);
  const good = entries['caotang.json'];
  if (good === undefined) throw new Error('the fixture bundle has no caotang.json');
  if (options.backup) entries['caotang.json.bak.1'] = good;
  entries['caotang.json'] = new TextEncoder().encode('{"formatVersion": 1, "project": ');
  if (!options.documents) for (const name of Object.keys(entries)) if (name.startsWith('docs/')) delete entries[name];
  return zipSync(entries);
}

/**
 * A folder whose caotang.json is cut short, with the good manifest kept as bak.1: what a folder looks like after a torn save. The
 * second write is what rotates the first manifest into the backup.
 */
export async function damagedFolder(): Promise<DirectoryHandleLike> {
  const root = await folderOf('Fixture Book');
  const fs = folderArtifactFs(root);
  await writeProject(fs, project());
  await fs.writeAtomic(MANIFEST_FILE, '{"formatVersion": 1, "project": ');
  return root;
}

/** A fixture scene's file as another program writes it: front matter naming the scene, then `body`. */
export function sceneFile(id: string, title: string, body: string): string {
  return `---\nid: ${id}\ntitle: ${title}\n---\n\n${body}\n`;
}

/** The refusal of a save that would write over the fixture scene `id`, which another program changed; `extra` says when it was seen. */
export function sceneRefusal(id: string, title: string, extra: { partial?: true; after?: true } = {}): FolderSaveOutcome {
  const label = `the document “${title}”`;
  return {
    kind: 'refused',
    reason: 'files',
    files: [{ label, change: 'changed' }],
    previewFiles: [{ path: `docs/${id}.md`, label, change: 'changed' }],
    ...extra,
  };
}

/** The ids of a state's documents, as a session's folder baseline names them. */
export function documentIdsOf(state: ProjectState): string[] {
  return state.manifest.tree.filter((node) => node.type === 'document').map((node) => node.id);
}

/** A folder named `name` holding `state`, as a save of it leaves it. */
export async function folderOf(name: string, state: ProjectState = project()): Promise<MemoryFolder> {
  const root = memoryFolderNamed(name);
  await writeProject(folderArtifactFs(root), state);
  return root;
}

export type Differs = Extract<OpenOutcome, { kind: 'differs' }>['differs'];

/** Opens a folder whose book differs from the project this browser keeps: the question the open asks. */
export async function askedDiffers(store: RuntimeStore, root: DirectoryHandleLike): Promise<Differs> {
  const asked = await openFolder(store, root);
  expectKind(asked, 'differs', 'the open should ask which version to keep');
  return asked.differs;
}

/** `differs` with a session line no reader accepts, so a "use the folder's version" answer fails after it removed this browser's copy. */
export function withUnreadableLog(differs: Differs): Differs {
  return { ...differs, folderLog: [{ startedAt: 'not a time' } as unknown as SessionRecord] };
}

/** Answers "use the folder's version" on a question whose folder log cannot be read: the adopt fails after removing this browser's copy. */
export async function failedAdopt(store: RuntimeStore, root: DirectoryHandleLike): Promise<void> {
  const asked = await askedDiffers(store, root);
  await expect(answerFolderDiffers(store, withUnreadableLog(asked), 'use-folder')).rejects.toThrow();
}

/** Opens a folder that must open as a project, and returns what opened. */
export async function openedFolder(store: RuntimeStore, root: DirectoryHandleLike): Promise<Extract<OpenOutcome, { kind: 'opened' }>['opened']> {
  const outcome = await openFolder(store, root);
  expectKind(outcome, 'opened', 'expected the folder to open');
  return outcome.opened;
}

/**
 * A session whose project is in an in-memory folder, with the folder's copy as its baseline, as opening the folder leaves it. It is
 * closed when the test ends.
 */
export async function folderSession(track: Track, state: ProjectState = project()): Promise<{ session: ProjectSession; root: MemoryFolder; store: RuntimeStore }> {
  const root = await folderOf('Fixture Book', state);
  // The session is opened from the folder as the lifecycle opens one, so its folder copy holds the digests and titles a folder open takes.
  const store = await openRuntimeStore(new MemoryIndexedDb());
  const { session } = await openedFolder(store, root);
  return { session: track(session), root, store };
}

export type Refusal = Extract<FolderSaveOutcome, { kind: 'refused' }>;

/** A save to `root` that must be refused: the question it asks the writer. */
export async function refusedSave(session: ProjectSession, root: DirectoryHandleLike): Promise<Refusal> {
  const outcome = await saveFolder(session, root);
  expectKind(outcome, 'refused', 'the save should ask before overwriting');
  return outcome;
}

/** The writer's yes to `question`: the save again, over the folder as the question saw it. */
export function answerYes(session: ProjectSession, root: DirectoryHandleLike, question: Refusal): Promise<FolderSaveOutcome> {
  const overwriteSnapshot = folderOverwriteSnapshotFor(question);
  if (overwriteSnapshot === undefined) throw new Error('the refusal should retain its overwrite snapshot');
  return saveFolder(session, root, { overwriteConfirmed: true, overwriteSnapshot });
}

/** A save the folder's current state asks about, and the writer's yes to it. */
export async function confirmFolderOverwrite(session: ProjectSession, root: DirectoryHandleLike): Promise<FolderSaveOutcome> {
  return answerYes(session, root, await refusedSave(session, root));
}

/** Fails unless the previews of `question` are one per entry, each showing the folder text written at its own path. */
export async function expectOwnPreviews(session: ProjectSession, root: DirectoryHandleLike, question: Refusal, entries: Array<{ path: string; text: string }>): Promise<void> {
  const { previews } = await previewFolderChanges(session, root, question.previewFiles ?? []);
  expect(previews).toHaveLength(entries.length);
  for (const entry of entries) {
    expect(previews.find((item) => item.path === entry.path)?.lines).toContainEqual({ kind: 'folder', text: entry.text });
  }
}

/** The folder a confirmed save kept what it replaced in; fails unless the save was made and kept one. */
export function backupOf(outcome: FolderSaveOutcome): string {
  expectKind(outcome, 'saved', 'the confirmed save should be made');
  if (outcome.backup === undefined) throw new Error('the confirmed save should keep a backup');
  return outcome.backup;
}

/** A session line for the log, `n` minutes into the day, so each line is its own. */
export function sessionLine(n: number): SessionRecord {
  const at = new Date(Date.UTC(2026, 9, 14, 9, n)).toISOString();
  return { startedAt: at, endedAt: at, wordsWritten: n, docIds: [] };
}

/** A folder holding the fixture and the session `lines`, opened once into `store` and closed, so the store holds those lines too. */
export async function carriedFolder(store: RuntimeStore, lines: SessionRecord[]): Promise<{ root: MemoryFolder; fs: ArtifactFs; projectId: string }> {
  const root = await folderOf('Fixture Book');
  const fs = folderArtifactFs(root);
  await fs.writeAtomic(SESSIONS_FILE, serializeSessionsLog(lines));
  const first = await openedFolder(store, root);
  await first.session.close();
  return { root, fs, projectId: first.session.projectId };
}

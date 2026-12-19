/**
 * What the folder session knows about the files of a project folder: the refusals it raises, the manifest text on disk, which files a
 * save owns, and their digests. `folder.ts` holds the session itself.
 */

import {
  bodyStemOf,
  digestOfFile,
  isBodyFileName,
  isBodyType,
  isTransientFileError,
  MANIFEST_FILE,
  PRODUCTION_FORMAT,
  projectFileDigests,
  serializeManifest,
  type ProjectState,
} from '@caotang/store';
import { isIdWithPrefix, isRecord } from '@caotang/ids';

import type { NodeArtifactFs } from './node-fs.js';
import type { FolderVoice } from './voice.js';

/** The folder holds no project, and the host did not ask for one to be made. */
export class NoProjectError extends Error {
  constructor(
    readonly root: string,
    reason: string,
    hint: string = '',
  ) {
    super(`no Caotang project at ${root}: ${reason}.${hint === '' ? '' : ` ${hint}`}`);
    this.name = 'NoProjectError';
  }
}

/**
 * The project folder changed on disk since this host last saved it, because another
 * program changed `caotang.json`, or changed, removed or added a document or codex file.
 * `applied` says whether the change had already been made in memory when the error was
 * raised (a save that was refused) or whether it was refused before it began (a write
 * made after the folder changed). Either way writes stop until the host reads the folder
 * again. `cause` names what was found, in words.
 *
 * The message names the project by name, never by the folder path: it is read by an
 * external caller, and the machine's own path to the project is a stronger identifier
 * than any file name (§4 rule 5). The path stays on the operator's own lines, which
 * a host's caller writes to stderr.
 */
export class FolderChangedError extends Error {
  constructor(
    readonly root: string,
    readonly project: string,
    readonly applied: boolean,
    cause: string = 'changed or removed caotang.json',
    /** The change was written to the folder before another program changed caotang.json after it, so the folder may not hold it. */
    readonly saved: boolean = false,
    voice: FolderVoice,
    /** Set when a timeline batch stopped part way: the folder holds half a batch, which is not another program's change. */
    partway?: string,
  ) {
    super(
      partway === undefined
        ? `the project “${project}” changed on disk since ${voice.program} last saved it, because another program ${cause}. ` +
            `Writes are stopped, so that this copy cannot overwrite that work. ${outcomeWords(applied, saved)} ` +
            voice.reload
        : `the project “${project}” was only partly saved by a timeline batch (${partway}). ` +
            `Writes are stopped, so that this copy cannot paper over what the folder holds now. ${voice.reload}`,
    );
    this.name = 'FolderChangedError';
  }
}

/** What happened to the change, in words, for a {@link FolderChangedError}. */
function outcomeWords(applied: boolean, saved: boolean): string {
  if (saved) return 'The change was saved, and then another program changed caotang.json, so the folder may not hold it.';
  return applied ? 'The change is in memory and is not saved.' : 'Nothing was written.';
}

/** The operating system's code of a failure (`EBUSY`), when it gave one. */
export function errorCodeOf(error: unknown): string | undefined {
  return isRecord(error) && 'code' in error ? String(error['code']) : undefined;
}

/** The class of a failure, for a save's own words: the operating system's code where it gave one, else the error's name. */
export function errorNameOf(error: unknown): string {
  if (isRecord(error) && typeof error['code'] === 'string') return error['code'];
  return error instanceof Error ? error.name : 'an error';
}

/**
 * The manifest text the folder holds, or `undefined` when none can be read. Windows reports a file another
 * program has open as a sharing error for a moment, so those are retried, as the port retries a rename. A
 * missing file, or one that stays unreadable, is `undefined`, which the save check treats as a change.
 */
export async function manifestOnDisk(fs: Pick<NodeArtifactFs, 'read'>): Promise<string | undefined> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fs.read(MANIFEST_FILE);
    } catch (error) {
      const code = errorCodeOf(error);
      const transient = code === 'EBUSY' || code === 'EPERM' || code === 'EACCES';
      if (!transient || attempt >= 6) return undefined;
      await new Promise((done) => setTimeout(done, 25 * attempt));
    }
  }
}

/**
 * The manifest text `writeProject` writes for this state at `stamp`. It stamps `modifiedAt`
 * the way `writeProject` does and serializes in the same format, so this is the text the
 * folder holds once the save is done, and a later read can be checked against it.
 */
export function manifestTextAt(state: ProjectState, stamp: Date): string {
  state.manifest.project.modifiedAt = stamp.toISOString();
  return serializeManifest(state.manifest, PRODUCTION_FORMAT);
}

/**
 * A document file of the project: a body file (`.md`, `.fountain` or `.ink`) whose stem is a document id (project-format §1, §3).
 * The save may write one of these, and a file of this shape that no manifest names is another program's to keep.
 */
export function isDocumentFileName(name: string): boolean {
  return isBodyFileName(name) && isIdWithPrefix('n', bodyStemOf(name));
}

/** A codex redundancy file of the project: `c_<id>.md`, whose stem is a codex id (codex.md §3). */
export function isCodexFileName(name: string): boolean {
  return name.endsWith('.md') && isIdWithPrefix('c', name.slice(0, -3));
}

/** The ids of the tree's nodes that hold a body file: a document or a dialogue container (project-format §3). */
export function bodyNodeIdsOf(state: ProjectState): string[] {
  return state.manifest.tree.filter((node) => isBodyType(node.type)).map((node) => node.id);
}

/**
 * The digest of one file, or `undefined` when it is gone. The store's digest read retries a transient sharing error (another program's
 * brief hold on a file), so the hold is not read as a change. A hold that outlasts the retries is read as a file the folder does not
 * hold, which the drift check names as a change, so the write is refused and nothing is written over it.
 */
export async function digestAt(fs: NodeArtifactFs, path: string): Promise<string | undefined> {
  try {
    return await digestOfFile(fs, path);
  } catch (error) {
    if (isTransientFileError(error)) return undefined;
    throw error;
  }
}

/** The digest of every document and codex file the folder holds, by path: the files the writer may write or remove. */
export async function folderDigests(fs: NodeArtifactFs): Promise<Map<string, string>> {
  return projectFileDigests(fs, (path) => digestAt(fs, path));
}

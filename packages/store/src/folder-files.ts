/**
 * What the folder writers share — [project-format.md §4](docs/architecture/project-format.md): write.ts and the writers of `.agents/skills/`, `.agents/extensions/` and the agent files.
 * Each writes only what the folder does not already hold, removes only what the writer removed, and checks each file
 * against the caller's digest before it touches it (write.ts `guard`).
 */

import { ArtifactNotFoundError, joinPath, type ArtifactFs } from './artifact-fs.js';

/** Where a writer records what it did, and the drift check it runs before it writes or removes a file. */
export interface FolderWrite {
  readonly guard: (path: string) => Promise<void>;
  readonly written: string[];
  readonly pruned: string[];
}

/** Whether `path` already holds exactly `text`. A file that cannot be read is not held, so the writer writes it. */
export async function holdsText(fs: ArtifactFs, path: string, text: string): Promise<boolean> {
  try {
    return (await fs.read(path)) === text;
  } catch {
    return false;
  }
}

/** Whether `path` already holds exactly `bytes`. A file that cannot be read is not held, so the writer writes it. */
async function holdsBytes(fs: ArtifactFs, path: string, bytes: Uint8Array): Promise<boolean> {
  let held: Uint8Array;
  try {
    held = await fs.readBytes(path);
  } catch {
    return false;
  }
  return held.length === bytes.length && held.every((byte, index) => byte === bytes[index]);
}

/**
 * Writes each folder's files that the target does not already hold byte for byte, at `pathOf(folder, file.path)`. A file
 * `textOf` decodes is written as text, so any file system keeps it so; the rest go in as bytes.
 */
export async function writeFolderFiles(
  fs: ArtifactFs,
  folders: ReadonlyMap<string, readonly { readonly path: string; readonly bytes: Uint8Array }[]>,
  pathOf: (folder: string, path: string) => string,
  out: FolderWrite,
  textOf: (bytes: Uint8Array) => string | undefined = () => undefined,
): Promise<void> {
  for (const [folder, files] of folders) {
    for (const file of files) {
      const path = pathOf(folder, file.path);
      if (await holdsBytes(fs, path, file.bytes)) continue;
      await out.guard(path);
      await fs.ensureDir(path.slice(0, path.lastIndexOf('/')));
      const text = textOf(file.bytes);
      if (text === undefined) await fs.writeBytesAtomic(path, file.bytes);
      else await fs.writeAtomic(path, text);
      out.written.push(path);
    }
  }
}

interface TreeListing {
  /** Every file under the base, relative to it: each folder's files sorted, then its sub-folders in order. */
  readonly paths: string[];
  /** False when the listing stopped past its file limit. */
  readonly complete: boolean;
}

/** Lists the files under `base`, at most `maxDepth` folders down, stopping past `limit` files and skipping what `skip` names. */
export async function listTree(
  fs: ArtifactFs,
  base: string,
  options: { readonly limit: number; readonly maxDepth: number; readonly skip?: (name: string) => boolean },
): Promise<TreeListing> {
  const paths: string[] = [];
  const walk = async (dir: string, depth: number): Promise<boolean> => {
    const here = dir === '' ? base : joinPath(base, dir);
    for (const name of (await fs.listFiles(here)).sort()) {
      if (options.skip?.(name)) continue;
      paths.push(dir === '' ? name : `${dir}/${name}`);
      if (paths.length > options.limit) return false;
    }
    if (depth >= options.maxDepth) return true;
    for (const name of (await fs.listDirs(here)).sort()) {
      if (!(await walk(dir === '' ? name : `${dir}/${name}`, depth + 1))) return false;
    }
    return true;
  };
  const complete = await walk('', 0);
  return { paths, complete };
}

/**
 * Removes each path the writer removed that `removable` still allows, then empties the set of it, so the next save does
 * not look at it again. A file another program already removed is not an error.
 */
export async function removeFiles(
  fs: ArtifactFs,
  removed: Set<string>,
  removable: (path: string) => Promise<boolean>,
  out: FolderWrite,
): Promise<void> {
  for (const path of [...removed].sort()) {
    if (await removable(path)) {
      await out.guard(path);
      try {
        await fs.remove(path);
        out.pruned.push(path);
      } catch (cause) {
        if (!(cause instanceof ArtifactNotFoundError)) throw cause;
      }
    }
    removed.delete(path);
  }
}

/** A load notice about one folder: its project path, the log line, and the sentence the writer reads. */
export interface FolderNotice {
  readonly path: string;
  readonly message: string;
  readonly say: string;
}

/** The load's notice for a folder it did not take. */
export function notTakenNotice(path: string, problem: string): FolderNotice {
  return {
    path,
    message: `${problem} It was not taken and is left as it is`,
    say: `${problem.charAt(0).toUpperCase()}${problem.slice(1)} It was not opened, and its files are left as they are.`,
  };
}

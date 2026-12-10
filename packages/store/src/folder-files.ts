/**
 * What the folder writers share: write.ts and the writers of `.agents/skills/`, `.agents/extensions/` and the agent files.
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
export async function holdsBytes(fs: ArtifactFs, path: string, bytes: Uint8Array): Promise<boolean> {
  let held: Uint8Array;
  try {
    held = await fs.readBytes(path);
  } catch {
    return false;
  }
  return held.length === bytes.length && held.every((byte, index) => byte === bytes[index]);
}

export interface TreeListing {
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

/** The load's notice for a folder it did not take: the log line, and the sentence the writer reads. */
export function notTakenNotice(path: string, problem: string): { path: string; message: string; say: string } {
  return {
    path,
    message: `${problem} It was not taken and is left as it is`,
    say: `${problem.charAt(0).toUpperCase()}${problem.slice(1)} It was not opened, and its files are left as they are.`,
  };
}

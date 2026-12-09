/**
 * A project's carried extensions on disk — [extensions.md §7](docs/architecture/extensions.md), [project-format.md §1](docs/architecture/project-format.md).
 *
 * `.agents/extensions/<name>/` holds one extension bundle as a folder. The load reads every file as bytes and keeps them in
 * `ProjectState.carriedExtensions`; it does not parse them — what is not a valid bundle is the banner's business to ignore, not
 * the load's — so a carried folder round-trips byte-for-byte however it reads. A save writes only the files whose bytes the
 * folder does not already hold and removes only the files the writer removed, exactly like a skill's: the app never writes into
 * the folder itself, and nothing in it is project data the app writes. The caps are the bundle's own (extensions.md §3.2): a
 * folder over them could never install, so it is not taken, is named in a notice, and is left on disk as it is.
 */

import { BUNDLE_BYTES_MAX, NAME_PATTERN } from '@caotang/extensions';

import { ArtifactNotFoundError, joinPath, type ArtifactFs } from './artifact-fs.js';
import { EXTENSIONS_DIR, extensionFilePath } from './paths.js';

/** How deep a carried folder is read. Bundles are two levels (`skills/<name>/SKILL.md`); more is not a bundle. */
const MAX_DEPTH = 8;

/** A sanity stop on the listing itself: within the byte cap no real bundle comes near it. */
const MAX_FILES = 1_000;

export interface CarriedFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}

export interface CarriedNotice {
  /** The carried folder's project path. */
  readonly path: string;
  readonly message: string;
  readonly say: string;
}

export interface ReadCarried {
  readonly extensions: Map<string, CarriedFile[]>;
  readonly notices: CarriedNotice[];
}

/** Every file under `dir`, as paths relative to `base`. Stops past {@link MAX_FILES} files. */
async function listTree(fs: ArtifactFs, base: string, dir: string, depth: number, out: string[]): Promise<boolean> {
  const here = dir === '' ? base : joinPath(base, dir);
  for (const name of (await fs.listFiles(here)).sort()) {
    out.push(dir === '' ? name : `${dir}/${name}`);
    if (out.length > MAX_FILES) return false;
  }
  if (depth >= MAX_DEPTH) return true;
  for (const name of (await fs.listDirs(here)).sort()) {
    const next = dir === '' ? name : `${dir}/${name}`;
    if (!(await listTree(fs, base, next, depth + 1, out))) return false;
  }
  return true;
}

/** Whether `path` is a file of a carried extension: `.agents/extensions/<name>/<file>` with a valid extension name. */
export function isCarriedFilePath(path: string): boolean {
  const prefix = `${EXTENSIONS_DIR}/`;
  if (!path.startsWith(prefix)) return false;
  const rest = path.slice(prefix.length);
  const slash = rest.indexOf('/');
  if (slash <= 0) return false;
  return NAME_PATTERN.test(rest.slice(0, slash)) && rest.slice(slash + 1) !== '';
}

/**
 * The project paths of every carried file the folder holds, whether or not the load took its folder: the files a save must not
 * overwrite unseen, so the folder-save check counts them (folder-digests.ts).
 */
export async function listCarriedFilePaths(fs: ArtifactFs): Promise<string[]> {
  if (!(await fs.exists(EXTENSIONS_DIR))) return [];
  const out: string[] = [];
  for (const name of await fs.listDirs(EXTENSIONS_DIR)) {
    if (!NAME_PATTERN.test(name)) continue;
    const paths: string[] = [];
    await listTree(fs, `${EXTENSIONS_DIR}/${name}`, '', 0, paths);
    for (const path of paths) out.push(extensionFilePath(name, path));
  }
  return out;
}

/** Reads one carried folder's files, or says why it is not taken. */
async function readFolder(fs: ArtifactFs, name: string): Promise<{ files: CarriedFile[] } | { problem: string }> {
  const base = `${EXTENSIONS_DIR}/${name}`;
  const paths: string[] = [];
  const complete = await listTree(fs, base, '', 0, paths);
  if (!complete) return { problem: `the extension “${name}” the project carries has more than ${MAX_FILES} files, and a bundle never holds near that many.` };
  const files: CarriedFile[] = [];
  let total = 0;
  for (const path of paths.sort()) {
    const bytes = await fs.readBytes(extensionFilePath(name, path));
    total += bytes.length;
    files.push({ path, bytes });
    if (total > BUNDLE_BYTES_MAX) return { problem: `the extension “${name}” the project carries is over the ${Math.floor(BUNDLE_BYTES_MAX / (1024 * 1024))} MB a bundle may hold.` };
  }
  return { files };
}

/**
 * Reads the project's carried extensions. A project with no `.agents/extensions/` has none. A folder whose name is not a valid
 * extension name is left alone, as loaders always have; a folder over the caps is not taken, is named in a notice and is left
 * on disk as it is.
 */
export async function readCarried(fs: ArtifactFs): Promise<ReadCarried> {
  const extensions = new Map<string, CarriedFile[]>();
  const notices: CarriedNotice[] = [];
  if (!(await fs.exists(EXTENSIONS_DIR))) return { extensions, notices };
  for (const name of (await fs.listDirs(EXTENSIONS_DIR)).sort()) {
    if (!NAME_PATTERN.test(name)) continue;
    const read = await readFolder(fs, name);
    if ('problem' in read) {
      notices.push({
        path: `${EXTENSIONS_DIR}/${name}`,
        message: `${read.problem} It was not taken and is left as it is`,
        say: `${read.problem.charAt(0).toUpperCase()}${read.problem.slice(1)} It was not opened, and its files are left as they are.`,
      });
      continue;
    }
    extensions.set(name, read.files);
  }
  return { extensions, notices };
}

const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((byte, index) => byte === b[index]);

/** Whether `path` already holds exactly `bytes`. A file that cannot be read is not held, so the writer writes it. */
async function holdsBytes(fs: ArtifactFs, path: string, bytes: Uint8Array): Promise<boolean> {
  try {
    return same(await fs.readBytes(path), bytes);
  } catch {
    return false;
  }
}

export interface CarriedWrite {
  readonly guard: (path: string) => Promise<void>;
  readonly written: string[];
  readonly pruned: string[];
}

/**
 * Writes the carried files whose bytes the folder does not already hold — the round-trip of an import or a copy, never a change:
 * the app holds no command that alters a carried byte, so a save of an unchanged project writes nothing here.
 */
export async function writeCarriedFiles(fs: ArtifactFs, extensions: ReadonlyMap<string, readonly CarriedFile[]>, out: CarriedWrite): Promise<void> {
  for (const [name, files] of extensions) {
    for (const file of files) {
      const path = extensionFilePath(name, file.path);
      if (await holdsBytes(fs, path, file.bytes)) continue;
      await out.guard(path);
      const slash = path.lastIndexOf('/');
      await fs.ensureDir(path.slice(0, slash));
      await fs.writeBytesAtomic(path, file.bytes);
      out.written.push(path);
    }
  }
}

/**
 * Removes the carried files the writer removed. A path a carried folder holds again is not removed. The set is emptied of each
 * path handled, so the next save does not look at it again.
 */
export async function removeCarriedFiles(
  fs: ArtifactFs,
  extensions: ReadonlyMap<string, readonly CarriedFile[]>,
  removed: Set<string>,
  out: CarriedWrite,
): Promise<void> {
  const held = new Set<string>();
  for (const [name, files] of extensions) for (const file of files) held.add(extensionFilePath(name, file.path));
  for (const path of [...removed].sort()) {
    if (!held.has(path) && (await fs.exists(path))) {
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

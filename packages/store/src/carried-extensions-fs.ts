/**
 * A project's carried extensions on disk — [extensions.md §7](docs/architecture/extensions.md), [project-format.md §1](docs/architecture/project-format.md).
 *
 * `.agents/extensions/<name>/` holds one extension bundle as a folder. The load reads every file as bytes and keeps them in
 * `ProjectState.carriedExtensions`; it does not parse them — what is not a valid bundle is the banner's business to ignore, not
 * the load's — so a carried folder round-trips byte-for-byte however it reads. A save writes only the files whose bytes the
 * folder does not already hold, and never removes one: no command alters a carried byte. The caps are the bundle's own
 * (extensions.md §3.2): a folder over them could never install, so it is not taken, is named in a notice, and is left on disk.
 */

import { BUNDLE_BYTES_MAX, NAME_PATTERN } from '@caotang/extensions';

import type { ArtifactFs } from './artifact-fs.js';
import { holdsBytes, listTree, notTakenNotice, type FolderWrite } from './folder-files.js';
import { EXTENSIONS_DIR, extensionFilePath } from './paths.js';

/** How deep a carried folder is read. Bundles are two levels (`skills/<name>/SKILL.md`); more is not a bundle. */
const MAX_DEPTH = 8;

/** A sanity stop on the listing itself: within the byte cap no real bundle comes near it. */
const MAX_FILES = 1_000;

interface CarriedFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}

interface CarriedNotice {
  /** The carried folder's project path. */
  readonly path: string;
  readonly message: string;
  readonly say: string;
}

function listCarried(fs: ArtifactFs, name: string) {
  return listTree(fs, `${EXTENSIONS_DIR}/${name}`, { limit: MAX_FILES, maxDepth: MAX_DEPTH });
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
    const { paths } = await listCarried(fs, name);
    for (const path of paths) out.push(extensionFilePath(name, path));
  }
  return out;
}

/** Reads one carried folder's files, or says why it is not taken. */
async function readFolder(fs: ArtifactFs, name: string): Promise<{ files: CarriedFile[] } | { problem: string }> {
  const { paths, complete } = await listCarried(fs, name);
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
export async function readCarried(fs: ArtifactFs): Promise<{ readonly extensions: Map<string, CarriedFile[]>; readonly notices: CarriedNotice[] }> {
  const extensions = new Map<string, CarriedFile[]>();
  const notices: CarriedNotice[] = [];
  if (!(await fs.exists(EXTENSIONS_DIR))) return { extensions, notices };
  for (const name of (await fs.listDirs(EXTENSIONS_DIR)).sort()) {
    if (!NAME_PATTERN.test(name)) continue;
    const read = await readFolder(fs, name);
    if ('problem' in read) notices.push(notTakenNotice(`${EXTENSIONS_DIR}/${name}`, read.problem));
    else extensions.set(name, read.files);
  }
  return { extensions, notices };
}

/** Writes the carried files whose bytes the folder does not already hold: the round-trip of an import or a copy, never a change. */
export async function writeCarriedFiles(fs: ArtifactFs, extensions: ReadonlyMap<string, readonly CarriedFile[]>, out: FolderWrite): Promise<void> {
  for (const [name, files] of extensions) {
    for (const file of files) {
      const path = extensionFilePath(name, file.path);
      if (await holdsBytes(fs, path, file.bytes)) continue;
      await out.guard(path);
      await fs.ensureDir(path.slice(0, path.lastIndexOf('/')));
      await fs.writeBytesAtomic(path, file.bytes);
      out.written.push(path);
    }
  }
}

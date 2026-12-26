/** Source shelf helpers loaded when a project is opened, adopted or exported, rather than with the shell. */

import {
  SOURCES_FILE_NAME,
  deleteSourceFile,
  digestOfBytes,
  digestOfFile,
  isSourceArtifactPath,
  listSourceFilePaths,
  readSourceFile,
  readSourceFiles,
  writeSourceFile,
  writeSourceFiles,
  type ArtifactFs,
  type RuntimeStore,
} from '@caotang/store';

/** The live source shelf and the artifact files under `sources/`, as exact bytes split between the shelf and artifact inputs. Recovery generations stay in the runtime set only. */
function sourceBundleParts(files: Readonly<Record<string, Uint8Array>>): { readonly sourcesBytes?: Uint8Array; readonly sourceFiles: Record<string, Uint8Array> } {
  const sourceFiles = Object.fromEntries(Object.entries(files).filter(([path]) => isSourceArtifactPath(path)));
  const shelf = files[SOURCES_FILE_NAME];
  return {
    ...(shelf === undefined ? {} : { sourcesBytes: shelf }),
    sourceFiles,
  };
}

/** The runtime artifact set for a bundle's exact shelf bytes and artifact bytes. */
function sourceArtifactSet(
  sourcesBytes: Uint8Array | undefined,
  sourceFiles: Readonly<Record<string, Uint8Array>>,
): Record<string, Uint8Array> {
  return {
    ...(sourcesBytes === undefined ? {} : { [SOURCES_FILE_NAME]: new Uint8Array(sourcesBytes) }),
    ...sourceFiles,
  };
}

/** The source shelf and artifact bytes an adopt carries into the runtime store. */
export interface AdoptedSourceArtifacts {
  readonly sourcesBytes?: Uint8Array | undefined;
  readonly sourceFiles?: Readonly<Record<string, Uint8Array>>;
  /** Copies the source set one file at a time, for a folder being adopted without holding its PDFs together. */
  readonly copy?: (store: RuntimeStore, projectId: string) => Promise<void>;
}

/** The stored shelf split for a bundle export. */
export async function readSourceBundleParts(store: RuntimeStore, projectId: string): Promise<{ readonly sourcesBytes?: Uint8Array; readonly sourceFiles: Record<string, Uint8Array> }> {
  return sourceBundleParts(await readSourceFiles(store, projectId));
}

/** Write the source set an adopt carries, whole files only and recovery generations included. */
export async function writeAdoptedSourceArtifacts(store: RuntimeStore, projectId: string, sourceArtifacts: AdoptedSourceArtifacts): Promise<void> {
  const sourceSet = sourceArtifactSet(sourceArtifacts.sourcesBytes, sourceArtifacts.sourceFiles ?? {});
  if (Object.keys(sourceSet).length > 0) await writeSourceFiles(store, projectId, sourceSet);
  await sourceArtifacts.copy?.(store, projectId);
}

/** A root shelf recovery file: one numbered rotation or one damaged copy. */
function isSourceRecoveryFile(path: string): boolean {
  return /^sources\.json(?:\.bak\.[1-9]\d*|\.corrupt-.+)$/.test(path);
}

/** The source shelf paths a project folder holds: the live shelf, its local recovery copies and the valid flat artifacts under `sources/`. */
async function folderSourcePaths(fs: ArtifactFs): Promise<string[]> {
  const paths: string[] = [];
  for (const name of await fs.listFiles('')) {
    if (name === SOURCES_FILE_NAME || isSourceRecoveryFile(name)) paths.push(name);
  }
  if (await fs.exists('sources')) {
    for (const name of await fs.listFiles('sources')) {
      const path = `sources/${name}`;
      if (isSourceArtifactPath(path)) paths.push(path);
    }
  }
  return paths.sort();
}

/** Replace the stored set with the folder's source shelf files one at a time, so opening a shelf does not hold every PDF in memory at once. */
export async function copyFolderSourceFiles(store: RuntimeStore, projectId: string, fs: ArtifactFs): Promise<void> {
  const paths = await folderSourcePaths(fs);
  const wanted = new Set(paths);
  for (const storedPath of await listSourceFilePaths(store, projectId)) {
    if (!wanted.has(storedPath)) await deleteSourceFile(store, projectId, storedPath);
  }
  for (const path of paths) {
    const bytes = await fs.readBytes(path);
    const stored = await readSourceFile(store, projectId, path);
    if (stored !== undefined && sameBytes(stored, bytes)) continue;
    await writeSourceFile(store, projectId, path, bytes);
  }
}

/** What a stored-source preflight found: the artifacts to copy, and the checked digests of those the folder already matches. */
export interface StoredSourcePreflight {
  /** The stored artifacts the folder does not hold yet, to copy after the preflight succeeds. */
  readonly missing: readonly string[];
  /** The SHA-256 digest each matching artifact held at preflight, to recheck before the shelf metadata and manifest are written. */
  readonly matched: ReadonlyMap<string, string>;
}

/**
 * The stored source artifacts a folder save must copy, as a read-only preflight before any other folder write: the paths the
 * folder does not hold yet, one file at a time, and the checked digests of the paths it already holds. The shelf itself is not
 * copied here: `writeProject` writes its current metadata through the shelf writer, while these files are the byte-exact
 * originals and projections that metadata names. A path the folder already holds must hold the same bytes; anything else is a
 * collision and nothing is written.
 */
export async function preflightStoredSourceFiles(store: RuntimeStore, projectId: string, fs: ArtifactFs): Promise<StoredSourcePreflight> {
  const paths = (await listSourceFilePaths(store, projectId)).filter(isSourceArtifactPath);
  const missing: string[] = [];
  const matched = new Map<string, string>();
  for (const path of paths) {
    if (!(await fs.exists(path))) {
      missing.push(path);
      continue;
    }
    const stored = await readSourceFile(store, projectId, path);
    if (stored === undefined) continue;
    const held = await fs.readBytes(path);
    if (!sameBytes(held, stored)) throw new Error(`${path} is already in the folder with other contents, so nothing was written to the folder and nothing was overwritten. Move or rename that file, then try again.`);
    matched.set(path, await digestOfBytes(held));
  }
  return { missing, matched };
}

/**
 * Copies the immutable source artifacts a preflight found missing into a folder save, one file at a time. Only the paths the
 * preflight returned are written: a path the folder already held byte-exact is left alone.
 */
export async function copyStoredSourceFiles(store: RuntimeStore, projectId: string, fs: ArtifactFs, paths: readonly string[]): Promise<void> {
  if (paths.length === 0) return;
  await fs.ensureDir('sources');
  for (const path of paths) {
    const stored = await readSourceFile(store, projectId, path);
    if (stored !== undefined) await fs.writeBytesAtomic(path, stored);
  }
}

/**
 * The matching source artifacts whose bytes are no longer the bytes the preflight checked, after the picture copy and before the
 * shelf metadata and manifest are written. A file removed or unreadable since the preflight is one that changed: it cannot be
 * confirmed as the bytes the metadata names, so the save stops before writing that metadata.
 */
export async function recheckStoredSourceFiles(fs: ArtifactFs, matched: ReadonlyMap<string, string>): Promise<string[]> {
  const mismatched: string[] = [];
  for (const [path, digest] of matched) {
    let current: string | undefined;
    try {
      current = await digestOfFile(fs, path);
    } catch {
      current = undefined;
    }
    if (current !== digest) mismatched.push(path);
  }
  return mismatched.sort();
}

/** What a save must still copy among the source artifacts its preflight found missing, and what now interrupts it. */
export interface StoredSourceCopyPlan {
  /** The paths the folder still lacks, to copy as the preflight planned. */
  readonly copy: readonly string[];
  /** A path that appeared with other bytes than the stored artifact, or cannot be read, so the save stops before metadata. */
  readonly differing: readonly string[];
  /** A path that appeared holding the stored bytes, whose digest joins the save's baseline without a write. */
  readonly identical: readonly { readonly path: string; readonly digest: string }[];
}

/**
 * Rechecks paths a preflight found missing before copying them: one the folder still lacks is copied; one that appeared
 * since holding the stored bytes is left as it is; one that appeared with other bytes, or cannot be read, is reported as
 * differing so the save can stop before the shelf metadata and manifest.
 */
export async function presentStoredSourceFiles(store: RuntimeStore, projectId: string, fs: ArtifactFs, paths: readonly string[]): Promise<StoredSourceCopyPlan> {
  const copy: string[] = [];
  const differing: string[] = [];
  const identical: { readonly path: string; readonly digest: string }[] = [];
  for (const path of paths) {
    let present: boolean;
    try {
      present = await fs.exists(path);
    } catch {
      differing.push(path);
      continue;
    }
    if (!present) {
      copy.push(path);
      continue;
    }
    const stored = await readSourceFile(store, projectId, path);
    if (stored === undefined) continue;
    let held: Uint8Array | undefined;
    try {
      held = await fs.readBytes(path);
    } catch {
      held = undefined;
    }
    if (held !== undefined && sameBytes(held, stored)) identical.push({ path, digest: await digestOfBytes(held) });
    else differing.push(path);
  }
  return { copy, differing, identical };
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1) if (left[index] !== right[index]) return false;
  return true;
}

/** Whether the stored source artifact set and the folder's are the same, comparing one file pair at a time. */
export async function sameStoredSourceFiles(store: RuntimeStore, projectId: string, fs: ArtifactFs): Promise<boolean> {
  const folderPaths = await folderSourcePaths(fs);
  const storedPaths = await listSourceFilePaths(store, projectId);
  if (folderPaths.length !== storedPaths.length) return false;
  const storedSet = new Set(storedPaths);
  if (folderPaths.some((path) => !storedSet.has(path))) return false;
  for (const path of folderPaths) {
    const stored = await readSourceFile(store, projectId, path);
    if (stored === undefined || !sameBytes(stored, await fs.readBytes(path))) return false;
  }
  return true;
}

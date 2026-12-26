/** Source shelf helpers loaded when a project is opened, adopted or exported, rather than with the shell. */

import { parseSourcesFile } from '@caotang/sources';
import {
  RESEARCH_FILE_NAME,
  SOURCES_FILE_NAME,
  deleteSourceFile,
  digestOfBytes,
  digestOfFile,
  dropUnreachableSourceProjections,
  isSourceArtifactPath,
  isSourceRetextProjectionPath,
  listSourceFilePaths,
  readSourceFile,
  readSourceFiles,
  runtimeSourceArtifactFs,
  shelfProjectionReferences,
  unreachableSourceProjectionPaths,
  writeSourceFile,
  writeSourceFiles,
  type ArtifactFs,
  type RuntimeStore,
  type ShelfProjectionReferences,
  type SourceProjectionReach,
  type SourceProjectionReachReader,
} from '@caotang/store';

const shelfDecoder = new TextDecoder('utf-8', { fatal: true });

/**
 * The re-extraction projections a raw `sources.json` names: its readable records and the preserved unreadable ones whose
 * shape is understood. `complete` is false when the file is not a readable version-1 shelf or an unreadable record's
 * references cannot be established, in which case a sweep or bundle filter keeps every projection (§5.4).
 */
function shelfSnapshotReferences(bytes: Uint8Array | undefined): ShelfProjectionReferences {
  if (bytes === undefined) return { complete: true, paths: [] };
  let text: string;
  try {
    text = shelfDecoder.decode(bytes);
  } catch {
    return { complete: false, paths: [] };
  }
  const parsed = parseSourcesFile(text);
  if (!parsed.ok) return { complete: false, paths: [] };
  return shelfProjectionReferences(parsed);
}

const SHELF_RECOVERY_NAMES = ['sources.json.bak.1', 'sources.json.bak.2', 'sources.json.bak.3'] as const;

async function readShelfBytes(fs: ArtifactFs): Promise<Uint8Array | undefined> {
  return (await fs.exists(SOURCES_FILE_NAME)) ? fs.readBytes(SOURCES_FILE_NAME) : undefined;
}

/**
 * The projections the live shelf and its retained recovery generations name. `sources.json.bak.N` are the local copies
 * `loadSources` restores from when the live file is damaged, so a sweep keeps what they name until they rotate out
 * (§5.4); a generation that exists but cannot be read completely makes the sweep keep every projection.
 */
export async function sweepShelfReferences(fs: ArtifactFs): Promise<ShelfProjectionReferences> {
  const live = shelfSnapshotReferences(await readShelfBytes(fs));
  if (!live.complete) return live;
  const paths = new Set(live.paths);
  for (const name of SHELF_RECOVERY_NAMES) {
    if (!(await fs.exists(name))) continue;
    const generation = shelfSnapshotReferences(await fs.readBytes(name));
    if (!generation.complete) return { complete: false, paths: [] };
    for (const path of generation.paths) paths.add(path);
  }
  return { complete: true, paths: [...paths].sort() };
}

/** Adds the shelf file's and its recovery generations' named projections to a sweep's reach; an incomplete shelf file makes the sweep keep every projection. */
async function withShelfSnapshot(base: SourceProjectionReach, fs: ArtifactFs): Promise<SourceProjectionReach> {
  if (!base.complete) return base;
  const snapshot = await sweepShelfReferences(fs);
  if (!snapshot.complete) return { ...base, complete: false };
  const preserved = new Set([...base.preserved, ...snapshot.paths]);
  return { ...base, preserved: [...preserved].sort(), complete: true };
}

/** The live source shelf and the artifact files under `sources/`, as exact bytes split between the shelf and artifact inputs. Recovery generations stay in the runtime set only; a bundle carries only the re-extraction projections `reachable` and the bundled shelf snapshot name. */
function sourceBundleParts(files: Readonly<Record<string, Uint8Array>>, reachable?: ReadonlySet<string>): { readonly sourcesBytes?: Uint8Array; readonly researchBytes?: Uint8Array; readonly sourceFiles: Record<string, Uint8Array> } {
  const sourceFiles = Object.fromEntries(Object.entries(files).filter(([path]) => isSourceArtifactPath(path)));
  if (reachable !== undefined) {
    // The bundled shelf snapshot is the exact shelf the backup carries, so the projections it names survive even if live reachability moved on (an undo while the read was pending).
    const snapshot = shelfSnapshotReferences(files[SOURCES_FILE_NAME]);
    if (snapshot.complete) {
      const keep = new Set<string>([...reachable, ...snapshot.paths]);
      for (const path of unreachableSourceProjectionPaths(Object.keys(sourceFiles), keep)) delete sourceFiles[path];
    }
    // An incomplete snapshot keeps every projection: the bundled shelf may name any of them.
  }
  const shelf = files[SOURCES_FILE_NAME];
  const researchBytes = files[RESEARCH_FILE_NAME];
  return {
    ...(shelf === undefined ? {} : { sourcesBytes: shelf }),
    ...(researchBytes === undefined ? {} : { researchBytes }),
    sourceFiles,
  };
}

/** Drops every unreachable re-extraction projection from the runtime store's source artifact set; a sweep that finds none writes nothing. */
export async function sweepStoredSourceProjections(store: RuntimeStore, projectId: string, read: SourceProjectionReachReader): Promise<string[]> {
  const fs = runtimeSourceArtifactFs(store, projectId);
  return dropUnreachableSourceProjections(fs, async () => {
    const base = await read();
    if (!base.complete) return base;
    try {
      return await withShelfSnapshot(base, fs);
    } catch {
      return { ...base, complete: false };
    }
  }, projectId);
}

/** Drops every unreachable re-extraction projection the folder holds; the `fs` passed decides how a removal is guarded. */
export async function sweepFolderSourceProjections(fs: ArtifactFs, read: SourceProjectionReachReader, projectId = ''): Promise<string[]> {
  return dropUnreachableSourceProjections(fs, async () => {
    const base = await read();
    if (!base.complete) return base;
    try {
      return await withShelfSnapshot(base, fs);
    } catch {
      return { ...base, complete: false };
    }
  }, projectId);
}

/**
 * A sweep reader that also protects the destination folder's own shelf and retained recovery generations (§5.4). A
 * folder save sweeps runtime storage before repairing missing destination files, and these are the references the
 * folder keeps; if the destination shelf or a retained generation cannot be read completely, the sweep keeps every
 * projection.
 */
export function destinationSweepReader(fs: ArtifactFs, read: SourceProjectionReachReader): SourceProjectionReachReader {
  return async () => {
    const base = await read();
    if (!base.complete) return base;
    try {
      const destination = await sweepShelfReferences(fs);
      if (!destination.complete) return { ...base, complete: false };
      const preserved = new Set([...base.preserved, ...destination.paths]);
      return { ...base, preserved: [...preserved].sort(), complete: true };
    } catch {
      return { ...base, complete: false };
    }
  };
}

/**
 * The missing source artifacts a folder save copies: every original and canonical projection, and a re-extraction
 * projection only when `required` (the session's live shelf and undo reach) or the destination folder's own shelf and
 * recovery generations name it. A projection retained only by the runtime's backups is therefore not copied and pruned
 * again on every unchanged save. An incomplete destination reference list copies every missing artifact.
 */
export async function missedSourceArtifactsForFolder(
  fs: ArtifactFs,
  missing: readonly string[],
  required: ReadonlySet<string>,
): Promise<string[]> {
  if (!missing.some(isSourceRetextProjectionPath)) return [...missing];
  let destination: ShelfProjectionReferences;
  try {
    destination = await sweepShelfReferences(fs);
  } catch {
    return [...missing];
  }
  if (!destination.complete) return [...missing];
  const keep = new Set<string>([...required, ...destination.paths]);
  return missing.filter((path) => !isSourceRetextProjectionPath(path) || keep.has(path));
}

/** The runtime artifact set for a bundle's exact shelf bytes and artifact bytes. */
function sourceArtifactSet(
  sourcesBytes: Uint8Array | undefined,
  researchBytes: Uint8Array | undefined,
  sourceFiles: Readonly<Record<string, Uint8Array>>,
): Record<string, Uint8Array> {
  return {
    ...(sourcesBytes === undefined ? {} : { [SOURCES_FILE_NAME]: new Uint8Array(sourcesBytes) }),
    ...(researchBytes === undefined ? {} : { [RESEARCH_FILE_NAME]: new Uint8Array(researchBytes) }),
    ...sourceFiles,
  };
}

/** The source shelf and artifact bytes an adopt carries into the runtime store. */
export interface AdoptedSourceArtifacts {
  readonly sourcesBytes?: Uint8Array | undefined;
  readonly researchBytes?: Uint8Array | undefined;
  readonly sourceFiles?: Readonly<Record<string, Uint8Array>>;
  /** Copies the source set one file at a time, for a folder being adopted without holding its PDFs together. */
  readonly copy?: (store: RuntimeStore, projectId: string) => Promise<void>;
}

/** The stored shelf split for a bundle export: `reachable` names the re-extraction projections the bundle carries, read after the files so one a command wrote meanwhile is carried. */
export async function readSourceBundleParts(store: RuntimeStore, projectId: string, reachable?: () => ReadonlySet<string> | Promise<ReadonlySet<string>>): Promise<{ readonly sourcesBytes?: Uint8Array; readonly researchBytes?: Uint8Array; readonly sourceFiles: Record<string, Uint8Array> }> {
  const files = await readSourceFiles(store, projectId);
  return sourceBundleParts(files, reachable === undefined ? undefined : await reachable());
}

/** Write the source set an adopt carries, whole files only and recovery generations included. */
export async function writeAdoptedSourceArtifacts(store: RuntimeStore, projectId: string, sourceArtifacts: AdoptedSourceArtifacts): Promise<void> {
  const sourceSet = sourceArtifactSet(sourceArtifacts.sourcesBytes, sourceArtifacts.researchBytes, sourceArtifacts.sourceFiles ?? {});
  if (Object.keys(sourceSet).length > 0) await writeSourceFiles(store, projectId, sourceSet);
  await sourceArtifacts.copy?.(store, projectId);
}

/** A root shelf recovery file: one numbered rotation or one damaged copy. */
function isSourceRecoveryFile(path: string): boolean {
  return /^(?:sources|research)\.json(?:\.bak\.[1-9]\d*|\.corrupt-.+)$/.test(path);
}

/** The source shelf paths a project folder holds: the live shelf, its local recovery copies and the valid flat artifacts under `sources/`. */
async function folderSourcePaths(fs: ArtifactFs): Promise<string[]> {
  const paths: string[] = [];
  for (const name of await fs.listFiles('')) {
    if (name === SOURCES_FILE_NAME || name === RESEARCH_FILE_NAME || isSourceRecoveryFile(name)) paths.push(name);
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

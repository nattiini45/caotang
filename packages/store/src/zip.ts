/**
 * Portable zip bundle — [project-format.md §7](docs/architecture/project-format.md): `<project-name>.caotang`, a zip with
 * `caotang.json` at its root, plus a generated `exports/ToC.md`.
 *
 * The zip is a projection of the ordinary write path, not a second serializer: {@link exportProjectZip} runs
 * {@link writeProject} into a {@link MemoryArtifactFs} and archives what it produced, and {@link importProjectZip}
 * unzips into one and hands it back unread, so a bundle goes through the same `readProject` / `recoverProject` a folder does.
 *
 * `fflate/browser`, not `fflate`: fflate's exports map has no `browser` key, so under vitest's `node` condition the bare
 * specifier resolves to the Node build. The subpath lands every resolver on the browser build the app ships, and
 * `zip.test.ts` checks which module {@link ZIP_ENGINE} actually bound.
 */

// Types only. The functions are loaded on first use (`loadZipEngine`), so this module
// never statically imports `fflate` and the app's main bundle does not carry it.
import type { unzipSync as UnzipSync, zipSync as ZipSync } from 'fflate/browser';
import { skillPathProblem } from '@caotang/skills';
import { MemoryArtifactFs } from './artifact-fs.js';
import { EXPORTS_DIR, MANIFEST_FILE, SESSIONS_FILE, SKILLS_DIR, bodyFile, isBodyType } from './paths.js';
import { isSourceArtifactPath, SOURCES_FILE_NAME } from './source-paths.js';
import { writeProject } from './write.js';
import { parseSessionsLog, writeSessionsFile, type SessionRecord } from './sessions.js';
import { cloneProjectState, type ProjectState } from './state.js';

/** The folder the bundle carries binary files in: the storyboard's image store (storyboard.md §2.2). */
const ASSETS_DIR = 'assets';

const encoder = new TextEncoder();
/** Lenient, for parsing the session log only: its parser skips a damaged line rather than refusing the bundle. */
const decoder = new TextDecoder('utf-8', { fatal: false });

/** An entry that is valid UTF-8 goes in as text, one that is not as its bytes; `ignoreBOM` keeps a leading BOM in the text. */
const strictDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** Text when the bytes are valid UTF-8, `undefined` when they are binary. */
function textOf(contents: Uint8Array): string | undefined {
  try {
    return strictDecoder.decode(contents);
  } catch {
    return undefined;
  }
}

/** The two ZIP functions a bundle needs, as the browser build exports them. */
export interface ZipEngine {
  readonly zipSync: typeof ZipSync;
  readonly unzipSync: typeof UnzipSync;
}

/** Loads the ZIP functions on first use, so fflate sits in its own chunk rather than in the app's main bundle. */
export async function loadZipEngine(): Promise<ZipEngine> {
  const engine = await import('fflate/browser');
  return { zipSync: engine.zipSync, unzipSync: engine.unzipSync };
}

/** The ZIP engine this module loads and its subpath, so `zip.test.ts` can check the resolution hazard above. */
export const ZIP_ENGINE = {
  subpath: 'fflate/browser',
  load: loadZipEngine,
} as const;

/** The bundle's file extension, §7: `<project-name>.caotang` (docs/decisions.md). */
export const BUNDLE_EXTENSION = '.caotang';

/** coherence.md §3's file name, at the bundle root. The coherence module's own constant has the same value (model.ts). */
const COHERENCE_FILE_NAME = 'coherence.json';

/** agent-harness.md §12's file name, at the bundle root. The tasks module's own constant has the same value. */
const TASKS_FILE_NAME = 'tasks.json';

/** §7: "export is lossless both ways" — the round-trip the module exists for. */
export interface ExportZipOptions {
  /** Stamped on `project.modifiedAt` and on every zip entry's mtime. */
  now?: Date;
  /**
   * The session log to carry, in full (`readSessions(store, projectId)`): never a tail, because §4's append-only history
   * must survive a bundle. `writeSessionsFile`'s `SessionsShrinkError` propagates rather than truncate.
   */
  sessions?: readonly SessionRecord[];
  /**
   * The project's coherence file, as text (coherence.md §3): `coherence.json` at the zip root, beside `caotang.json`. It
   * is the live file only; its `.bak.N` generations are recovery copies and stay out of the bundle, as the manifest's do.
   * Absent means the project has no findings file, and the bundle carries none.
   */
  coherence?: string;
  /**
   * The project's recurring tasks, as text (agent-harness.md §12): `tasks.json` at the zip root, beside `caotang.json`. Definitions only,
   * so a bundle carries what to do and when, and never when a task last ran or whether the writer let it start by itself. Its `.bak.N`
   * generations stay out, as the findings file's do. Absent means the project has none.
   */
  tasks?: string;
  /**
   * The project's source shelf, as text (sources-and-evidence.md §2.2): `sources.json` at the zip root. Its `.bak.N`
   * generations and kept corrupt copies are recovery files and stay out of the bundle, as the findings file's do.
   */
  sources?: string;
  /**
   * The source shelf's exact bytes when they are not text this build can decode. Mutually exclusive with `sources`;
   * byte identity matters even for a damaged file, because the shelf recovery path decides what it is after import.
   */
  sourcesBytes?: Uint8Array;
  /**
   * The saved source originals and reading projections, keyed by their project-relative path under `sources/`, carried
   * byte-for-byte. Only the flat opaque-id artifact names of §2.2 are accepted.
   */
  sourceFiles?: Readonly<Record<string, Uint8Array>>;
  /** Override the bundle filename stem. Defaults to `manifest.project.name`. */
  projectName?: string;
  /** Override the snapshot depth (tests). Defaults to {@link SNAPSHOT_COUNT}. */
  snapshotCount?: number;
  /** Line ending for files this writer creates. Bodies are never touched. */
  newline?: '\n' | '\r\n';
  /**
   * The project's image files, keyed by their project-relative path (`assets/a_XXXXXXXXXX.png`), carried into the bundle
   * byte-for-byte. The folder write does not own them: they live beside the document files and the caller holds the bytes.
   * A key outside `assets/` is refused, because an asset is the one binary file the bundle is defined to carry.
   */
  assets?: Readonly<Record<string, Uint8Array>>;
  /** Who this bundle is for, which decides what it does with a body the load declined as not UTF-8: `write.ts` `WriteOptions.copyFor`. */
  copyFor?: 'user' | 'internal';
}

export interface ExportZipResult {
  /** The archive. */
  bytes: Uint8Array;
  /** `<project-name>.caotang`, sanitized. */
  filename: string;
  /** Every path in the archive, sorted — what actually got zipped. */
  entries: string[];
  /** The assembled folder the archive was built from. */
  fs: MemoryArtifactFs;
  /** §4's snapshot rotation, for the caller's report. */
  rotated: string[];
  /** Manifest snapshots deliberately left out of the bundle — see below. */
  excluded: string[];
  /** Declined (not UTF-8) files this bundle leaves out; only an `internal` bundle has any. */
  omitted: string[];
  /** Declined (not UTF-8) files this bundle holds as an empty shell, so it never names a document it does not hold. */
  emptied: string[];
}

/**
 * §7's ToC: `order — title — status — filename`, depth-first, one line per node, indented by depth. A folder's filename
 * is an em-dash. Built from the state, not the filesystem, so it cannot describe a document the manifest does not own.
 */
export function buildToc(state: ProjectState, projectName?: string): string {
  const byParent = new Map<string | null, typeof state.manifest.tree>();
  for (const node of state.manifest.tree) {
    const siblings = byParent.get(node.parentId) ?? [];
    siblings.push(node);
    byParent.set(node.parentId, siblings);
  }
  for (const siblings of byParent.values()) {
    siblings.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  }

  const lines: string[] = [];
  if (projectName) lines.push(`# ${projectName}`, '');

  const walk = (parentId: string | null, depth: number): void => {
    for (const node of byParent.get(parentId) ?? []) {
      const indent = '  '.repeat(depth);
      const status = node.status ?? '—';
      const file = isBodyType(node.type) ? bodyFile(node) : '—';
      lines.push(`${indent}${node.order} — ${node.title} — ${status} — ${file}`);
      walk(node.id, depth + 1);
    }
  };
  walk('root', 0);

  return `${lines.join('\n')}\n`;
}

/**
 * A stem legal as a filename on every platform: `project.name` is free text, and a slash or drive letter would write
 * outside the download directory. A name that reduces to nothing falls back to the project id.
 */
function bundleStem(name: string, projectId: string): string {
  let cleaned = name
    // C0 controls and DEL (DEL is pinned only by zip.test.ts), as escapes so the file stays searchable
    // (test/searchable-sources.test.ts). The lint finding is a true positive (docs/decisions.md).
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  cleaned = trimDotsAndSpace(cleaned).slice(0, 80).trim();
  return cleaned === '' ? projectId : cleaned;
}

/** Strips leading and trailing dots and whitespace with a scan: `/^[.\s]+|[.\s]+$/g` is quadratic on a long run of them. */
function trimDotsAndSpace(text: string): string {
  const isTrim = (ch: string): boolean => ch === '.' || ch.trim() === '';
  let start = 0;
  let end = text.length;
  while (start < end && isTrim(text[start]!)) start++;
  while (end > start && isTrim(text[end - 1]!)) end--;
  return text.slice(start, end);
}

export function bundleFilename(name: string, projectId: string): string {
  return `${bundleStem(name, projectId)}${BUNDLE_EXTENSION}`;
}

/**
 * Is this path one of §5's manifest snapshot generations? A bundle never carries them: they are a local recovery ladder,
 * and a hand-off file would otherwise carry a writer's abandoned drafts. Filtered rather than removed, so the rule holds
 * whatever the write path produces.
 */
export function isRecoverySnapshot(path: string): boolean {
  return /^caotang\.json\.bak\.\d+$/.test(path);
}

/** Export the project as a portable zip: §7's "export is lossless both ways", by composing the ordinary write path. */
export async function exportProjectZip(
  state: ProjectState,
  options: ExportZipOptions = {},
): Promise<ExportZipResult> {
  const now = options.now ?? new Date();
  const fs = new MemoryArtifactFs();
  // The bundle is written from a copy. `writeProject` stamps `project.modifiedAt` on the state it writes from, and the state an export
  // is given is the open project's own: stamping it would make the next save write caotang.json for an edit nobody made.
  const report = await writeProject(fs, cloneProjectState(state), {
    now,
    snapshotCount: options.snapshotCount,
    newline: options.newline,
    copyFor: options.copyFor,
  });

  // The assets go in before the snapshot is taken, so they are archived with the rest of the folder. Only `assets/` is
  // accepted: the bundle carries binary files by this route and no other.
  for (const [path, bytes] of Object.entries(options.assets ?? {})) {
    if (!path.startsWith(`${ASSETS_DIR}/`) || path.split('/').some((segment) => segment === '..')) {
      throw new Error(`a bundle carries only ${ASSETS_DIR}/ files as binary, so "${path}" is not written into it`);
    }
    await fs.writeBytesAtomic(path, bytes);
  }
  for (const [path, bytes] of Object.entries(options.sourceFiles ?? {})) {
    if (!isSourceArtifactPath(path)) {
      throw new Error(
        `a source artifact path must be sources/<source id>.<extension> or sources/<source id>.text.json, so "${path}" is not written into the bundle`,
      );
    }
    await fs.writeBytesAtomic(path, bytes);
  }

  // §7's ToC lives in `exports/`, outside the tree, so it is never a document.
  const projectName = options.projectName ?? state.manifest.project.name;
  await fs.writeAtomic(`${EXPORTS_DIR}/ToC.md`, buildToc(state, projectName));

  if (options.sessions !== undefined) {
    await writeSessionsFile(fs, options.sessions, { newline: options.newline });
  }

  // The root files are written as their modules serialised them, so a bundle round-trips the bytes a save would write.
  if (options.coherence !== undefined) {
    await fs.writeAtomic(COHERENCE_FILE_NAME, options.coherence);
  }
  if (options.tasks !== undefined) {
    await fs.writeAtomic(TASKS_FILE_NAME, options.tasks);
  }
  if (options.sources !== undefined && options.sourcesBytes !== undefined) {
    throw new Error('a bundle cannot carry sources.json as both text and bytes');
  }
  if (options.sources !== undefined) {
    await fs.writeAtomic(SOURCES_FILE_NAME, options.sources);
  }
  if (options.sourcesBytes !== undefined) {
    await fs.writeBytesAtomic(SOURCES_FILE_NAME, new Uint8Array(options.sourcesBytes));
  }

  // Text and binary are read apart, because the text view is typed as strings and a binary file is carried as its bytes.
  // A binary file (an export's bytes, or an asset) goes into the archive as it is; a text one is encoded.
  const text = fs.snapshot();
  const binary = fs.snapshotBytes();
  const paths = [...new Set([...Object.keys(text), ...Object.keys(binary)])].sort();
  const files: Record<string, Uint8Array> = {};
  const excluded: string[] = [];
  for (const path of paths) {
    if (isRecoverySnapshot(path)) {
      excluded.push(path);
      continue;
    }
    const bytes = binary[path];
    files[path] = bytes ?? encoder.encode(text[path] ?? '');
  }

  // `mtime` is pinned so that exporting an unchanged project twice produces the same bytes.
  const { zipSync } = await loadZipEngine();
  const bytes = zipSync(files, { mtime: now });

  return {
    bytes,
    filename: bundleFilename(projectName, state.manifest.project.id),
    entries: paths.filter((path) => !isRecoverySnapshot(path)),
    fs,
    rotated: report.rotated,
    excluded,
    omitted: report.omitted ?? [],
    emptied: report.emptied ?? [],
  };
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

/** A zip entry that is not safe to write into a project root. */
export class UnsafeZipEntryError extends Error {
  constructor(
    readonly entry: string,
    reason: string,
  ) {
    super(`refusing zip entry "${entry}": ${reason}`);
    this.name = 'UnsafeZipEntryError';
  }
}

/**
 * §7's "`caotang.json` at zip-root (never nested under a directory)": refused rather than unwrapped, so the importer
 * reads no second dialect, and the message names the fix.
 */
export class NestedManifestError extends Error {
  constructor(readonly found: string) {
    super(
      `this archive has no ${MANIFEST_FILE} at its root — found "${found}". ` +
        `${MANIFEST_FILE} sits at the zip-root, never under a directory: open the folder and zip its contents, not the folder itself.`,
    );
    this.name = 'NestedManifestError';
  }
}

export class MissingManifestError extends Error {
  constructor(readonly searched: readonly string[]) {
    super(
      `this archive has no ${MANIFEST_FILE} at its root, so it is not a Caotang bundle ` +
        `(looked for "${MANIFEST_FILE}" among ${searched.length} entries: ${searched.join(', ') || 'none'})`,
    );
    this.name = 'MissingManifestError';
  }
}

/** What {@link importProjectZip} hands back, before anything has read it. */
export interface ImportZipResult {
  /** The unzipped project folder. Feed it to `readProject` / `recoverProject`. */
  fs: MemoryArtifactFs;
  /** Every path written, sorted. */
  entries: string[];
  /** The bundle's session log, parsed: what the caller seeds the fresh working copy's runtime store with (§8). */
  sessions: SessionRecord[];
  /** Lines in the bundle's log that no reader accepts. Counted, never silent. */
  sessionsSkipped: number;
  /**
   * The bundle's image files, by project-relative path (`assets/a_XXXXXXXXXX.png`), byte-for-byte. They are also in `fs`;
   * this is the same set as a map, which is what the project's asset store takes back on import (epub-metadata.md, cover).
   */
  assets: Record<string, Uint8Array>;
  /** The bundle's `sources.json`, when its bytes are UTF-8 text. A damaged shelf stays in `fs` for the ordinary recovery path. */
  sources?: string;
  /** The bundle's `sources.json` byte-for-byte, whether or not it is UTF-8 text. */
  sourcesBytes?: Uint8Array;
  /** The bundle's saved source originals and reading projections, by project-relative path, byte-for-byte. */
  sourceFiles: Record<string, Uint8Array>;
}

/** Zip-slip guard: an entry that escapes the project root, is absolute or names a drive is refused, never sanitised. */
function assertSafeEntry(entry: string): void {
  if (entry === '' || entry.endsWith('/')) return; // directory entry
  // A skill's files get the stricter rules a skill folder has (a backslash, an empty segment and a control character are refused too).
  if (entry.startsWith(`${SKILLS_DIR}/`)) {
    const problem = skillPathProblem(entry.slice(SKILLS_DIR.length + 1));
    if (problem !== undefined) throw new UnsafeZipEntryError(entry, problem);
  }
  if (entry.startsWith('/')) {
    throw new UnsafeZipEntryError(entry, 'absolute paths are not project-relative');
  }
  if (/^[A-Za-z]:/.test(entry)) {
    throw new UnsafeZipEntryError(entry, 'a drive letter is not a project-relative path');
  }
  if (entry.split('/').some((segment) => segment === '..')) {
    throw new UnsafeZipEntryError(entry, 'the path escapes the project root');
  }
}

/**
 * Import a zip bundle into a fresh working copy (§8). Returns the unread folder, so the caller chooses between a clean,
 * migrated or recovered load (§5's ladder covers a bundle whose `caotang.json` is corrupt).
 */
export async function importProjectZip(bytes: Uint8Array): Promise<ImportZipResult> {
  const { unzipSync } = await loadZipEngine();
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes);
  } catch (cause) {
    // The writer reads this line, so it names the file, not the archive format. The engine's own reason
    // (`invalid zip data`) stays on `cause` for a developer, and is not shown.
    throw new Error('This file is not a Caotang bundle.', { cause });
  }

  const names = Object.keys(entries).sort();
  for (const name of names) {
    assertSafeEntry(name);
  }

  if (!Object.prototype.hasOwnProperty.call(entries, MANIFEST_FILE)) {
    // A nested manifest is a different mistake from a missing one, with a different fix.
    const nested = names.find((name) => name.endsWith(`/${MANIFEST_FILE}`));
    if (nested) throw new NestedManifestError(nested);
    throw new MissingManifestError(names);
  }

  const fs = new MemoryArtifactFs();
  const assets: Record<string, Uint8Array> = {};
  const sourceFiles: Record<string, Uint8Array> = {};
  let sources: string | undefined;
  let sourcesBytes: Uint8Array | undefined;
  for (const name of names) {
    if (name.endsWith('/')) continue; // directory entry: the files carry the shape
    const contents = entries[name];
    if (contents === undefined) continue;
    if (name === SESSIONS_FILE) continue; // projected through writeSessionsFile below
    // An asset is an image, so it is written as its bytes whatever they happen to decode to.
    const isAsset = name.startsWith(`${ASSETS_DIR}/`);
    if (isAsset) assets[name] = contents.slice();
    const isSourceArtifact = isSourceArtifactPath(name);
    if (isSourceArtifact) sourceFiles[name] = contents.slice();
    const text = isAsset || isSourceArtifact ? undefined : textOf(contents);
    if (name === SOURCES_FILE_NAME) {
      sourcesBytes = contents.slice();
      sources = textOf(contents);
    }
    if (text !== undefined) await fs.writeAtomic(name, text);
    else await fs.writeBytesAtomic(name, contents);
  }

  // The log is written verbatim first (damaged lines included), then projected through its one writer, which finds it
  // already holds these records and appends nothing.
  const raw = entries[SESSIONS_FILE];
  const parsed = parseSessionsLog(raw ? decoder.decode(raw) : '');
  if (raw !== undefined) {
    const text = textOf(raw);
    if (text !== undefined) {
      await fs.writeAtomic(SESSIONS_FILE, text);
      await writeSessionsFile(fs, parsed.records, {});
    } else {
      // A binary log has no lines the projection can read, so its bytes are kept as they are.
      await fs.writeBytesAtomic(SESSIONS_FILE, raw);
    }
  }

  return {
    fs,
    entries: names.filter((name) => !name.endsWith('/')),
    sessions: parsed.records,
    sessionsSkipped: parsed.skipped,
    assets,
    sources,
    sourcesBytes,
    sourceFiles,
  };
}

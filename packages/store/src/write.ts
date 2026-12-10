/**
 * Artifact write path — [project-format.md §4](docs/architecture/project-format.md): "assemble the full folder in memory →
 * write via temp name → atomic rename". {@link ProjectState} is the assembled folder; this is the part that touches files.
 *
 * The ordering rules are load-bearing:
 *
 *   1. Documents and codex redundancy files are written before the manifest, so a crash between leaves orphan files that
 *      §2 step 4 recovers, never a manifest naming files that do not exist (a fatal load).
 *   2. The previous manifest is rotated before `caotang.json` is overwritten: the §5 recovery ladder.
 *   3. A file that already holds its text is not written again, and a deleted document's file is removed only after the
 *      manifest that stops naming it has been written.
 *   4. With `expectedDigests` (folder-digests.ts), each file is checked against its digest just before it is written or
 *      removed, and a file another program changed stops the write with `FolderDriftError`.
 */

import { ArtifactNotFoundError, type ArtifactFs } from './artifact-fs.js';
import { serializeManifest } from './manifest-json.js';
import { PRODUCTION_FORMAT, type FormatContext } from './migrations.js';
import { serializeDocumentFile } from './document-file.js';
import { codexFile, serializeCodexFile, type CodexFrontMatter } from './codex-file.js';
import {
  BODY_EXTENSIONS,
  CODEX_DIR,
  DOCS_DIR,
  EXPORTS_DIR,
  GITIGNORE_FILE,
  GIT_DIR,
  MANIFEST_FILE,
  SNAPSHOT_COUNT,
  bodyFile,
  bodyNamesOf,
  bodyStemOf,
  isBodyFileName,
  isBodyType,
  legacyBodyNamesOf,
  snapshotFile,
} from './paths.js';
import { isIdWithPrefix } from '@caotang/ids';
import { digestOfFile, type DigestReader } from './folder-digests.js';
import { holdsText, type FolderWrite } from './folder-files.js';
import { removeAgentFiles, writeAgentFiles } from './agent-files-fs.js';
import { removeSkillFiles, writeSkillFiles } from './skills-fs.js';
import { writeCarriedFiles } from './carried-extensions-fs.js';
import type { ProjectState } from './state.js';
import type { CodexEntry, TreeNode } from './manifest.js';

export interface WriteOptions {
  /** Stamped onto `project.modifiedAt`; defaults to now. */
  now?: Date;
  /** Override the snapshot depth (tests). Defaults to {@link SNAPSHOT_COUNT}. */
  snapshotCount?: number;
  /** Line ending for the files this writer creates. Bodies are never touched. */
  newline?: '\n' | '\r\n';
  /**
   * The only documents this write may remove from `docs/`. Absent, every `docs/` file the manifest does not own is
   * removed, which is right for a folder this writer owns outright. A save into a folder another writer shares (the
   * desktop's Save to folder beside the MCP server) names only the documents the session deleted.
   */
  pruneDocumentIds?: readonly string[];
  /**
   * The digest of each project file the caller held, by path (folder-digests.ts). Before a document, codex or legacy file
   * is written or removed, its digest on disk is compared with this one, and a difference stops the write with
   * {@link FolderDriftError}. A path the map does not name is expected absent. Absent, nothing is checked.
   */
  expectedDigests?: ReadonlyMap<string, string>;
  /**
   * How the {@link expectedDigests} check reads a digest. Absent, it reads the file once (`digestOfFile`); a caller whose
   * file system reports another program's brief hold on a file passes a reader that retries.
   */
  readDigest?: DigestReader;
  /**
   * The report this write fills in as it goes (pass an empty one), so a caller whose write fails part way knows what was
   * already done (folder-digests.ts `digestsAfterWrite`).
   */
  report?: WriteReport;
  /**
   * Who this copy is for, which decides what the write does with a file the load declined because its bytes are not
   * UTF-8 (a `codex/<id>.md`, or a document body). A save in place is never affected: the folder holds the file.
   *
   * A `user` copy (the default) is one the writer takes home, so a copy that cannot hold such a file refuses.
   *
   * An `internal` copy (the desktop's safety bundle) mirrors what the state holds: it leaves an unreadable codex file
   * out (`omitted`), and writes a held document's empty body. The report names that document `emptied` when the declined
   * file is the document's own, and names the declined older name `omitted` when it is not.
   */
  copyFor?: 'user' | 'internal';
  /** Which version this build writes. Defaults to the production one; a test drives a version above `FORMAT_VERSION`. */
  format?: FormatContext;
}

export interface WriteReport {
  /** Every path the write touched, sorted. */
  written: string[];
  /** Snapshot paths that were created by rotation, newest first. */
  rotated: string[];
  /** Snapshot paths that fell off the end of the ladder. */
  dropped: string[];
  /** Declined (not UTF-8) files this copy leaves out; only an `internal` copy has any. */
  omitted?: string[];
  /** Declined (not UTF-8) files this copy holds as an empty shell, so it never names a document it does not hold. */
  emptied?: string[];
  /** Files removed because nothing in the state owns them any more. */
  pruned: string[];
}

/**
 * A write stopped because a project file changed on disk after the caller held its digest (`WriteOptions.expectedDigests`).
 * The file in `paths` was not written or removed, nor anything after it; `partial` is what the write had already done.
 * The paths are for the caller's log: a refusal shown to a writer names titles, not files.
 */
export class FolderDriftError extends Error {
  constructor(
    readonly paths: readonly string[],
    readonly partial: WriteReport,
  ) {
    super(`a project file changed on disk during the save, so the save stopped before it: ${paths.join(', ')}`);
    this.name = 'FolderDriftError';
  }
}

/** A body file's front matter: no `parentId`/`order`, or every drag would rewrite the file (§3). */
function frontMatterFor(node: TreeNode) {
  return {
    id: node.id,
    title: node.title,
    status: node.status,
    label: node.label,
    keywords: node.keywords,
    synopsis: node.synopsis,
  };
}

/**
 * A codex redundancy file's front matter (codex.md §3), with codex.md §10 K4's provenance after it, so a recovery from the
 * file cannot turn an agent-inferred entry into hand-authored canon.
 */
function codexFrontMatterFor(entry: CodexEntry): CodexFrontMatter {
  return {
    id: entry.id,
    name: entry.name,
    type: entry.type,
    includePolicy: entry.includePolicy,
    caseSensitive: entry.caseSensitive,
    aliases: entry.aliases,
    exclude: entry.exclude,
    attachments: entry.attachments,
    keywords: entry.keywords,
    ...(entry.visualRefs === undefined ? {} : { visualRefs: entry.visualRefs }),
    ...(entry.details === undefined ? {} : { details: entry.details }),
    ...(entry.references === undefined ? {} : { references: entry.references }),
    ...(entry.relations === undefined ? {} : { relations: entry.relations }),
    origin: entry.origin,
    sources: entry.sources,
  };
}

/**
 * Rotate the manifest snapshots one generation down and put the current manifest in `bak.1`. Only a manifest that is
 * absent means "first write": any other read failure refuses the save, or the ladder's own first step would overwrite
 * `caotang.json` with no snapshot of it.
 */
async function rotateManifest(
  fs: ArtifactFs,
  depth: number,
  report: WriteReport,
): Promise<void> {
  let previous: string;
  try {
    previous = await fs.read(MANIFEST_FILE);
  } catch (cause) {
    if (cause instanceof ArtifactNotFoundError) return;
    throw cause;
  }

  const oldest = snapshotFile(depth);
  if (await fs.exists(oldest)) {
    await fs.remove(oldest);
    report.dropped.push(oldest);
  }
  for (let n = depth - 1; n >= 1; n -= 1) {
    const from = snapshotFile(n);
    if (!(await fs.exists(from))) continue;
    await fs.writeAtomic(snapshotFile(n + 1), await fs.read(from));
    report.rotated.push(snapshotFile(n + 1));
  }

  await fs.writeAtomic(snapshotFile(1), previous);
  report.rotated.push(snapshotFile(1));
}

/** The refusal of a `user` copy that cannot hold a declined, non-UTF-8 file, in the writer's words. */
function cannotCarry(what: string, instead: string): Error {
  return new Error(
    `${what} is not UTF-8 text, so Caotang cannot write it into this copy, and it will not ${instead}. The file it was opened from still holds its text, and Caotang has not changed it.`,
  );
}

/**
 * Write the whole artifact. `sessions.jsonl` is not project state, so it is written beside this by `writeSessionsFile`
 * (sessions.ts), which only ever appends.
 */
export async function writeProject(
  fs: ArtifactFs,
  state: ProjectState,
  options: WriteOptions = {},
): Promise<WriteReport> {
  const now = options.now ?? new Date();
  const depth = options.snapshotCount ?? SNAPSHOT_COUNT;
  const newline = options.newline ?? '\n';
  const format = options.format ?? PRODUCTION_FORMAT;
  const copyFor = options.copyFor ?? 'user';
  const report: WriteReport = options.report ?? { written: [], rotated: [], dropped: [], pruned: [] };
  const expected = options.expectedDigests;
  const readDigest: DigestReader = options.readDigest ?? ((path) => digestOfFile(fs, path));
  // Rule 4: a project file another program changed since the caller held it stops the write before that file.
  const guard = async (path: string): Promise<void> => {
    if (expected === undefined) return;
    if ((await readDigest(path)) !== expected.get(path)) throw new FolderDriftError([path], report);
  };
  const out: FolderWrite = { guard, written: report.written, pruned: report.pruned };
  const write = async (path: string, text: string): Promise<void> => {
    await guard(path);
    await fs.writeAtomic(path, text);
    report.written.push(path);
  };
  const prune = async (path: string): Promise<void> => {
    await guard(path);
    await fs.remove(path);
    report.pruned.push(path);
  };

  state.manifest.project.modifiedAt = now.toISOString();

  await fs.ensureDir(DOCS_DIR);
  await fs.ensureDir(CODEX_DIR);
  await fs.ensureDir(EXPORTS_DIR);

  // 1. Documents first (rule 1).
  for (const node of state.manifest.tree) {
    if (!isBodyType(node.type)) continue;
    const record = state.documents.get(node.id);
    if (!record) {
      // A body the load held because its bytes are not UTF-8 (state.ts `declinedDocFiles`): there is no text to write.
      const declined = bodyNamesOf(node).find((name) => state.declinedDocFiles.has(name));
      if (declined === undefined) throw new Error(`document node "${node.id}" has no body record; refusing to write`);
      const declinedPath = `${DOCS_DIR}/${declined}`;
      // A save in place leaves the author's file as it is.
      if (await fs.exists(declinedPath)) continue;
      if (copyFor !== 'internal') throw cannotCarry(`the document “${node.title}”`, 'write an empty document in its place');
      // An internal copy writes the empty body the browser's copy shows, so it never names a document it does not hold.
      const target = bodyFile(node);
      await write(target, node.type === 'dialogue' ? '' : serializeDocumentFile(frontMatterFor(node), '', { newline }));
      // Told apart by the declined name: the node's own file is held empty; an older name beside it is left out.
      if (declinedPath === target) (report.emptied ??= []).push(target);
      else (report.omitted ??= []).push(declinedPath);
      continue;
    }
    const target = bodyFile(node);
    // An Ink body is written whole, with no front matter (dialogue-narrative.md §2.2); every other body carries §3's.
    const text =
      node.type === 'dialogue'
        ? newline === '\n'
          ? record.body
          : record.body.replace(/\n/g, newline)
        : serializeDocumentFile(frontMatterFor(node), record.body, { newline });
    if (!(await holdsText(fs, target, text))) await write(target, text);
    // The `.md` a save wrote before this kind had a file of its own is removed once the kind's file is in place
    // (project-format.md §3); a declined one is the author's and stays.
    for (const legacy of legacyBodyNamesOf(node)) {
      const path = `${DOCS_DIR}/${legacy}`;
      if (state.declinedDocFiles.has(legacy)) continue;
      if (await fs.exists(path)) await prune(path);
    }
  }

  // 2. Codex redundancy files (codex.md §3), before the manifest for the same reason as documents, changed-only like a body.
  const codex = state.manifest.codex;
  if (codex !== undefined) {
    for (const entry of codex) {
      const path = codexFile(entry.id);
      const text = serializeCodexFile(codexFrontMatterFor(entry), entry.description, { newline });
      if (!(await holdsText(fs, path, text))) await write(path, text);
    }
    await pruneCodexFiles(fs, codex, state.declinedCodexFiles, prune);
  }

  // 2b. Files the load declined, with their recorded text: carried into a target that does not hold them (an export stays
  //     lossless); a target that holds one keeps its own bytes.
  for (const [path, text] of state.declinedText) {
    if (!(await fs.exists(path))) await write(path, text);
  }

  // 2c. A codex file the load declined because its bytes are not UTF-8 has no text to carry, so a copy that does not hold
  //     it refuses (or, internal, leaves it out), as step 1 does for a document.
  for (const name of state.declinedCodexFiles) {
    const path = codexFile(name.slice(0, -3));
    if (state.declinedText.has(path)) continue;
    if (await fs.exists(path)) continue;
    if (copyFor !== 'internal') throw cannotCarry(`the codex file “${path}”`, 'leave it out of it');
    (report.omitted ??= []).push(path);
  }

  // 2d. Skills (extensibility.md §10), carried extensions (extensions.md §7) and the agent's files: the files whose bytes
  //     the folder does not already hold. None of them creates `.agents/` or `memory/` for a project that has none.
  await writeSkillFiles(fs, state.skills, out);
  await writeCarriedFiles(fs, state.carriedExtensions, out);
  await writeAgentFiles(fs, state.agentFiles, { ...out, newline });

  // 2f. The source shelf's metadata (sources-and-evidence.md §2.2). Originals and projections are immutable artifact files.
  if (state.sources !== undefined) {
    await (await import('./project-source-shelf.js')).writeProjectSourceShelfFolder(fs, state.sources, guard, report);
  }

  // 3. `.gitignore`, only in a folder that is already a git working tree and only when absent: an existing one is the author's.
  if ((await fs.exists(GIT_DIR)) && !(await fs.exists(GITIGNORE_FILE))) {
    await fs.writeAtomic(GITIGNORE_FILE, 'exports/\nruns/\n');
    report.written.push(GITIGNORE_FILE);
  }

  // 4. Serialize, then rotate, then overwrite the manifest (rule 2). Serializing first means a refused manifest (§6) never
  //    shifts the ladder; the writes above have already landed (test/migration-path.test.ts, "a refused write is not free").
  const manifestText = serializeManifest(state.manifest, format);
  await rotateManifest(fs, depth, report);
  await fs.writeAtomic(MANIFEST_FILE, manifestText);
  report.written.push(MANIFEST_FILE);

  // 5. What the writer deleted, after the manifest that stops naming it (rule 3): documents, then skill and agent files.
  await pruneDocFiles(fs, state, options.pruneDocumentIds, prune);
  await removeSkillFiles(fs, state.skills, state.removedSkillFiles, out);
  await removeAgentFiles(fs, state.agentFiles, state.removedAgentFiles, out);

  report.written.sort();
  report.rotated.sort();
  report.dropped.sort();
  report.pruned.sort();
  report.omitted?.sort();
  return report;
}

/**
 * Remove `codex/<id>.md` files no manifest entry owns any more, so the §5.4 rebuild cannot resurrect a deleted entry.
 * Only files named for a valid codex id are touched (anything else is an unknown file, §1), and never one the load
 * declined (`declinedCodexFiles`, decided once at load by the reader): that may be the only copy of a hand-written
 * description. A file whose front matter names another id is pruned, because its text was imported under that id.
 */
async function pruneCodexFiles(
  fs: ArtifactFs,
  codex: readonly CodexEntry[],
  declined: ReadonlySet<string>,
  prune: (path: string) => Promise<void>,
): Promise<void> {
  const owned = new Set(codex.map((entry) => `${entry.id}.md`));
  for (const name of await fs.listFiles(CODEX_DIR)) {
    if (!name.endsWith('.md')) continue;
    if (!isIdWithPrefix('c', name.slice(0, -3))) continue;
    if (owned.has(name) || declined.has(name)) continue;
    await prune(`${CODEX_DIR}/${name}`);
  }
}

/**
 * Remove the body files of deleted documents, so a deleted scene is not recovered as an orphan on the next open (§2
 * step 4). A file the author put in `docs/` is already a document by then (the loader imports every orphan), a file not
 * named for a valid node id is never touched (§1), and a file the load declined stays. With `only`, just the bodies of
 * those ids are candidates, under any body extension.
 */
async function pruneDocFiles(
  fs: ArtifactFs,
  state: ProjectState,
  only: readonly string[] | undefined,
  prune: (path: string) => Promise<void>,
): Promise<void> {
  // Every name a body node may carry: its kind's own file, and the `.md` a save wrote before the kind had one.
  const owned = new Set(
    state.manifest.tree.filter((node) => isBodyType(node.type)).flatMap((node) => bodyNamesOf(node)),
  );
  const candidates =
    only === undefined
      ? (await fs.listFiles(DOCS_DIR)).filter((name) => isBodyFileName(name) && isIdWithPrefix('n', bodyStemOf(name)))
      : only.filter((id) => isIdWithPrefix('n', id)).flatMap((id) => BODY_EXTENSIONS.map((ext) => `${id}.${ext}`));
  for (const name of candidates) {
    if (owned.has(name) || state.declinedDocFiles.has(name)) continue;
    const path = `${DOCS_DIR}/${name}`;
    if (only !== undefined && !(await fs.exists(path))) continue;
    await prune(path);
  }
}

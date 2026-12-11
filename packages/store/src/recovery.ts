/**
 * The §5 recovery contract — [project-format.md §5](docs/architecture/project-format.md): (1) try `caotang.json.bak.1` → `.bak.2`
 * → `.bak.3`, then the legacy `caotang.json.bak`, and say which won; (2) failing those, offer a rebuild from front matter, with
 * consent; (3) write the result as a new manifest and keep the corrupt original as `caotang.json.corrupt-<timestamp>`; (4) the
 * rebuild also scans `codex/*.md` (codex.md §3).
 *
 * Two points the spec does not spell out:
 *   - **Recovery never writes.** {@link recoverProject} only reads and reports; committing is the caller's decision, in
 *     {@link commitRecovery}, because a loader that rewrites a manifest it did not like makes a recoverable project unrecoverable.
 *   - **The corrupt manifest is moved aside, not rotated.** `writeProject` rotates `caotang.json` into `bak.1`, which would put the
 *     corruption at the top of the ladder; so its bytes are preserved and the path cleared before the write.
 */

import type { ArtifactFs } from './artifact-fs.js';
import {
  CODEX_DIR,
  DOCS_DIR,
  LEGACY_SNAPSHOT_FILE,
  MANIFEST_FILE,
  SNAPSHOT_COUNT,
  corruptManifestFile,
  isBodyFileName,
  snapshotFile,
} from './paths.js';
import { createEmptyManifest } from './create.js';
import { createProjectState, type ProjectState } from './state.js';
import { ProjectRefusedError, importAgentFiles, importCarried, importOrphanCodex, importOrphanDocuments, importSkills, readProject, type LoadNotice, type LoadResult } from './read.js';
import type { EncodingIssue } from './encoding.js';
import { PRODUCTION_FORMAT, type FormatContext } from './migrations.js';
import { writeProject, type WriteReport } from './write.js';

export type RecoverySource =
  | { kind: 'manifest'; path: string }
  | { kind: 'snapshot'; path: string; generation: number }
  | { kind: 'legacy-snapshot'; path: string }
  | { kind: 'rebuild' };

export interface RecoveryOffer {
  state: ProjectState;
  /** Which path the state came from — the "tell the user which path succeeded" of §5.1. */
  source: RecoverySource;
  /** True whenever the state did not come from `caotang.json` itself. */
  recovered: boolean;
  /** §5.2: a rebuild destroys structure, so it needs an explicit yes first. */
  requiresConsent: boolean;
  /** §5.2: what is unrecoverable, stated as the honest bound of one manifest. */
  loss: string[];
  notices: LoadNotice[];
  /** `LoadResult.encodingIssues` of whichever rung produced the state. */
  encodingIssues: EncodingIssue[];
  /** `docs/*.md` imported as Recovered documents. */
  recoveredDocuments: string[];
  /** `codex/*.md` imported as codex entries. */
  recoveredCodex: string[];
  /** The unusable `caotang.json`, which {@link commitRecovery} preserves as `caotang.json.corrupt-<timestamp>` (§5.3). */
  corruptManifest?: { path: string; contents: string };
}

export type RecoveryResult =
  /** Loaded, or loaded from a snapshot generation — ready to open. */
  | { status: 'ok'; offer: RecoveryOffer }
  /** Only the rebuild is available; §5.2 requires the user to say yes first. */
  | { status: 'needs-consent'; offer: RecoveryOffer }
  /** No manifest generation parsed and there is no redundancy data to rebuild from. */
  | { status: 'unrecoverable'; attempts: string[] };

export interface RecoverOptions {
  /** Stamps the rebuilt project and the corrupt-preservation filename. */
  now?: Date;
  /** The context the caller opened the project with, handed to every rung, so each generation is judged by the same rules. */
  format?: FormatContext;
}

/** §5.2's honest bound of the single-manifest choice, part of the return value rather than something a UI composes. */
const REBUILD_LOSS: readonly string[] = [
  'Folder structure: folders have no files of their own, so nothing on disk records where a document used to sit. Every recovered document lands flat under a synthesized "Recovered" folder.',
  'Vocabulary: status and label terms live only in the manifest, so the rebuilt project starts with an empty vocabulary. Each document keeps its status and label values, shown as unknown until the terms are re-created.',
  'Project identity: the name and id lived in the manifest, so this is a new project with a placeholder name.',
  'Node notes, sibling order and parent links: front matter carries node-local metadata only (project-format §3), never structure.',
];

/** Read and fully load one candidate; refusal of the primary is not damage. */
async function tryLoad(fs: ArtifactFs, path: string, now: Date, format: FormatContext): Promise<LoadResult | undefined> {
  let text: string;
  try {
    text = await fs.read(path);
  } catch {
    return undefined;
  }
  try {
    return await readProject(fs, { manifestText: text, manifestPath: path, now, format });
  } catch (error) {
    if (path === MANIFEST_FILE && error instanceof ProjectRefusedError) throw error;
    return undefined;
  }
}

/** What a rung produced: a load's result, or the rebuild's. */
type Loaded = Pick<LoadResult, 'state' | 'notices' | 'encodingIssues' | 'orphans' | 'orphanCodex'>;

/** An offer from what a rung produced; a recovered one carries the corrupt manifest and a first notice that says which rung won. */
function offerFrom(loaded: Loaded, source: RecoverySource, recovered?: { corrupt: RecoveryOffer['corruptManifest']; notice: LoadNotice }): RecoveryOffer {
  const rebuild = source.kind === 'rebuild';
  return {
    state: loaded.state,
    source,
    recovered: recovered !== undefined,
    requiresConsent: rebuild,
    loss: rebuild ? [...REBUILD_LOSS] : [],
    notices: recovered === undefined ? loaded.notices : [recovered.notice, ...loaded.notices],
    encodingIssues: loaded.encodingIssues,
    recoveredDocuments: loaded.orphans,
    recoveredCodex: loaded.orphanCodex,
    ...(recovered === undefined ? {} : { corruptManifest: recovered.corrupt }),
  };
}

/** Step 1's rungs, newest generation first, legacy name last, each with the words its notice uses. */
const SNAPSHOT_RUNGS: ReadonlyArray<{ source: Extract<RecoverySource, { path: string }>; from: string }> = [
  ...Array.from({ length: SNAPSHOT_COUNT }, (_, i) => ({
    source: { kind: 'snapshot' as const, path: snapshotFile(i + 1), generation: i + 1 },
    from: `the ${i === 0 ? 'newest' : `${i + 1}th-newest`} snapshot generation`,
  })),
  { source: { kind: 'legacy-snapshot', path: LEGACY_SNAPSHOT_FILE }, from: 'the legacy single-generation snapshot' },
];

/**
 * Walk §5's ladder and report what is possible. Reads only — see the module note
 * on why committing is a separate call.
 */
export async function recoverProject(
  fs: ArtifactFs,
  options: RecoverOptions = {},
): Promise<RecoveryResult> {
  const now = options.now ?? new Date();
  const format = options.format ?? PRODUCTION_FORMAT;
  const attempts: string[] = [];

  // Step 0: the healthy path — "the manifest was fine" is an answer the ladder must be able to return.
  const primary = await tryLoad(fs, MANIFEST_FILE, now, format);
  if (primary) return { status: 'ok', offer: offerFrom(primary, { kind: 'manifest', path: MANIFEST_FILE }) };

  const corrupt = { path: MANIFEST_FILE, contents: await safeRead(fs, MANIFEST_FILE) };
  attempts.push(`${MANIFEST_FILE}: ${corrupt.contents === '' ? 'unreadable' : 'unusable'}`);

  for (const { source, from } of SNAPSHOT_RUNGS) {
    const candidate = await tryLoad(fs, source.path, now, format);
    if (candidate) {
      const notice = { path: source.path, message: `${MANIFEST_FILE} was unusable; recovered from ${from} (project-format §5.1)` };
      return { status: 'ok', offer: offerFrom(candidate, source, { corrupt, notice }) };
    }
    attempts.push(`${source.path}: ${(await fs.exists(source.path)) ? 'unusable' : 'absent'}`);
  }

  // Step 2: rebuild from redundancy files.
  const rebuild = await rebuildFromRedundancy(fs, now);
  if (!rebuild) {
    attempts.push(`${DOCS_DIR}/*.md and ${CODEX_DIR}/*.md: no redundancy data to rebuild from`);
    return { status: 'unrecoverable', attempts };
  }

  const notice = {
    path: MANIFEST_FILE,
    message: `${MANIFEST_FILE} and all three snapshot generations are unusable; offering a rebuild from redundancy files (project-format §5.2)`,
  };
  return { status: 'needs-consent', offer: offerFrom(rebuild, { kind: 'rebuild' }, { corrupt, notice }) };
}

async function safeRead(fs: ArtifactFs, path: string): Promise<string> {
  try {
    return await fs.read(path);
  } catch {
    return '';
  }
}

/**
 * §5.2's front-matter rebuild plus §5.4's codex pass, through the ordinary load's own imports over an empty manifest
 * (read-orphans.ts). Null when there is nothing to rebuild from: this folder was never a project.
 */
async function rebuildFromRedundancy(fs: ArtifactFs, now: Date): Promise<Loaded | null> {
  // Prose `.md`, screenplay `.fountain` and dialogue `.ink` (screenplay.md §2.1, dialogue-narrative.md §2.1).
  const docFiles = (await fs.listFiles(DOCS_DIR)).filter(isBodyFileName);
  const codexFiles = (await fs.listFiles(CODEX_DIR)).filter((n) => n.endsWith('.md'));
  if (docFiles.length === 0 && codexFiles.length === 0) return null;

  const manifest = createEmptyManifest('Recovered project', now);
  // §5.2: "vocabulary is lost"; the seeded default terms are not the author's.
  manifest.vocabulary = { statuses: [], labels: [] };

  const state = createProjectState(manifest);
  const notices: LoadNotice[] = [];
  const encodingIssues: EncodingIssue[] = [];

  const orphans = await importOrphanDocuments(fs, state, [...docFiles].sort(), notices, now, encodingIssues);
  const orphanCodex = await importOrphanCodex(fs, state, notices, encodingIssues);
  await importSkills(fs, state, notices);
  await importCarried(fs, state, notices);
  await importAgentFiles(fs, state, notices, encodingIssues);

  return { state, notices, encodingIssues, orphans, orphanCodex };
}

export interface RecoveryCommit {
  report: WriteReport;
  /** Where §5.3's preserved original was written, when there was one. */
  preservedAs?: string;
}

/**
 * §5.3: the recovered project is written as a new manifest and the corrupt original kept as `caotang.json.corrupt-<ts>`. The
 * corrupt bytes go out and the path is cleared first, so the rotation finds no predecessor to push to `bak.1` (module note).
 */
export async function commitRecovery(
  fs: ArtifactFs,
  offer: RecoveryOffer,
  options: RecoverOptions = {},
): Promise<RecoveryCommit> {
  const now = options.now ?? new Date();
  let preservedAs: string | undefined;

  if (offer.corruptManifest) {
    preservedAs = corruptManifestFile(now);
    await fs.writeAtomic(preservedAs, offer.corruptManifest.contents);
    await fs.remove(offer.corruptManifest.path);
  }

  const report = await writeProject(fs, offer.state, { now });
  return { report, preservedAs };
}

/**
 * The degraded session: a project folder whose `caotang.json` will not load, held under its lock while the store's ladder looks for a
 * recovery. `openProjectOrOffer` tries the strict open first and takes the ladder only for an unreadable or invalid manifest (not one
 * this build refuses outright); `degraded` keeps the offer and the fingerprints of every file the offer read, checks the folder against
 * them before any write, and commits the recovery through `commitRecovery` (project-format §5, extensibility §9).
 *
 * Part of `recovery.ts`: the words are in `recovery/words.ts` and the two tools in `recovery/tools.ts`.
 */

import { resolve } from 'node:path';

import { MCP_VOICE, NodeArtifactFs, acquireProjectLock, manifestOnDisk, type ProjectLock } from '@caotang/sdk/folder';
import {
  ManifestUnreadableError,
  ProjectRefusedError,
  ProjectValidationError,
  changesInWords,
  commitRecovery,
  digestOfFile,
  driftOf,
  hasDrift,
  isTransientFileError,
  projectFileDigests,
  recoverProject,
  type RecoveryOffer,
  type RecoverySource,
} from '@caotang/store';

import { openProject, type OpenProjectOptions, type ProjectSession } from '../session.js';

/** Why the manifest did not load: it would not parse, or its fields failed the schema. */
export type DegradedCause = 'unreadable' | 'invalid';

/**
 * Where a recovery stands. `offered`: nothing written, the offer stands. `applying`: the commit is under way. `recovered`: the new
 * manifest is written and the lock is released. `failed`: the commit stopped part way, so the folder may be partly changed.
 */
export type RecoveryPhase = 'offered' | 'applying' | 'recovered' | 'failed';

/** What the ladder found for the folder: an offer to apply, or the attempts that found nothing. */
export type RecoveryFound = { readonly offer: RecoveryOffer } | { readonly attempts: readonly string[] };

/** What `apply` came to: written, or stopped because another program changed the folder since the offer was read. */
export type RecoveryApplied = { readonly kind: 'done'; readonly preservedAs: string | undefined } | { readonly kind: 'drift'; readonly cause: string };

/** A project folder that would not open, held for a recovery. It holds the folder's lock until the recovery is applied or the server stops. */
export interface DegradedSession {
  readonly degraded: true;
  readonly root: string;
  readonly fs: NodeArtifactFs;
  readonly allowWrites: boolean;
  readonly cause: DegradedCause;
  /** What the unreadable manifest was, for the operator's line: the store's own message. Never sent to a caller. */
  readonly problem: string;
  readonly found: RecoveryFound;
  readonly phase: RecoveryPhase;
  /**
   * What the folder holds now against what the offer read, in words (`changed the document “X”`), or `undefined` when it is as the offer
   * read it. Nothing is written or changed here.
   */
  folderDrift(): Promise<string | undefined>;
  /** Checks the folder, then writes the recovery. The phase is set before anything awaits, so a second accept of the same round finds it. */
  apply(): Promise<RecoveryApplied>;
  close(): Promise<void>;
  releaseLockSync(): void;
}

/** Whether a session is the degraded one. */
export function isDegraded(session: ProjectSession | DegradedSession): session is DegradedSession {
  return 'degraded' in session;
}

/** The errors that mean "this caotang.json will not load", where the ladder applies. A manifest this build refuses outright is not one. */
function isUnreadableManifest(error: unknown): boolean {
  if (error instanceof ProjectRefusedError) return false;
  return error instanceof ManifestUnreadableError || error instanceof ProjectValidationError;
}

/** The file the unreadable manifest is kept as, spelled as a pattern: the name is stamped when the commit writes it. */
export const CORRUPT_COPY = 'caotang.json.corrupt-<timestamp>';

/** The honest bound of a folder with nothing to recover from, in the app's own words. */
export const UNRECOVERABLE =
  'Caotang could not find a readable copy of this project. caotang.json cannot be read, and there is no backup or document file to rebuild it from';

/** The file a recovery reads the project from, or `undefined` for a rebuild, which reads the document and codex files. */
export function sourceFileOf(source: RecoverySource): string | undefined {
  return source.kind === 'rebuild' ? undefined : source.path;
}

/** The source in words, naming the exact file. */
export function sourceWords(source: RecoverySource): string {
  switch (source.kind) {
    case 'manifest':
      return source.path;
    case 'snapshot':
      return `${source.path} (${source.generation === 1 ? 'the newest snapshot' : `snapshot generation ${source.generation}`} of caotang.json)`;
    case 'legacy-snapshot':
      return `${source.path} (the legacy single-generation snapshot of caotang.json)`;
    case 'rebuild':
      return 'a rebuild from the front matter of the document and codex files';
  }
}

/** The digest of one file, or `undefined` when it is gone. A hold that outlasts the retries reads as a file the folder does not hold, which is a change. */
async function digestAt(fs: NodeArtifactFs, path: string): Promise<string | undefined> {
  try {
    return await digestOfFile(fs, path);
  } catch (error) {
    if (isTransientFileError(error)) return undefined;
    throw error;
  }
}

function describeProblem(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Opens the folder as a project, or, when its `caotang.json` will not load, as a recovery to offer. The strict open (`openProject`) is
 * tried first and is unchanged. Only `ManifestUnreadableError` and `ProjectValidationError` take the ladder; a `ProjectRefusedError`, a
 * missing manifest and a folder held by another writer are raised as they always were.
 */
export async function openProjectOrOffer(options: OpenProjectOptions): Promise<ProjectSession | DegradedSession> {
  try {
    return await openProject(options);
  } catch (error) {
    if (!isUnreadableManifest(error)) throw error;
    return openDegraded(options, error instanceof ManifestUnreadableError ? 'unreadable' : 'invalid', describeProblem(error));
  }
}

async function openDegraded(options: OpenProjectOptions, cause: DegradedCause, problem: string): Promise<ProjectSession | DegradedSession> {
  const now = options.now ?? (() => new Date());
  const root = resolve(options.root);
  // The strict open released the lock when it failed. Taking it again is refused as it always is if another writer got there first.
  const lock = await acquireProjectLock(root, now());
  try {
    const fs = new NodeArtifactFs(root);
    // The digests are read before the ladder, as the open reads them before the project, so a change made while the ladder reads is a
    // change the accept sees.
    const digests = await projectFileDigests(fs, (path) => digestAt(fs, path));
    const result = await recoverProject(fs, { now: now() });
    if (result.status === 'ok' && result.offer.source.kind === 'manifest') {
      // caotang.json reads now: another program repaired it between the open and the ladder. There is nothing to recover.
      await lock.release();
      return await openProject(options);
    }
    const found: RecoveryFound = result.status === 'unrecoverable' ? { attempts: result.attempts } : { offer: result.offer };
    return degraded({ root, fs, lock, digests, found, cause, problem, allowWrites: options.allowWrites, report: options.report, now });
  } catch (error) {
    await lock.release();
    throw error;
  }
}

interface DegradedParts {
  readonly root: string;
  readonly fs: NodeArtifactFs;
  readonly lock: ProjectLock;
  readonly digests: ReadonlyMap<string, string>;
  readonly found: RecoveryFound;
  readonly cause: DegradedCause;
  readonly problem: string;
  readonly allowWrites: boolean;
  readonly report: ((line: string) => void) | undefined;
  readonly now: () => Date;
}

function degraded(parts: DegradedParts): DegradedSession {
  const { fs, lock, digests, found, now } = parts;
  const offer = 'offer' in found ? found.offer : undefined;
  let phase: RecoveryPhase = 'offered';
  const say = parts.report ?? ((line: string) => void process.stderr.write(`${line}\n`));

  const folderDrift = async (): Promise<string | undefined> => {
    if (offer === undefined) return undefined;
    // The baseline is the text the ladder read; a folder with no manifest reads as the empty text, so only a file that appeared is a change.
    const baseline = offer.corruptManifest?.contents ?? '';
    if (((await manifestOnDisk(fs)) ?? '') !== baseline) return 'changed or removed caotang.json';
    const drift = driftOf(digests, await projectFileDigests(fs, (path) => digestAt(fs, path)));
    return hasDrift(drift) ? changesInWords(drift, offer.state, new Map(), MCP_VOICE.holder) : undefined;
  };

  return {
    degraded: true,
    root: parts.root,
    fs,
    allowWrites: parts.allowWrites,
    cause: parts.cause,
    problem: parts.problem,
    found,
    get phase() {
      return phase;
    },
    folderDrift,
    async apply() {
      if (offer === undefined || phase !== 'offered') throw new Error('there is no recovery to apply');
      // The phase is set before anything awaits: a second accept of the same round finds a recovery under way, and waits for its answer.
      phase = 'applying';
      let changed: string | undefined;
      try {
        changed = await folderDrift();
      } catch (error) {
        phase = 'offered';
        throw error;
      }
      if (changed !== undefined) {
        phase = 'offered';
        return { kind: 'drift', cause: changed };
      }
      let commit;
      try {
        commit = await commitRecovery(fs, offer, { now: now() });
      } catch (error) {
        // A commit that failed part way may have written the preserved copy or removed caotang.json. The lock stays, and the next start offers the ladder again.
        phase = 'failed';
        throw error;
      }
      phase = 'recovered';
      await lock.release().catch(() => undefined);
      say(
        `caotang-mcp: recovered the project from ${sourceWords(offer.source)}` +
          `${commit.preservedAs === undefined ? '' : `; the unreadable caotang.json is kept as ${commit.preservedAs}`}; the lock is released: restart caotang-mcp to open it`,
      );
      return { kind: 'done', preservedAs: commit.preservedAs };
    },
    close: () => lock.release(),
    releaseLockSync: () => lock.releaseSync(),
  };
}

/**
 * One open project folder, held by a Node host for its lifetime: the MCP server and the SDK both open a folder through this.
 *
 * The session is the only place the pieces meet: the store's project state, the command registry, the exporter that writes
 * `exports/`, and the artifact folder. It takes the single-writer lock before it reads anything, and it writes the folder through
 * the store's `writeProject` (project-format §4), one write at a time. What a host does with the project (the harness, the tools it
 * offers, when it saves) is the host's own; this is the folder underneath.
 *
 * A harness call is synchronous and a write to disk is not. The state is changed first, in memory, by the bus, and the folder
 * follows through `persist()`, which queues behind any write already in flight. The queue is what keeps two writes from
 * interleaving their manifest rotations.
 *
 * The folder is shared with whatever else opens it, and the lock file is advisory: a program that does not read
 * `.caotang-mcp.lock` can still write the folder. So the session keeps what it last loaded or saved: the manifest text, and a
 * SHA-256 digest of every document and codex file of the project. Before each save it checks that the folder still holds exactly
 * that. A `caotang.json` another program changed, a document or codex file it changed or removed, and a document or codex file it
 * added all stop the writes until the folder is opened again (`FolderChangedError`). A save from this copy would overwrite that
 * program's work, or delete a file this copy does not own.
 *
 * Within a save that is allowed, only the documents that changed are written, and only the documents this session deleted are
 * removed from `docs/` (project-format §3).
 *
 * `coherence.json` is the one file outside that check. It is read at open, and written only when the host says so, on the same
 * queue (`persistCoherence`, coherence-file.ts), because it is derived state the app writes too: its own digest check merges or
 * refuses, and never stops a manuscript save.
 */

import { mkdir, stat } from 'node:fs/promises';
import { resolve } from 'node:path';

import { ApplyRefusal } from '@caotang/bus';
import { COHERENCE_FILE } from '@caotang/coherence';
import { citationStyleReaderInNode } from '@caotang/csl/node';
import { assetRecordsOf, createExporter, exportMetadataOf, type ExporterService } from '@caotang/exporter';
import { transcodePictureInNode } from '@caotang/exporter/picture-transcoder-node';
import { processPictureInNode } from '@caotang/exporter/picture-process-node';
import { loadInkCompiler } from '@caotang/harness';
import { messageOf } from '@caotang/ids';
import { loadArabicFontInNode, loadBengaliFontInNode, loadCjkBoldFontInNode, loadCjkFontInNode, loadColourEmojiInNode, loadComicLetteringFontInNode, loadDevanagariFontInNode, loadEmojiFontInNode, loadGujaratiFontInNode, loadGurmukhiFontInNode, loadHebrewFontInNode, loadKannadaFontInNode, loadMalayalamFontInNode, loadOriyaFontInNode, loadSinhalaFontInNode, loadTamilFontInNode, loadTeluguFontInNode } from '@caotang/pdf-fonts/node-loader';
import {
  ArtifactNotFoundError,
  changesInWords,
  createProjectCommandRegistry,
  digestsAfterWrite,
  driftOf,
  FolderDriftError,
  hasDrift,
  joinWords,
  MemoryArtifactFs,
  projectFileLabel,
  projectFileTitles,
  readProject,
  writeProject,
  type ArtifactFs,
  type LoadNotice,
  type ProjectState,
  type WriteReport,
} from '@caotang/store';
import type { CommandRegistry } from '@caotang/bus';
import type { TimelineModel } from '@caotang/timeline';

import { holdCoherence, openCoherence, type CoherenceHold } from './coherence-file.js';
import {
  bodyNodeIdsOf,
  digestAt,
  errorNameOf,
  folderDigests,
  FolderChangedError,
  manifestOnDisk,
  manifestTextAt,
  NoProjectError,
} from './folder-files.js';
import { writeTimelineBatch } from './folder-timeline.js';
import { acquireProjectLock, type ProjectLock } from './lock.js';
import { byteArtifactsOver, NodeArtifactFs } from './node-fs.js';
import { createSerialQueue } from './serial.js';
import { timelineCsvOf, timelineModelOf, type TimelineReadOptions } from './timeline.js';
import type { TimelineApplied, TimelineWriteResult } from './timeline-persistence.js';
import type { FolderVoice } from './voice.js';
import { writerStopMachine, type StopReason, type WriterState } from './writer-stop.js';


/** The stored images as the exporter names them: the listing of the assets folder, or the error that listing gave. */
type HeldAssets = { readonly records: AssetRecords } | { readonly failure: unknown };
type AssetRecords = Awaited<ReturnType<typeof assetRecordsOf>>;

/** The stored images of the folder now, held for the exporter, which reads them synchronously and so cannot be given a failure later. */
async function heldAssetsOf(fs: NodeArtifactFs): Promise<HeldAssets> {
  try {
    return { records: await assetRecordsOf(fs) };
  } catch (failure) {
    return { failure };
  }
}

/**
 * The images for one compile: the held listing. A listing that failed is a refusal of the compile (an `ApplyRefusal`, which the bus
 * returns as a refusal, and not as a defect in the apply), so no shot list is written without the images it names.
 */
function assetsOf(held: HeldAssets): AssetRecords {
  if ('failure' in held) {
    throw new ApplyRefusal({
      code: 'io-error',
      message: `the images of this project could not be listed (${messageOf(held.failure)}), so no export was written`,
      correctiveHint: 'make sure the project folder can be read, then compile again',
      target: 'export.compile',
    });
  }
  return held.records;
}

/** One file of the project folder by its path, or `null` when the folder does not hold it. The exporter reads a cover this way. */
async function readAssetOrNull(fs: NodeArtifactFs, path: string): Promise<Uint8Array | null> {
  try {
    return await fs.readBytes(path);
  } catch (error) {
    if (error instanceof ArtifactNotFoundError) return null;
    throw error;
  }
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The exporter a folder session gives its project: what the desktop gives its own (`exportMetadataOf`, so an EPUB compiles here for a
 * project with an identifier), the cover read from the folder's asset store, and the stored images held by the session. Every font is
 * read from `fonts/` beside the bundle, or else from its `@caotang/font-*` package; a WebP picture on the contact sheet is decoded with
 * `@jsquash/webp`, the prose figures' profiles use Node's codecs (pictures.md §4), and the six shipped citation styles are read from
 * this package (csl.md §14).
 */
function folderExporter(state: ProjectState, fs: NodeArtifactFs, exportFs: ArtifactFs, assets: () => AssetRecords): ExporterService {
  return createExporter({
    readState: () => state,
    artifacts: exportFs,
    bytes: byteArtifactsOver(exportFs),
    metadata: (current) => exportMetadataOf(current.manifest.project),
    readAsset: (path) => readAssetOrNull(fs, path),
    assets,
    loadFallbackFont: loadCjkFontInNode,
    loadBoldFallbackFont: loadCjkBoldFontInNode,
    loadEmojiFont: loadEmojiFontInNode,
    loadColourEmoji: loadColourEmojiInNode,
    loadArabicFont: loadArabicFontInNode,
    loadHebrewFont: loadHebrewFontInNode,
    loadIndicFonts: {
      devanagari: loadDevanagariFontInNode,
      bengali: loadBengaliFontInNode,
      gurmukhi: loadGurmukhiFontInNode,
      gujarati: loadGujaratiFontInNode,
      oriya: loadOriyaFontInNode,
      tamil: loadTamilFontInNode,
      telugu: loadTeluguFontInNode,
      kannada: loadKannadaFontInNode,
      malayalam: loadMalayalamFontInNode,
      sinhala: loadSinhalaFontInNode,
    },
    loadComicFont: loadComicLetteringFontInNode,
    transcodePicture: transcodePictureInNode,
    processPicture: processPictureInNode,
    readCitationStyle: citationStyleReaderInNode(),
  });
}

export interface OpenFolderOptions {
  /** The project folder. */
  readonly root: string;
  readonly voice: FolderVoice;
  /** Whether `coherence.json` may be written. Off: it is read at open, and never written. */
  readonly writeCoherence: boolean;
  /**
   * Where an export is written. `folder` (default) is the project's own `exports/`. `memory` keeps the compiled files and the compile
   * log in memory for the life of the session, so a host that must not write the folder can still run an export.
   */
  readonly exports?: 'folder' | 'memory';
  readonly now?: () => Date;
  /** Where a notice raised after the open is said (a refused write to coherence.json). */
  readonly report: (line: string) => void;
  /**
   * Makes the project when the folder holds none, and returns the manifest text it wrote. Called with the lock held, before anything is
   * read. Absent, a folder with no project is refused (`NoProjectError`). The folder is made first when it does not exist.
   */
  readonly create?: (fs: NodeArtifactFs, now: () => Date) => Promise<string>;
}

export interface OpenFolder {
  readonly root: string;
  readonly fs: NodeArtifactFs;
  readonly state: ProjectState;
  readonly registry: CommandRegistry;
  readonly exporter: ExporterService;
  /** Whether `create` made the project, rather than the folder holding one. */
  readonly created: boolean;
  /** Load notices the store raised while reading the folder: migrations, dropped fields, recovered files. */
  readonly notices: LoadNotice[];
  /** Whether the folder changed under this copy, so every write is refused. */
  readonly changed: boolean;
  readonly stopReason: StopReason | undefined;
  /** The refusal a write gets once the folder changed. `applied` is whether the change was already made in memory. */
  stoppedError(applied: boolean): FolderChangedError;
  /** Lists the stored images again, for the exporter, which reads them synchronously. */
  refreshAssets(): Promise<void>;
  /**
   * The story timeline of the project as it is now (timeline.md §3), built from the state and the `coherence.json` this
   * session holds in memory — the same `buildTimeline` the app's view and the exporter call, so every host sees identical
   * data. Read-only: builds nothing, writes nothing, logs no row.
   */
  timeline(options?: TimelineReadOptions): TimelineModel;
  /**
   * The timeline as CSV rows in the canonical logical order of timeline.md §8 (part, day, reading index; undated last per
   * part). Read-only, like {@link timeline}.
   */
  timelineCsv(options?: TimelineReadOptions): string;
  /** Writes the project folder from the current state, after any write queued before it. */
  persist(): Promise<void>;
  /**
   * Reads the folder again and takes it as this copy's: what the app that shares it (or another program) saved while this session ran.
   * The manifest text is the check that anything was saved, so a folder whose manifest this session last wrote is read no further.
   * Otherwise the documents are digested before the project is read, as at open, the state every holder of this session already has is
   * given the loaded project's own fields, and the manifest text, digests and `coherence.json` this session checks its saves against
   * become the folder's. A stopped writer reopens: the stop was "read the folder again before writing", and this is that read.
   *
   * Nothing is written, and a folder that cannot be read leaves this session exactly as it was (its next save's check stops the writes
   * in its own words). Returns whether the folder held anything this copy did not. Queued behind any save in flight, so a write that
   * already changed the folder is read back rather than overtaken.
   */
  reload(): Promise<boolean>;
  /**
   * One approved timeline batch, written as the two files it changes (timeline.md §9.2, `folder-timeline.ts`). `applied` installs the
   * batch in the session's copy and returns what the harness answered; it runs on the folder's queue, after the folder's checks and
   * with the folder's own copies in hand, and nothing is written when the batch was refused or conflicts.
   */
  applyTimeline<T>(applied: () => TimelineApplied<T>): Promise<TimelineWriteResult<T>>;
  /** Writes `coherence.json` when it changed and writes are on, on the same queue. Never throws. */
  persistCoherence(): Promise<void>;
  /** Checks the folder against what this session holds, queued like a save. A change it finds stops the writes. */
  verifyFolder(): Promise<void>;
  /** Waits for the exporter, flushes pending writes, and releases the lock. */
  close(): Promise<void>;
  /** The lock release, for an `exit` handler, which cannot await. */
  releaseLockSync(): void;
}

/**
 * What this copy last loaded or saved, which every save is checked against: the manifest text, the digest of every document and codex
 * file, and the body nodes and titles it named. A body node that has since left the tree is a document the session deleted, and a file
 * a later edit took out of the state is still named in words.
 */
interface HeldCopy {
  readonly manifest: string;
  readonly digests: Map<string, string>;
  readonly bodies: readonly string[];
  readonly titles: ReturnType<typeof projectFileTitles>;
}

/** What a refusal says the folder may lack after a timeline batch stopped part way. */
const PARTWAY = 'caotang.json and coherence.json were not both written, or the folder does not hold what was written';

export async function openFolder(options: OpenFolderOptions): Promise<OpenFolder> {
  // The dialogue checks compile Ink synchronously, so the compiler is loaded before any project is (dialogue ink-loader.ts).
  await loadInkCompiler();
  const { voice } = options;
  const now = options.now ?? (() => new Date());
  const root = resolve(options.root);
  const exists = await isDirectory(root);
  if (!exists && options.create === undefined) throw new NoProjectError(root, 'the folder does not exist', voice.noProjectHint);

  await mkdir(root, { recursive: true });
  const lock: ProjectLock = await acquireProjectLock(root, now());
  try {
    const fs = new NodeArtifactFs(root);
    let created = false;
    let manifestText = await manifestOnDisk(fs);
    if (manifestText === undefined) {
      if (options.create === undefined) throw new NoProjectError(root, 'the folder holds no caotang.json', voice.noProjectHint);
      manifestText = await options.create(fs, now);
      created = true;
    }

    // The folder's documents and codex files are digested before the project is read, so a change made while it is read is one the next
    // save sees, not one it is taken to have loaded (driftCause). Every digest retries another program's brief hold on a file (digestAt).
    const readDigest = (path: string): Promise<string | undefined> => digestAt(fs, path);
    const digestsAtOpen = await folderDigests(fs);
    const loaded = await readProject(fs, { now: now(), manifestText });
    const state = loaded.state;
    const notices: LoadNotice[] = [...loaded.notices];

    /**
     * Reads `coherence.json` (on either posture) and holds its writer. Its digest is taken first, as the folder's are, so a change made
     * while it is read is one the next save sees. A file that cannot be read has no digest and is not written, and never stops the open.
     */
    const openCoherenceHold = async (): Promise<CoherenceHold> => {
      const digestAtOpen = await digestAt(fs, COHERENCE_FILE).catch(() => undefined);
      const opened = await openCoherence(fs, state, voice);
      notices.push(...opened.notices);
      return holdCoherence({
        fs,
        state,
        opened,
        allowWrites: options.writeCoherence,
        digestAtOpen,
        digest: () => digestAt(fs, COHERENCE_FILE),
        notices,
        report: options.report,
        voice,
      });
    };
    let coherenceHold = await openCoherenceHold();
    let held: HeldCopy = { manifest: manifestText, digests: digestsAtOpen, bodies: bodyNodeIdsOf(state), titles: projectFileTitles(state) };

    // The stored images for the shot list and the prompt pack, listed again before each confirmed call is checked (refreshAssets). A
    // folder that cannot be listed is held as the error it gave: a compile that needs the images raises it, and a reader is not refused.
    let assetRecords = await heldAssetsOf(fs);
    const exportFs: ArtifactFs = options.exports === 'memory' ? new MemoryArtifactFs() : fs;
    const exporter = folderExporter(state, fs, exportFs, () => assetsOf(assetRecords));
    await exporter.ready();

    const registry = createProjectCommandRegistry({ exporter: exporter.commandPort() });

    let writer: WriterState = { kind: 'open' };
    const queue = createSerialQueue();

    const errorOf = (applied: boolean): FolderChangedError =>
      new FolderChangedError(
        root,
        state.manifest.project.name,
        applied,
        'cause' in writer ? writer.cause : undefined,
        applied && writer.kind === 'saved-drift',
        voice,
        writer.kind === 'partial' ? PARTWAY : undefined,
      );

    /** Stops the writes: every later one is refused, until the host reads the folder again. */
    const markChanged = (cause: string, wasSaved = false): void => {
      writer = writerStopMachine.step(writer, { type: 'drift', cause, saved: wasSaved });
    };

    const stopWith = (cause: string, wasSaved = false): never => {
      markChanged(cause, wasSaved);
      throw errorOf(true);
    };

    /**
     * What the folder holds now against what this session holds, in the words a refusal gives, or `undefined` when they agree: the
     * `caotang.json` text first, then every document and codex file's digest. Nothing is written or changed here.
     */
    const driftCause = async (): Promise<string | undefined> => {
      if ((await manifestOnDisk(fs)) !== held.manifest) return 'changed or removed caotang.json';
      const drift = driftOf(held.digests, await folderDigests(fs));
      return hasDrift(drift) ? changesInWords(drift, state, held.titles, voice.holder) : undefined;
    };

    // `into` is the report of a caller that has more than one file to write: a save that stops part way leaves it holding what it
    // did write, which is what a two-file write reports as `partial` (folder-timeline.ts).
    const saveProjectOnce = async (into?: WriteReport): Promise<WriteReport> => {
      if (writer.kind !== 'open') throw errorOf(true);
      const cause = await driftCause();
      if (cause !== undefined) stopWith(cause);
      const stamp = now();
      const text = manifestTextAt(state, stamp);
      // Only a document this session deleted is removed from docs/ (project-format §3, the folder-save rule). A file another program put
      // there is kept, and so is every document the copy still names.
      const present = new Set(bodyNodeIdsOf(state));
      const deleted = held.bodies.filter((id) => !present.has(id));
      const report: WriteReport = into ?? { written: [], rotated: [], dropped: [], pruned: [] };
      try {
        // Each file is checked against the digest held for it just before it is written or removed, so a change made after the check above
        // is not overwritten either.
        await writeProject(fs, state, { now: stamp, pruneDocumentIds: deleted, expectedDigests: held.digests, readDigest, report });
      } catch (error) {
        // A write that failed part way has already changed some files, and may have written the manifest. The copy keeps the digests of the
        // files that write named, and of no other, so the next save does not take this host's own partial write for another program's
        // change, but still sees a change another program made to a file the write did not touch. The deletions are kept until a save completes.
        held = { ...held, digests: await digestsAfterWrite(fs, held.digests, report, readDigest) };
        if ((await manifestOnDisk(fs)) === text) held = { ...held, manifest: text };
        if (error instanceof FolderDriftError) {
          // Another program changed a file after the check above and before this write reached it, so the write stopped before that file.
          stopWith(joinWords(error.paths.map((path) => `changed ${projectFileLabel(path, projectFileTitles(state), held.titles, voice.holder)}`)));
        }
        throw error;
      }
      held = { ...held, manifest: text };
      held = { ...held, digests: await digestsAfterWrite(fs, held.digests, report, readDigest), bodies: [...present], titles: projectFileTitles(state) };
      if ((await manifestOnDisk(fs)) !== text) stopWith(`changed caotang.json after ${voice.holder} saved it`, true);
      return report;
    };

    return {
      root,
      fs,
      state,
      registry,
      exporter,
      created,
      notices,
      get changed() {
        return writer.kind !== 'open';
      },
      get stopReason() {
        return writer.kind === 'open' ? undefined : writer;
      },
      stoppedError: errorOf,
      async refreshAssets() {
        assetRecords = await heldAssetsOf(fs);
      },
      timeline: (options) => timelineModelOf(state, options),
      timelineCsv: (options) => timelineCsvOf(state, options),
      persist: () =>
        queue.run(async () => {
          await saveProjectOnce();
        }),
      // coherence.json is saved on the same queue as the project and never overlaps a project save, but it is outside driftCause: a
      // findings write by the app must not stop manuscript writes, and a manuscript change does not stop this one.
      persistCoherence: () => queue.run(coherenceHold.save),
      applyTimeline: (applied) =>
        queue.run(() =>
          writeTimelineBatch(
            {
              fs,
              state,
              voice,
              coherence: () => coherenceHold,
              stopped: () => (writer.kind === 'open' ? undefined : errorOf(true)),
              driftCause,
              markChanged: (cause) => markChanged(cause),
              stopWith: (cause) => stopWith(cause),
              saveProject: saveProjectOnce,
              stopPartway: (recovery) => {
                // A stop already recorded (another program's change) keeps its own words.
                writer = writerStopMachine.step(writer, { type: 'partial', recovery });
              },
            },
            applied,
          ),
        ),
      // The check a confirmed write runs before the host is asked: queued like a save, so it never reads a file a save in flight is
      // still writing, and a change it finds stops the writes exactly as a save's check would.
      verifyFolder: () =>
        queue.run(async () => {
          if (writer.kind !== 'open') return;
          const cause = await driftCause();
          if (cause !== undefined) markChanged(cause);
        }),
      reload: () =>
        queue.run(async (): Promise<boolean> => {
          // A save this host coordinated with rewrites caotang.json whatever else it changes (`writeProject` stamps
          // `project.modifiedAt`), so the manifest text this copy last wrote is the whole check that there is anything to read again.
          const text = await manifestOnDisk(fs);
          if (text === undefined) return false;
          if (text === held.manifest && writer.kind === 'open') return false;
          let digests: Map<string, string>;
          let reloaded: Awaited<ReturnType<typeof readProject>>;
          try {
            digests = await folderDigests(fs);
            reloaded = await readProject(fs, { now: now(), manifestText: text });
          } catch (error) {
            options.report(
              `${voice.program}: notice: the project could not be read again after it was saved elsewhere (${errorNameOf(error)}), ` +
                `so this copy is unchanged and its next write is refused, naming the file that changed. ${voice.reload}`,
            );
            return false;
          }
          // Every holder of this session — the harness, the exporter, the tools — already has this state object, so the folder's project
          // is written into it rather than put in place of it.
          Object.assign(state, reloaded.state);
          held = { manifest: text, digests, bodies: bodyNodeIdsOf(state), titles: projectFileTitles(state) };
          writer = writerStopMachine.step(writer, { type: 'reload' });
          notices.push(...reloaded.notices);
          coherenceHold = await openCoherenceHold();
          assetRecords = await heldAssetsOf(fs);
          return true;
        }),
      async close() {
        await exporter.idle();
        await queue.idle();
        await lock.release();
      },
      releaseLockSync() {
        lock.releaseSync();
      },
    };
  } catch (error) {
    await lock.release();
    throw error;
  }
}

/**
 * One approved timeline batch, written as the two files it changes: `caotang.json` (a move) and `coherence.json` (a scene's
 * declaration) — timeline.md §9.2, T12. The folder session (`folder.ts`) runs it on its write queue; the pure rules it applies are
 * `timeline-persistence.ts`'s.
 *
 * The batch is installed in the session's copy by `applied`, between a snapshot of the declarations and tree places it may change
 * and the comparison that follows, so nothing awaits while the before-image is live. Everything before that is a read: the save's
 * own drift check (the manifest and every document and codex file), `coherence.json` as the folder holds it now, and the batch's
 * own before-image against that file.
 *
 * **The merge is per scene, and a clash refuses.** `coherence.json` holds declarations the desktop app edits too, and it is outside
 * the drift check, so its disk copy is what this write starts from (`CoherenceHold.mergeInto` keeps this host's own unsaved
 * findings on top). The batch's changed fields then go over exactly the scenes it touched (`declarationsWritten`), and every other
 * scene's declaration, every finding and dismissal, every world rule and the review state stay the app's. Two values for one field
 * is the one thing a merge cannot settle, so it is a conflict: the batch is taken back out of the session's copy and nothing is
 * written. A move cannot be merged at all — the manifest is one JSON document — and the save's digest check already stops on any
 * change to it.
 *
 * **`persisted` is only said about what the folder holds now.** Both files are read again after the write and the batch's scenes
 * and moves compared with what was meant; a save that stopped part way, or a file another program rewrote under it, is `partial`
 * and says which files it reached.
 */

import type { CommandError } from '@caotang/bus';
import { COHERENCE_FILE, loadCoherence, reconcileCoherence, saveCoherence, type CoherenceFile, type LoadResult, type SceneMeta } from '@caotang/coherence';
import { asManifest, joinWords, MANIFEST_FILE, type ProjectState, type WriteReport } from '@caotang/store';

import type { CoherenceHold } from './coherence-file.js';
import { errorNameOf, manifestOnDisk, type FolderChangedError } from './folder-files.js';
import type { NodeArtifactFs } from './node-fs.js';
import { coherenceFileOf } from './timeline.js';
import {
  declarationChanges,
  declarationClashes,
  declarationsWritten,
  entryNamesOf,
  FIELD_WORDS,
  movedSince,
  placesOf,
  readbackOf,
  takeBack,
  titlesOf,
  type SceneClash,
  type TimelineApplied,
  type TimelineFile,
  type TimelineReadback,
  type TimelineWriteResult,
} from './timeline-persistence.js';
import type { FolderVoice } from './voice.js';

/** What a batch needs of the folder session: its copies, its checks, its save and its stop. */
export interface BatchFolder {
  readonly fs: NodeArtifactFs;
  readonly state: ProjectState;
  readonly voice: FolderVoice;
  /** The writer of `coherence.json` as it stands now. */
  coherence(): CoherenceHold;
  /** The refusal every write gets once the writer stopped, or `undefined` while it is open. */
  stopped(): FolderChangedError | undefined;
  /** What the folder holds that this session does not, in words, or `undefined` when they agree. */
  driftCause(): Promise<string | undefined>;
  /** Stops the writes for another program's change. */
  markChanged(cause: string): void;
  /** Stops the writes and throws, as a save that found a change does. */
  stopWith(cause: string): never;
  /** One save of the project; a save that stops part way leaves `into` holding what it did write. */
  saveProject(into: WriteReport): Promise<WriteReport>;
  /** Stops the writes for a batch that was only partly saved. */
  stopPartway(recovery: string): void;
}

const emptyReadback = (): TimelineReadback => ({ scenes: [], moved: [] });

/** A refusal of the batch, in the shape every conflict carries. */
function refusal(code: CommandError['code'], message: string, correctiveHint: string, details?: CommandError['details']): CommandError {
  return { code, message, correctiveHint, target: 'ops', ...(details === undefined ? {} : { details }) };
}

const notWritten = (why: string): string => `the timeline batch was not written: ${why}. Nothing was written.`;

/** What the folder holds now for the batch's scenes and moves, or nothing when a file cannot be read (which the compare reads as a disagreement). */
async function readBack(fs: NodeArtifactFs, scenes: readonly string[], moved: readonly string[]): Promise<TimelineReadback> {
  try {
    const text = await manifestOnDisk(fs);
    if (text === undefined) return emptyReadback();
    const manifest = asManifest(JSON.parse(text) as Record<string, unknown>);
    const file = await loadCoherence(fs, { readOnly: true });
    return readbackOf(manifest, file.file, scenes, moved);
  } catch {
    return emptyReadback();
  }
}

export async function writeTimelineBatch<T>(folder: BatchFolder, applied: () => TimelineApplied<T>): Promise<TimelineWriteResult<T>> {
  const { fs, state, voice } = folder;
  const conflict = (error: CommandError, scenes: readonly SceneClash[] = []): TimelineWriteResult<T> => ({ status: 'conflict', conflict: { error, scenes } });

  const stopped = folder.stopped();
  if (stopped !== undefined) return conflict(refusal('io-error', `${stopped.message} Nothing was written.`, voice.reload));
  const cause = await folder.driftCause();
  if (cause !== undefined) {
    folder.markChanged(cause);
    return conflict(refusal('io-error', notWritten(`the project folder changed since ${voice.holder} read it, because another program ${cause}`), voice.reload));
  }
  let reread: LoadResult;
  try {
    reread = await loadCoherence(fs, { readOnly: true });
  } catch (error) {
    return conflict(refusal('io-error', notWritten(`${COHERENCE_FILE} could not be read (${errorNameOf(error)})`), voice.reload));
  }
  if (reread.status === 'read-only' || reread.status === 'recovered') {
    const why = reread.status === 'read-only' ? 'was written by a newer Caotang' : 'cannot be read';
    return conflict(
      refusal('revision-conflict', notWritten(`${COHERENCE_FILE} ${why}, so this batch's declarations could not be merged with it`), 'open the project in the Caotang app and read the timeline again'),
    );
  }
  const disk = reconcileCoherence(reread.file, state).file;
  // The file this write starts from: the folder's own coherence.json, with this host's unsaved findings delta on top of it.
  const base = folder.coherence().mergeInto(disk);
  const heldMeta = structuredClone(coherenceFileOf(state).sceneMeta);
  const heldPlaces = placesOf(state.manifest.tree);

  const result = applied();
  if (!result.installed) return { status: 'refused', outcome: result.outcome };

  const mine = state.coherence as CoherenceFile;
  const mineMeta = (mine.sceneMeta ?? {}) as Record<string, SceneMeta>;
  const declarations = declarationChanges(heldMeta, mineMeta);
  const moves = movedSince(heldPlaces, state.manifest.tree);
  const clashes = declarationClashes(heldMeta, mineMeta, disk.sceneMeta ?? {}, titlesOf(state.manifest), entryNamesOf(state.manifest));
  if (clashes.length > 0) {
    // Nothing is written, so the session's copy must not hold the batch either.
    takeBack(mine.sceneMeta, state.manifest.tree, heldMeta, heldPlaces, declarations, moves);
    const named = clashes.map((clash) => `‘${clash.title}’ (its ${FIELD_WORDS[clash.field]} was ${clash.expected}, and is now ${clash.current})`);
    return conflict(
      refusal(
        'revision-conflict',
        `the timeline batch was not written: another program changed ${joinWords(named)} while the change was being confirmed, so this batch would have overwritten it. Nothing was written, and the change is not in ${voice.holder}'s copy either.`,
        'read the timeline again and propose the change from the values it shows now',
        { scenes: clashes },
      ),
      clashes,
    );
  }

  const files: TimelineFile[] = [];
  // A batch whose ops change nothing the project holds writes no file: a re-applied plan neither adds a row nor captures an undo.
  if (declarations.length === 0 && moves.length === 0) return { status: 'persisted', outcome: result.outcome, readback: emptyReadback(), files };

  /** A batch that stopped part way: what the folder holds now, and no later write by any caller until the folder is read again. */
  const partial = async (written: TimelineFile[], unwritten: TimelineFile[], recovery: string, readback?: TimelineReadback): Promise<TimelineWriteResult<T>> => {
    const held = readback ?? (await readBack(fs, declarations, moves));
    folder.stopPartway(recovery);
    return { status: 'partial', outcome: result.outcome, written, unwritten, readback: held, recovery };
  };

  const writtenFile = declarationsWritten(base, mine, declarations, heldMeta);
  const report: WriteReport = { written: [], rotated: [], dropped: [], pruned: [] };
  try {
    // Only a move changes the manifest. A declaration-only batch writes coherence.json alone: rewriting caotang.json for it would
    // make an open desktop session take the folder as changed by another program. The drift check still runs.
    if (moves.length > 0) await folder.saveProject(report);
    else {
      const changed = await folder.driftCause();
      if (changed !== undefined) folder.stopWith(changed);
    }
  } catch (error) {
    const reached: TimelineFile[] = report.written.includes(MANIFEST_FILE) ? ['caotang.json'] : [];
    return partial(
      reached,
      reached.length === 0 && moves.length > 0 ? ['caotang.json', 'coherence.json'] : ['coherence.json'],
      `The timeline batch was only partly saved, and ${errorNameOf(error)} stopped it. The scene declarations are not on disk, and ${voice.holder} writes nothing more until the project is opened again; read the timeline again before proposing the change.`,
    );
  }
  if (moves.length > 0) files.push('caotang.json');
  try {
    await saveCoherence(fs, reread, writtenFile);
  } catch (error) {
    return partial(
      files,
      ['coherence.json'],
      `${files.length === 0 ? 'The scene declarations are not on disk' : 'The moves are on disk and the scene declarations are not'}: ${COHERENCE_FILE} could not be written (${errorNameOf(error)}). ${voice.holder} writes nothing more until the project is opened again; read the timeline again, then propose only what the folder does not hold.`,
    );
  }
  state.coherence = writtenFile;
  files.push('coherence.json');

  const readback = await readBack(fs, declarations, moves);
  const meant = readbackOf(state.manifest, writtenFile, declarations, moves);
  if (JSON.stringify(readback) !== JSON.stringify(meant)) {
    return partial(
      files,
      [],
      `Both files were written, and the folder does not hold what was written: another program may have changed them. ${voice.holder} writes nothing more until the project is opened again; read the timeline again and propose the change from what it shows.`,
      readback,
    );
  }
  return { status: 'persisted', outcome: result.outcome, readback, files };
}

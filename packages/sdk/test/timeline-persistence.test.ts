/**
 * The timeline batch's two-file save — [timeline.md §9.2](../../../docs/architecture/timeline.md), T12.
 *
 * A `timeline.edit` batch changes a scene's declaration in `coherence.json` and, for a move, the tree in `caotang.json`. The folder
 * writes them one after the other, with the app's own copy of `coherence.json` merged per scene, and answers with a typed outcome whose
 * `persisted` carries a read-back of what the disk holds. These tests drive the real harness — the tool's own `expect` values, the bus's
 * projection, the store's apply — through the folder's queue, and assert the four outcomes against the files themselves.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { serializeCoherenceFile, emptyCoherenceFile, type CoherenceFile, type Finding, type SceneMeta } from '@caotang/coherence';
import { createProductHarness, type Harness, type ToolOutcome } from '@caotang/harness';
import { readProject } from '@caotang/store';
import { afterEach, describe, expect, it } from 'vitest';

import { FolderChangedError, MCP_VOICE, NodeArtifactFs, openFolder, type OpenFolder, type TimelineWriteResult } from '../src/folder-api.js';
import { declarationsWritten } from '../src/timeline-persistence.js';
import { folderBytes, OPENED, seedProject, CHAPTER_ONE, CHAPTER_TWO, ELENA as ENTRY, LANDING, STORM, removeDir, tempDir } from './fixture.js';

type Result = TimelineWriteResult<ToolOutcome>;

/** The finding and the rule the app's own scan left: neither is a timeline batch's to change. */
function finding(id: string, docIds: readonly string[]): Finding {
  const now = OPENED.toISOString();
  return {
    id,
    runId: 'r_AAAAAAAAAA',
    class: 'deterministic',
    checkId: 'timeline.overlap',
    type: 'overlap',
    severity: 'warning',
    status: 'dismissed',
    dismissedReason: 'the two scenes are a dream sequence',
    factGroup: `timeline.overlap|${id}`,
    evidence: docIds.map((docId) => ({ docId, quote: '', from: 0, to: 0 })),
    createdAt: now,
    updatedAt: now,
    message: id,
  } as Finding;
}

/** The coherence.json the app left in the folder: two dated scenes, a dismissal, a world rule and review state, with `sceneMeta` over them. */
function appFile(sceneMeta: Record<string, SceneMeta> = {}): CoherenceFile {
  const stamp = OPENED.toISOString();
  return {
    ...emptyCoherenceFile(),
    sceneMeta: { [LANDING]: { dayOffset: 3, durationDays: 1 }, [STORM]: { dayOffset: 4, pov: ENTRY }, ...sceneMeta },
    findings: [finding('f_AAAAAAAAAA', [LANDING, STORM])],
    worldRules: [{ id: 'w_AAAAAAAAAA', text: 'The lighthouse has no keeper in winter.', origin: 'manual', verified: true, createdAt: stamp, updatedAt: stamp }],
    reviewState: { [LANDING]: { lastReviewedRevision: 4, lastReviewedAt: stamp } },
  };
}

interface Opened {
  readonly folder: OpenFolder;
  readonly harness: Harness;
  readonly root: string;
}

const made: Opened[] = [];

afterEach(async () => {
  for (const project of made.splice(0)) {
    await project.folder.close();
    removeDir(project.root);
  }
});

/** A project folder with the app's coherence.json in it, open through the SDK's own folder session. */
async function opened(label: string, file: CoherenceFile = appFile()): Promise<Opened> {
  const root = tempDir(`sdk-timeline-${label}`);
  await seedProject(root);
  writeFileSync(join(root, 'coherence.json'), serializeCoherenceFile(file));
  const folder = await openFolder({ root, voice: MCP_VOICE, writeCoherence: true, report: () => {} });
  const harness = createProductHarness({ state: folder.state, registry: folder.registry, externalWrites: true, ports: 'external' });
  const project = { folder, harness, root };
  made.push(project);
  return project;
}

/** The app saves its coherence.json again while the host's dialog is open, with `sceneMeta` over its declarations. */
function appSaves(project: Opened, sceneMeta: Record<string, SceneMeta>): void {
  writeFileSync(join(project.root, 'coherence.json'), serializeCoherenceFile(appFile(sceneMeta)));
}

/** One approved `timeline.edit` through the folder's queue, as the MCP server runs it. */
function applyEdit(opened: Opened, params: Record<string, unknown>, callId = 'c_1'): Promise<Result> {
  return opened.folder.applyTimeline((): { installed: boolean; outcome: ToolOutcome } => {
    const outcome = opened.harness.call({ name: 'timeline.edit', callId, params }, { turnId: `t_${callId}`, permission: { confirmed: true } });
    return { installed: outcome.ok, outcome };
  });
}

/** A batch that sets The Landing's day (and nothing else). */
const setDay = (dayOffset: number): Record<string, unknown> => ({ ops: [{ op: 'meta', nodeId: LANDING, patch: { dayOffset } }] });

/** A batch that moves The Landing into Chapter 2 and sets its day. */
const MOVE_AND_DECLARE = {
  ops: [
    { op: 'move', nodeId: LANDING, newParentId: CHAPTER_TWO, index: 0 },
    { op: 'meta', nodeId: LANDING, patch: { dayOffset: 12 } },
  ],
};

function expectStatus<S extends Result['status']>(result: Result, status: S): asserts result is Extract<Result, { status: S }> {
  expect(result.status).toBe(status);
  if (result.status !== status) throw new Error(`the batch was ${result.status}, not ${status}`);
}

/** `coherence.json` as the folder holds it. */
function onDisk(root: string): CoherenceFile {
  return JSON.parse(readFileSync(join(root, 'coherence.json'), 'utf8')) as CoherenceFile;
}

/** The parent of The Landing in the manifest's tree as the folder holds it. */
async function landingParentOnDisk(root: string): Promise<string | null | undefined> {
  const { state } = await readProject(new NodeArtifactFs(root), { now: OPENED });
  return state.manifest.tree.find((node) => node.id === LANDING)?.parentId;
}

/** Routes every write of the folder's port through `write`, which gets the port's own; returns the undo. */
function interceptWrites(project: Opened, write: (path: string, text: string, own: (path: string, text: string) => Promise<void>) => Promise<void>): () => void {
  const fs = project.folder.fs;
  const own = fs.writeAtomic.bind(fs);
  fs.writeAtomic = (path: string, text: string) => write(path, text, own);
  return () => {
    fs.writeAtomic = own;
  };
}

/** Fails every write of `failing` with ENOSPC. */
function diskFullFor(project: Opened, failing: string, message: string): () => void {
  return interceptWrites(project, async (path, text, own) => {
    if (path === failing) throw Object.assign(new Error(message), { code: 'ENOSPC' });
    return own(path, text);
  });
}

/** After a partial batch every later write is refused and none reaches the folder, whatever caller asks for it. */
async function expectWritesStopped(project: Opened): Promise<void> {
  const held = folderBytes(project.root);
  expect(project.folder.changed).toBe(true);
  await expect(project.folder.persist()).rejects.toBeInstanceOf(FolderChangedError);
  const next = await applyEdit(project, { ops: [{ op: 'meta', nodeId: STORM, patch: { dayOffset: 40 } }] }, 'c_2');
  expectStatus(next, 'conflict');
  expect(next.conflict.error.message).toContain('Nothing was written.');
  expect(folderBytes(project.root)).toEqual(held);
}

describe('a timeline batch written as its two files (timeline.md §9.2)', () => {
  it('persists a scene declaration and reads it back from the folder', async () => {
    const project = await opened('persist');
    const result = await applyEdit(project, {
      ops: [{ op: 'meta', nodeId: LANDING, patch: { dayOffset: 21, durationDays: 2, pov: 'Elena' } }],
      label: 'Move the landing',
    });
    expectStatus(result, 'persisted');
    expect(result.files).toEqual(['coherence.json']);
    // The read-back is the folder's own file, not what the batch meant: the day, the duration, the resolved point of view and the
    // effective part, by the scene's title.
    expect(result.readback).toEqual({
      scenes: [{ nodeId: LANDING, title: 'The Landing', dayOffset: 21, durationDays: 2, timelineMode: 'linear', pov: ENTRY, storyPart: 'main' }],
      moved: [],
    });
    expect(onDisk(project.root).sceneMeta[LANDING]).toMatchObject({ dayOffset: 21, durationDays: 2, pov: ENTRY });
  });

  // PawCommit (#322, 638c78eb): a declaration-only batch must leave caotang.json byte for byte, or an open desktop session takes the
  // folder as changed by another program and stops saving; a change another program made to the folder is still refused.
  it('leaves caotang.json untouched for a declaration-only batch, and still refuses one over a changed folder', async () => {
    const project = await opened('declaration-only');
    const manifestBefore = folderBytes(project.root)['caotang.json'];
    const result = await applyEdit(project, setDay(21));
    expectStatus(result, 'persisted');
    expect(result.files).toEqual(['coherence.json']);
    expect(folderBytes(project.root)['caotang.json']).toBe(manifestBefore);
    expect(onDisk(project.root).sceneMeta[LANDING]?.dayOffset).toBe(21);

    // Another program rewrites the manifest: the next declaration-only batch writes nothing and says so.
    writeFileSync(join(project.root, 'caotang.json'), readFileSync(join(project.root, 'caotang.json'), 'utf8').replace('"The Landing"', '"The Landing (theirs)"'));
    const held = folderBytes(project.root);
    const next = await applyEdit(project, setDay(22), 'c_2');
    expect(next.status).not.toBe('persisted');
    expect(folderBytes(project.root)).toEqual(held);
  });

  it('keeps what the app declared elsewhere: other scenes, dismissals, world rules and review state', async () => {
    const project = await opened('merge');
    expect((await applyEdit(project, setDay(30))).status).toBe('persisted');
    const file = onDisk(project.root);
    expect(file.sceneMeta[LANDING]?.dayOffset).toBe(30);
    // The scene the batch did not touch is the app's still, and so is everything a batch never writes.
    expect(file.sceneMeta[STORM]).toEqual({ dayOffset: 4, pov: ENTRY });
    expect(file.findings.map((entry) => [entry.id, entry.status])).toEqual([['f_AAAAAAAAAA', 'dismissed']]);
    expect(file.worldRules.map((rule) => rule.id)).toEqual(['w_AAAAAAAAAA']);
    expect(file.reviewState[LANDING]?.lastReviewedRevision).toBe(4);
  });

  it('refuses when the app changed the same scene while the batch was being confirmed, names it, and takes the batch back out', async () => {
    const project = await opened('conflict');
    const before = folderBytes(project.root);
    // The batch's own `expect` was read from this host's copy before the app's save, so writing its value would overwrite the app's.
    appSaves(project, { [LANDING]: { dayOffset: 5, durationDays: 1 } });
    const racedBytes = folderBytes(project.root);
    const result = await applyEdit(project, setDay(21));
    expectStatus(result, 'conflict');
    expect(result.conflict.scenes).toEqual([
      { nodeId: LANDING, title: 'The Landing', field: 'dayOffset', expected: 'day 3', current: 'day 5' },
    ]);
    expect(result.conflict.error.code).toBe('revision-conflict');
    expect(result.conflict.error.message).toContain('‘The Landing’');
    expect(result.conflict.error.message).toContain('day 3');
    expect(result.conflict.error.message).toContain('day 5');
    // Nothing was written — not the coherence file, and not the manifest the save always rewrites.
    expect(folderBytes(project.root)).toEqual(racedBytes);
    // And the session's copy holds the app's value again, not the batch's: the next read is the folder's.
    expect(project.folder.state.coherence?.sceneMeta[LANDING]?.dayOffset).toBe(3);
    expect(before[`docs/${LANDING}.md`]).toBe(racedBytes[`docs/${LANDING}.md`]);
  });

  it('merges a disjoint app edit instead of refusing: the day it writes and the point of view it did not', async () => {
    const project = await opened('disjoint');
    appSaves(project, { [STORM]: { dayOffset: 4, timelineMode: 'flashback' } });
    expect((await applyEdit(project, setDay(30))).status).toBe('persisted');
    const file = onDisk(project.root);
    expect(file.sceneMeta[LANDING]?.dayOffset).toBe(30);
    expect(file.sceneMeta[STORM]).toEqual({ dayOffset: 4, timelineMode: 'flashback' });
  });

  it('writes a move to caotang.json, a declaration to coherence.json, and reports both files', async () => {
    const project = await opened('move');
    const result = await applyEdit(project, MOVE_AND_DECLARE);
    expectStatus(result, 'persisted');
    expect(result.files).toEqual(['caotang.json', 'coherence.json']);
    expect(result.readback.moved).toEqual([{ nodeId: LANDING, title: 'The Landing', parentId: CHAPTER_TWO, parentTitle: 'Chapter 2', index: 0 }]);
    expect(await landingParentOnDisk(project.root)).toBe(CHAPTER_TWO);
    expect(onDisk(project.root).sceneMeta[LANDING]?.dayOffset).toBe(12);
  });

  it('says partial, never persisted, when coherence.json cannot be written after the manifest was', async () => {
    const project = await opened('partial-coherence');
    const restore = diskFullFor(project, 'coherence.json', 'the disk is full');
    const result = await applyEdit(project, MOVE_AND_DECLARE);
    expectStatus(result, 'partial');
    expect(result.written).toEqual(['caotang.json']);
    expect(result.unwritten).toEqual(['coherence.json']);
    expect(result.recovery).toContain('coherence.json could not be written (ENOSPC)');
    // The move is on disk and the declaration is not: the answer says exactly that, and the read-back is what the folder holds now.
    expect(await landingParentOnDisk(project.root)).toBe(CHAPTER_TWO);
    expect(onDisk(project.root).sceneMeta[LANDING]?.dayOffset).toBe(3);
    expect(result.readback.moved.map((move) => move.parentId)).toEqual([CHAPTER_TWO]);
    restore();
    await expectWritesStopped(project);
  });

  it('says partial when caotang.json stops part way, and names both files as unwritten', async () => {
    const project = await opened('partial-manifest');
    const restore = diskFullFor(project, 'caotang.json', 'no space');
    const result = await applyEdit(project, MOVE_AND_DECLARE);
    expectStatus(result, 'partial');
    expect(result.written).toEqual([]);
    expect(result.unwritten).toEqual(['caotang.json', 'coherence.json']);
    expect(onDisk(project.root).sceneMeta[LANDING]?.dayOffset).toBe(3);
    restore();
    await expectWritesStopped(project);
  });

  it('says partial and stops every later write when the folder does not hold what was written', async () => {
    const project = await opened('partial-readback');
    const restore = interceptWrites(project, (path, text, own) => own(path, path === 'coherence.json' ? text.replace('"dayOffset": 12', '"dayOffset": 99') : text));
    const result = await applyEdit(project, setDay(12));
    expectStatus(result, 'partial');
    expect(result.written).toEqual(['coherence.json']);
    expect(result.unwritten).toEqual([]);
    expect(result.readback.scenes[0]?.dayOffset).toBe(99);
    restore();
    await expectWritesStopped(project);
  });

  it('writes nothing for a batch the harness refused, and says so with the bus’s own words', async () => {
    const project = await opened('refused');
    const before = folderBytes(project.root);
    const result = await applyEdit(project, { ops: [{ op: 'move', nodeId: LANDING, newParentId: STORM, index: 0 }] });
    expectStatus(result, 'refused');
    expect(result.outcome.ok).toBe(false);
    expect(folderBytes(project.root)).toEqual(before);
  });

  it('writes no file for a batch that changes nothing the project holds', async () => {
    const project = await opened('noop');
    const before = folderBytes(project.root);
    const result = await applyEdit(project, setDay(3));
    expectStatus(result, 'persisted');
    expect(result.files).toEqual([]);
    expect(result.readback).toEqual({ scenes: [], moved: [] });
    expect(folderBytes(project.root)).toEqual(before);
  });

  it('persists a batch that only marks a scene as the main story, and one that only clears the mark', async () => {
    // Chapter 1 is a prologue folder, so the landing inherits the prologue until the batch marks it.
    const project = await opened('main-story', appFile({ [CHAPTER_ONE]: { storyPart: 'prologue' } }));
    const marked = await applyEdit(project, { ops: [{ op: 'meta', nodeId: LANDING, patch: { mainStory: true } }] });
    expectStatus(marked, 'persisted');
    expect(marked.files).toEqual(['coherence.json']);
    expect(marked.readback.scenes).toEqual([
      { nodeId: LANDING, title: 'The Landing', dayOffset: 3, durationDays: 1, timelineMode: 'linear', pov: null, storyPart: 'main' },
    ]);
    expect(onDisk(project.root).sceneMeta[LANDING]).toEqual({ dayOffset: 3, durationDays: 1, mainStory: true });

    const cleared = await applyEdit(project, { ops: [{ op: 'meta', nodeId: LANDING, patch: { clear: ['mainStory'] } }] }, 'c_2');
    expectStatus(cleared, 'persisted');
    expect(cleared.files).toEqual(['coherence.json']);
    expect(cleared.readback.scenes[0]?.storyPart).toBe('prologue');
    expect(onDisk(project.root).sceneMeta[LANDING]).toEqual({ dayOffset: 3, durationDays: 1 });
  });

  it('refuses when the app marked the same scene as the main story while the batch was being confirmed', async () => {
    const project = await opened('main-story-clash');
    appSaves(project, { [LANDING]: { dayOffset: 3, durationDays: 1, mainStory: true } });
    const racedBytes = folderBytes(project.root);
    const result = await applyEdit(project, { ops: [{ op: 'meta', nodeId: LANDING, patch: { storyPart: 'epilogue' } }] });
    expectStatus(result, 'conflict');
    expect(result.conflict.scenes).toContainEqual({
      nodeId: LANDING,
      title: 'The Landing',
      field: 'mainStory',
      expected: 'not marked',
      current: 'marked as the main story',
    });
    expect(result.conflict.error.message).toContain('main-story mark');
    expect(folderBytes(project.root)).toEqual(racedBytes);
  });

  it('keeps a field the app changed on the same scene when the batch changed another one', async () => {
    const project = await opened('same-scene');
    // The app gives the landing a point of view and clears its duration while the batch only moves its day.
    appSaves(project, { [LANDING]: { dayOffset: 3, pov: ENTRY } });
    const result = await applyEdit(project, setDay(30));
    expectStatus(result, 'persisted');
    expect(onDisk(project.root).sceneMeta[LANDING]).toEqual({ dayOffset: 30, pov: ENTRY });
    expect(result.readback.scenes).toEqual([
      { nodeId: LANDING, title: 'The Landing', dayOffset: 30, durationDays: null, timelineMode: 'linear', pov: ENTRY, storyPart: 'main' },
    ]);
  });
});

describe('declarationsWritten: only the fields a batch changed reach the disk record', () => {
  const held: Record<string, SceneMeta> = { [LANDING]: { dayOffset: 3, durationDays: 1, threads: [] } as SceneMeta };
  const file = (sceneMeta: Record<string, SceneMeta>): CoherenceFile => ({ ...emptyCoherenceFile(), sceneMeta });

  it('writes the changed field over the disk record and keeps every other field the folder holds', () => {
    const disk = file({ [LANDING]: { dayOffset: 3, pov: ENTRY, expectedPresent: [ENTRY] } });
    const mine = file({ [LANDING]: { dayOffset: 9, durationDays: 1 } });
    expect(declarationsWritten(disk, mine, [LANDING], held).sceneMeta[LANDING]).toEqual({ dayOffset: 9, pov: ENTRY, expectedPresent: [ENTRY] });
  });

  it('writes a clear as a removed field, and drops a record left empty', () => {
    expect(declarationsWritten(file({ [LANDING]: { dayOffset: 3 } }), file({}), [LANDING], { [LANDING]: { dayOffset: 3 } }).sceneMeta[LANDING]).toBeUndefined();
  });

  it('never leaves a main-story mark beside a story part the batch declared, nor the reverse', () => {
    const declared = declarationsWritten(file({ [LANDING]: { mainStory: true, pov: ENTRY } }), file({ [LANDING]: { storyPart: 'epilogue' } }), [LANDING], {});
    expect(declared.sceneMeta[LANDING]).toEqual({ storyPart: 'epilogue', pov: ENTRY });
    const marked = declarationsWritten(file({ [LANDING]: { storyPart: 'prologue' } }), file({ [LANDING]: { mainStory: true } }), [LANDING], {});
    expect(marked.sceneMeta[LANDING]).toEqual({ mainStory: true });
  });
});

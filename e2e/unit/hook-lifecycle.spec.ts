import { expect } from '@playwright/test';
import type { ProjectHook } from '../../packages/bus/src/index.js';
import { ZIP_ENGINE, type RuntimeStore } from '../../packages/store/src/index.js';
import { exportBundle, hookNotice, saveFolder } from '../../apps/desktop/src/app/lifecycle.js';
import { IDS, project, sessionOver, test } from './fixtures.js';
import { filesIn, memoryFolder } from './memory-folder.js';
import { standInPageEvents } from './page-events.js';

standInPageEvents();

const hook = (event: ProjectHook['event'], id = 'h_0123456789'): ProjectHook => ({
  id, name: `Check ${event}`, event, onBlock: 'block', failClosed: true, enabled: true,
  handler: { kind: 'check', check: { kind: 'pattern', patterns: [{ match: 'Four', message: 'Choose another word.' }] } },
});
/** A session over the fixture project, with `hooks`, in `store`. */
function open(store: RuntimeStore, hooks: ProjectHook[]) {
  const state = project();
  state.manifest.agent = { hooks };
  return sessionOver(state, store);
}

test('a user compile blocks without side effects, a one-compile override keeps both hook notes in the compile log, and the next compile blocks again', async ({ store, track }) => {
  const session = track(await open(store, [hook('export.before'), hook('export.after', 'h_123456789A')]));
  await session.exportsReady();
  const count = session.log.entries().length;
  const refused = session.dispatch('export.compile', { format: 'md' });
  expect(refused.ok).toBe(false);
  if (!refused.ok) expect(refused.error.details?.['hookBlocked']).toBe(true);
  expect(session.log.entries()).toHaveLength(count);
  const compiled = session.dispatch('export.compile', { format: 'md' }, { compileAnyway: true });
  expect(compiled.ok).toBe(true);
  await session.exportsIdle();
  const log = new TextDecoder().decode(await session.readExport('exports/compile-log.json') ?? new Uint8Array());
  expect(log).toContain('Check export.before');
  expect(log).toContain('Check export.after');
  expect(session.dispatch('export.compile', { format: 'md' }).ok).toBe(false);
  expect(session.dispatch('export.compile', { format: 'not-a-format' }, { compileAnyway: true }).ok).toBe(false);
});

test('export checks see only the compile selection and hold an approved agent call too', async ({ store, track }) => {
  const session = track(await open(store, [hook('export.before')]));
  await session.exportsReady();
  expect(session.dispatch('export.compileSelection', { format: 'md', includeRootIds: [IDS.sceneB] }).ok).toBe(true);
  const harness = await session.harnessReady();
  const outcome = harness.call({ name: 'export.compile', params: { format: 'md', selection: { root: IDS.sceneA } }, callId: 'blocked' }, { turnId: 'turn', permission: { approvedPlan: true } });
  expect(outcome.ok).toBe(false);
  if (!outcome.ok) expect(outcome.error.details?.['askBackCode']).toBe('hook_blocked');
  expect(harness.takeHookRuns('turn').some((run) => run.event === 'export.before')).toBe(true);
});

test('folder and bundle saves never block and expose the hook warning without changing the manuscript', async ({ store, track }) => {
  const session = track(await open(store, [hook('project.save')]));
  const body = session.state.documents.get(IDS.sceneA)?.body;
  expect(hookNotice(session).join(' ')).toContain('one hook');
  const bundle = await exportBundle(store, session);
  expect(bundle.bytes.length).toBeGreaterThan(0);
  expect(bundle.notices.join(' ')).toContain('Choose another word.');
  const { handle, tree } = memoryFolder();
  const saved = await saveFolder(session, handle);
  expect(saved.kind).toBe('saved');
  if (saved.kind === 'saved') expect(saved.warnings?.join(' ')).toContain('Choose another word.');
  expect(filesIn(tree).has('caotang.json')).toBe(true);
  expect(session.state.documents.get(IDS.sceneA)?.body).toBe(body);
});

test('bundle warnings check the text serialized after asynchronous asset preparation', async ({ store, track }) => {
  const session = track(await open(store, [hook('project.save')]));
  const snapshot = session.assets.snapshot.bind(session.assets);
  session.assets.snapshot = async () => {
    const files = await snapshot();
    expect(session.dispatch('doc.write', { docId: IDS.sceneA, body: 'Changed during asset preparation.' }).ok).toBe(true);
    return files;
  };
  const bundle = await exportBundle(store, session);
  expect(bundle.notices.join(' ')).not.toContain('Choose another word.');
  const { unzipSync } = await ZIP_ENGINE.load();
  const files = unzipSync(bundle.bytes);
  expect(new TextDecoder().decode(files[`docs/${IDS.sceneA}.md`])).toContain('Changed during asset preparation.');
});

test('folder warnings check the snapshot taken after asynchronous asset copying', async ({ store, track }) => {
  const session = track(await open(store, [hook('project.save')]));
  const copy = session.assets.copyTo.bind(session.assets);
  session.assets.copyTo = async (root) => {
    await copy(root);
    expect(session.dispatch('doc.write', { docId: IDS.sceneA, body: 'Changed during asset copying.' }).ok).toBe(true);
  };
  const { handle, tree } = memoryFolder();
  const saved = await saveFolder(session, handle);
  expect(saved.kind).toBe('saved');
  if (saved.kind === 'saved') expect(saved.warnings ?? []).toEqual([]);
  expect(new TextDecoder().decode(filesIn(tree).get(`docs/${IDS.sceneA}.md`))).toContain('Changed during asset copying.');
});

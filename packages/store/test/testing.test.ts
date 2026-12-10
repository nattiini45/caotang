/**
 * `@caotang/store/testing`: the fixture builder, the store's test bus, the in-memory runtime store and the hand-moved
 * autosave clock.
 */

import { afterEach, describe, expect, it } from 'vitest';

import { okValue } from '@caotang/bus/testing';

import { MemoryIndexedDb, getBody, openRuntimeStore, readProjectState, writeProjectState } from '../src/index.js';
import {
  FIXTURE_NOW,
  FIXTURE_TITLE,
  ManualClock,
  closeOpenedStores,
  codexEntry,
  openTestStore,
  projectWith,
  storeHarness,
  trackStore,
} from '../src/testing.js';

const NOW = new Date('2026-10-08T09:00:00.000Z');
const CHAPTER = 'n_CHAPTER001';
const SCENE = 'n_SCENE00001';

afterEach(() => {
  closeOpenedStores();
});

describe('projectWith', () => {
  it('builds an empty project under the fixture title and time', () => {
    const state = projectWith();
    expect(state.manifest.project.name).toBe(FIXTURE_TITLE);
    expect(state.manifest.project.createdAt).toBe(FIXTURE_NOW.toISOString());
    expect(state.manifest.tree.map((node) => node.id)).toEqual(['root', 'manuscript', 'research']);
    expect(state.documents.size).toBe(0);
    expect(state.manifest.codex).toEqual([]);
  });

  it('adds folders and documents in list order, under the manuscript unless told otherwise', () => {
    const state = projectWith({
      title: 'Anchored',
      now: NOW,
      projectId: 'p_9XK2M4Q7RZ',
      identity: { uuid: () => '3f2a9c1e-8b4d-4a5e-9c7f-2d1e0a9b8c7d', locale: 'en-US' },
      labels: [{ id: 'act-1', name: 'Act 1', color: '#8a8a8a' }],
      nodes: [
        { type: 'folder', title: 'Chapter 1', id: CHAPTER },
        { parentId: CHAPTER, title: 'The Landing', body: 'The ferry was late.', id: SCENE, status: 'draft', label: 'act-1', keywords: ['sea'] },
        { title: 'Loose Note' },
      ],
    });
    expect(state.manifest.project).toMatchObject({ id: 'p_9XK2M4Q7RZ', name: 'Anchored', language: 'en' });
    expect(state.manifest.project.identifier?.uuid).toContain('3f2a9c1e-8b4d-4a5e-9c7f-2d1e0a9b8c7d');
    expect(state.manifest.vocabulary.labels).toEqual([{ id: 'act-1', name: 'Act 1', color: '#8a8a8a' }]);
    const added = state.manifest.tree.slice(3);
    expect(added.map((node) => [node.type, node.title, node.parentId])).toEqual([
      ['folder', 'Chapter 1', 'manuscript'],
      ['document', 'The Landing', CHAPTER],
      ['document', 'Loose Note', 'manuscript'],
    ]);
    expect(added.every((node) => node.createdAt === NOW.toISOString())).toBe(true);
    expect(added[1]).toMatchObject({ id: SCENE, status: 'draft', label: 'act-1', keywords: ['sea'] });
    expect(getBody(state, SCENE)).toBe('The ferry was late.');
    expect(state.documents.has(CHAPTER)).toBe(false);
    expect(getBody(state, added[2]!.id)).toBe('');
  });

  it('adds a node of any other type with its kind and no body record', () => {
    const state = projectWith({
      nodes: [
        { type: 'folder', kind: 'storyboard', title: 'Storyboard', id: 'n_BOARD00001' },
        { parentId: 'n_BOARD00001', type: 'shot', title: 'Shot 1', id: 'n_SHOT000001' },
        { type: 'dialogue', kind: 'ink', title: 'Ferry talk', body: '-> END', id: 'n_DIALOGUE01' },
      ],
    });
    expect(state.manifest.tree.slice(3).map((node) => [node.type, node.kind, node.parentId])).toEqual([
      ['folder', 'storyboard', 'manuscript'],
      ['shot', undefined, 'n_BOARD00001'],
      ['dialogue', 'ink', 'manuscript'],
    ]);
    expect([...state.documents.keys()]).toEqual(['n_DIALOGUE01']);
  });

  it('fills each codex entry it is given', () => {
    const state = projectWith({ codex: [{ id: 'c_ELENA00001', name: 'Elena', aliases: ['Lena'] }] });
    expect(state.manifest.codex).toEqual([codexEntry({ id: 'c_ELENA00001', name: 'Elena', aliases: ['Lena'] })]);
  });
});

describe('codexEntry', () => {
  it('is a manual character with nothing attached unless the spec says otherwise', () => {
    expect(codexEntry({ id: 'c_ELENA00001', name: 'Elena' })).toEqual({
      id: 'c_ELENA00001',
      name: 'Elena',
      aliases: [],
      type: 'character',
      description: '',
      includePolicy: 'detected',
      caseSensitive: false,
      exclude: [],
      attachments: [],
      keywords: [],
      origin: 'manual',
      sources: [],
    });
    expect(codexEntry({ id: 'c_KESTREL001', name: 'Kestrel', type: 'other', origin: 'agent', createdAt: NOW.toISOString() })).toMatchObject({
      type: 'other',
      origin: 'agent',
      createdAt: NOW.toISOString(),
    });
  });
});

describe('storeHarness', () => {
  it('dispatches through the store’s registry, with its clock, and undoes through it', () => {
    const state = projectWith({ nodes: [{ title: 'The Landing', body: 'One.', id: SCENE }] });
    const h = storeHarness({ state, clock: { now: () => NOW.getTime() }, createdAt: 1_000 });
    expect(h.state).toBe(state);
    expect(h.bus.read()).toBe(state);
    const outcome = okValue(h.send('doc.write', { docId: SCENE, body: 'Two.' }));
    expect(getBody(state, SCENE)).toBe('Two.');
    expect(h.notified).toEqual([outcome]);
    expect(h.undoLast().failures).toEqual([]);
    expect(getBody(state, SCENE)).toBe('One.');
  });

  it('starts from an empty project when given none', () => {
    const h = storeHarness();
    expect(h.state.manifest.project.name).toBe(FIXTURE_TITLE);
    okValue(h.send('binder.create', { parentId: 'manuscript', type: 'folder', title: 'New' }));
    expect(h.state.manifest.tree.map((node) => node.title)).toContain('New');
  });
});

describe('openTestStore', () => {
  it('opens a store over a fresh database, or over the one it is given, and closeOpenedStores closes them', async () => {
    const factory = new MemoryIndexedDb();
    const state = projectWith({ projectId: 'p_9XK2M4Q7RZ', nodes: [{ title: 'The Landing', body: 'Kept.', id: SCENE }] });
    const first = await openTestStore(factory);
    await writeProjectState(first, state, { now: NOW });
    const again = await openTestStore(factory);
    expect(getBody(await readProjectState(again, 'p_9XK2M4Q7RZ'), SCENE)).toBe('Kept.');
    const fresh = await openTestStore();
    await expect(readProjectState(fresh, 'p_9XK2M4Q7RZ')).rejects.toThrow();
    closeOpenedStores();
    expect(() => again.db.transaction('projects')).toThrow();
  });

  it('closes a store opened elsewhere once trackStore has it', async () => {
    const store = trackStore(await openRuntimeStore(new MemoryIndexedDb(), 'caotang-tracked'));
    closeOpenedStores();
    expect(() => store.db.transaction('projects')).toThrow();
  });
});

describe('ManualClock', () => {
  it('fires a timer only when advanced past it, at its own time, and forgets a cleared one', async () => {
    const clock = new ManualClock();
    const fired: number[] = [];
    clock.setTimeout(() => fired.push(clock.now()), 200);
    clock.setTimeout(() => fired.push(clock.now()), 100);
    const cleared = clock.setTimeout(() => fired.push(-1), 50);
    clock.clearTimeout(cleared);
    expect(clock.armed).toBe(2);
    await clock.advance(99);
    expect(fired).toEqual([]);
    await clock.advance(150);
    expect(fired).toEqual([100, 200]);
    expect(clock.now()).toBe(249);
    expect(clock.armed).toBe(0);
  });

  it('runs a timer armed by a firing timer within the same advance when it falls due', async () => {
    const clock = new ManualClock();
    const fired: number[] = [];
    clock.setTimeout(() => {
      fired.push(clock.now());
      clock.setTimeout(() => fired.push(clock.now()), 10);
    }, 10);
    await clock.advance(25);
    expect(fired).toEqual([10, 20]);
  });
});

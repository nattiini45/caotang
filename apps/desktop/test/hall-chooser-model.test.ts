/**
 * The chooser's data ([halls.md §5.3](../../docs/architecture/halls.md), H-4): the index it lists the halls from, and the retry a
 * failed read gets. Only a read that worked is kept, so one dropped request or one update in progress cannot take the halls away for
 * the rest of the session.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as chooserModel from '../src/halls/chooser-model.js';

const INDEX = {
  hallVersion: 1,
  halls: [
    {
      id: 'study',
      version: 1,
      titles: { en: { name: 'Study Hall', blurb: 'Essays and theses.' } },
      starters: [{ id: 'thesis', titles: { en: { name: 'Thesis', blurb: 'Chapters and sources.' } } }],
      assetUrl: 'study.json',
    },
  ],
};

type HallIndexReader = typeof chooserModel.hallIndex;

/** The chooser's reader, freshly imported: its cache is module state, so each case starts from a page that has read nothing yet. */
async function reader(): Promise<HallIndexReader> {
  vi.resetModules();
  const module = await import('../src/halls/chooser-model.js');
  return module.hallIndex;
}

function answer(body: unknown, ok = true): void {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok, json: async () => body })) as unknown as typeof fetch);
}

function calls(): number {
  return (fetch as unknown as { mock?: { calls: unknown[] } }).mock?.calls.length ?? 0;
}

beforeEach(() => {
  // The reader resolves its URL beside the app's own page, which the node environment has no `document` for.
  vi.stubGlobal('document', { baseURI: 'http://127.0.0.1:5173/' });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the chooser’s hall index', () => {
  it('lists the halls and reads the file once', async () => {
    answer(INDEX);
    const hallIndex = await reader();
    const first = await hallIndex();
    expect(first.map((hall) => hall.id)).toEqual(['study']);
    expect(first[0]?.starters.map((starter) => starter.id)).toEqual(['thesis']);
    await hallIndex();
    expect(calls()).toBe(1);
  });

  it('reads the file again after a request that failed, so an update in progress does not take the halls away', async () => {
    const hallIndex = await reader();
    answer({}, false);
    expect(await hallIndex()).toEqual([]);
    answer(INDEX);
    expect((await hallIndex()).map((hall) => hall.id)).toEqual(['study']);
  });

  it('reads the file again after a body this build refuses', async () => {
    const hallIndex = await reader();
    answer({ hallVersion: 99, halls: [] });
    expect(await hallIndex()).toEqual([]);
    answer(INDEX);
    expect((await hallIndex()).map((hall) => hall.id)).toEqual(['study']);
  });

  it('answers an empty list when the request throws, and retries on the next call', async () => {
    const hallIndex = await reader();
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch);
    expect(await hallIndex()).toEqual([]);
    answer(INDEX);
    expect((await hallIndex()).map((hall) => hall.id)).toEqual(['study']);
  });
});

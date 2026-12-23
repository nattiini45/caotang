/**
 * Picture storage fixtures: the deterministic picture id and a project state whose manifest holds the given picture records, the
 * stand-in both picture storage suites build their project over.
 */
import { createEmptyManifest, createProjectState, type ProjectState } from '@caotang/store';

const NOW = new Date('2026-10-09T09:00:00.000Z');

/** The deterministic picture id for `word`: `a_` and the word padded to ten characters. */
export const assetId = (word: string): string => `a_${word.padEnd(10, '0').slice(0, 10)}`;

/** A project state holding `records` as its manifest's assets, each with the shared picture defaults. */
export function stateWithPictures(records: readonly Record<string, unknown>[]): ProjectState {
  const state = createProjectState(createEmptyManifest('The Lighthouse Keeper', NOW, { uuid: () => '3f2a9c1e-8b4d-4a5e-9c7f-2d1e0a9b8c7d', locale: 'en-US' }));
  (state.manifest as unknown as { assets: unknown }).assets = records.map((record) => ({
    mime: 'image/png',
    sha256: 'f'.repeat(64),
    bytes: 1000,
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    ...record,
  }));
  return state;
}

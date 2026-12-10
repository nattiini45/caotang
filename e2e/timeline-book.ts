/**
 * The timeline specs' projects: made in Node with the store's own primitives, packed as a `.caotang` bundle and opened the way a writer
 * opens one, so the view reads exactly what a saved project holds. Not a spec file: it is imported, never run.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { expect, type Locator, type Page, type TestInfo } from '@playwright/test';

import { emptyCoherenceFile, serializeCoherenceFile, type CoherenceFile, type Finding, type SceneMeta } from '../packages/coherence/src/index.js';
import { addDocument, addFolder, createEmptyManifest, createProjectState, exportProjectZip } from '../packages/store/src/index.js';

export const NOW = new Date('2026-10-01T09:00:00.000Z');

/** The minus sign the timeline writes a negative day with. */
export const MINUS = '\u2212';

/**
 * A namer of node ids the store accepts (`n_`, the prefix and nine digits) for keys a test can read: each key gets the next number the
 * first time it is named, and the same id after that.
 */
export function nodeIds(prefix: string): (key: string) => string {
  const assigned = new Map<string, string>();
  return (key) => {
    let id = assigned.get(key);
    if (id === undefined) {
      id = `n_${prefix}${String(assigned.size + 1).padStart(9, '0')}`;
      assigned.set(key, id);
    }
    return id;
  };
}

export interface BookScene {
  readonly id: string;
  readonly title: string;
  /** The key of the folder the scene is in; the manuscript when unset. */
  readonly parent?: string;
  readonly meta?: SceneMeta;
}

export interface BookSpec {
  readonly name: string;
  readonly language?: string;
  readonly folders?: readonly { readonly id: string; readonly title: string }[];
  readonly scenes: readonly BookScene[];
  readonly findings?: readonly Finding[];
}

/** Packs the book as a `.caotang` bundle, its keys named by `nodeId`, and opens it from the projects screen. */
export async function openBook(page: Page, testInfo: TestInfo, spec: BookSpec, nodeId: (key: string) => string): Promise<void> {
  const manifest = createEmptyManifest(spec.name, NOW, { locale: 'en-US' });
  if (spec.language !== undefined) manifest.project.language = spec.language;
  const state = createProjectState(manifest, { now: NOW });
  for (const folder of spec.folders ?? []) addFolder(state, { id: nodeId(folder.id), parentId: 'manuscript', title: folder.title, now: NOW });
  const sceneMeta: Record<string, SceneMeta> = {};
  for (const scene of spec.scenes) {
    addDocument(state, { id: nodeId(scene.id), parentId: scene.parent === undefined ? 'manuscript' : nodeId(scene.parent), title: scene.title, body: `${scene.title} is written here.`, now: NOW });
    if (scene.meta !== undefined) sceneMeta[nodeId(scene.id)] = scene.meta;
  }
  const file: CoherenceFile = { ...emptyCoherenceFile(), sceneMeta, findings: [...(spec.findings ?? [])] };
  const bundle = await exportProjectZip(state, { now: NOW, coherence: serializeCoherenceFile(file) });
  const path = testInfo.outputPath(`${spec.name.replace(/\W+/g, '-')}.caotang`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bundle.bytes);
  await page.goto('/');
  await page.getByTestId('bundle-input').setInputFiles(path);
  await expect(page.getByRole('heading', { name: spec.name, level: 1 })).toBeVisible();
}

/** The timeline grid's cell for a node id. */
export function cellOf(page: Page, id: string): Locator {
  return page.locator(`[role="gridcell"][data-node="${id}"]`).first();
}

/** The "Day n" a cell's or row's label names (with either minus sign and thousands commas), or the whole label when it names none. */
export function dayIn(label: string): string {
  return /Day [\u2212-]?\d+(?:,\d{3})*/.exec(label)?.[0] ?? label;
}

/** Sets the open scene's day in the Inspector's scene metadata, as a writer changes it outside the timeline. */
export async function setDayOffset(page: Page, day: string): Promise<void> {
  await page.getByTestId('scene-meta').locator('summary').click();
  await page.getByRole('spinbutton', { name: 'Day offset' }).fill(day);
  await page.getByRole('spinbutton', { name: 'Day offset' }).press('Enter');
}

// @vitest-environment jsdom

import { act } from 'react';
import { emptyLayout, parseLayout, reduceLayout, serialiseLayout } from '@caotang/windows';
import { expect, it, vi } from 'vitest';

import { layoutKey } from '../src/components/shell/windows/layout-store.js';
import { memoryDb } from './support/session.js';
import { DESKTOP, desktopRegions, projectNamed, setupDesktop } from './window-desktop-kit.js';

vi.mock('../src/components/shell/modern/page-content.js', () => ({ PageContent: () => null }));

/** Opening another project in place keeps the shell mounted; its layout must never be saved under the other project (window-manager.md §8). */

const stateA = projectNamed('Harbour');
const stateB = projectNamed('Lighthouse');
const idA = stateA.manifest.project.id;
const idB = stateB.manifest.project.id;
const storedB = {
  layout: serialiseLayout(reduceLayout(emptyLayout(), { type: 'open', kind: 'binder', key: 'main', rect: { x: 700, y: 40, w: 320, h: 500 } }, { desktop: DESKTOP })),
  desktop: DESKTOP,
};

let rows: Map<string, unknown>;
const desktop = setupDesktop(() => {
  const db = memoryDb({ rows: [[layoutKey(idB), storedB]] });
  rows = db.rows;
  return db;
});
const settle = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

it('opening another project in place keeps its saved layout and saves the first one under its own key', async () => {
  await desktop.draw(desktopRegions(stateA));
  await settle(20);
  expect(desktop.win('document')).not.toBeNull();

  await desktop.draw(desktopRegions(stateB));
  await settle(700);

  expect(rows.get(layoutKey(idB))).toEqual(storedB);
  const savedA = rows.get(layoutKey(idA)) as { layout: string } | undefined;
  expect(savedA).toBeDefined();
  expect(parseLayout(savedA!.layout)?.windows.some((w) => w.kind === 'document')).toBe(true);
});

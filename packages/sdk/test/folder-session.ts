/**
 * The fixture project open through the folder session the MCP server and the SDK share, with the model-free harness an external
 * caller drives over it. Every session a file opens is closed, and its folder removed, after each case.
 */

import { createProductHarness, type Harness } from '@caotang/harness';
import { afterEach } from 'vitest';

import { MCP_VOICE, openFolder, type OpenFolder } from '../src/folder-api.js';
import { removeDir, seedProject, tempDir } from './fixture.js';

export interface OpenedFolder {
  readonly folder: OpenFolder;
  readonly harness: Harness;
  readonly root: string;
}

/**
 * Opens sessions for the calling file's cases; each is closed, and its folder removed, after the case. `before` runs on the seeded
 * folder before the session opens it, and `report` is where the session says a notice raised after the open.
 */
export function setupSessions(): (label: string, options?: { before?(root: string): void; report?(line: string): void }) => Promise<OpenedFolder> {
  const cleanups: (() => unknown)[] = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });
  return async (label, options = {}) => {
    const root = tempDir(label);
    cleanups.push(() => removeDir(root));
    await seedProject(root);
    options.before?.(root);
    const folder = await openFolder({ root, voice: MCP_VOICE, writeCoherence: true, report: options.report ?? (() => {}) });
    cleanups.push(() => folder.close());
    const harness = createProductHarness({ state: folder.state, registry: folder.registry, externalWrites: true, ports: 'external' });
    return { folder, harness, root };
  };
}

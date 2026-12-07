/** The source shelf metadata save shared by the runtime store's wholesale write paths. Kept out of the startup module graph. */

import { loadSources, saveSources, type SourcesFileData } from '@caotang/sources';
import { runtimeSourceArtifactFs } from './runtime-source-artifact-fs.js';
import type { RuntimeStore } from './runtime/store.js';

/** Write `sources.json` through the shelf format's own unknown-preserving save and recovery rotation. */
export async function writeProjectSourceShelf(store: RuntimeStore, projectId: string, file: SourcesFileData): Promise<void> {
  const fs = runtimeSourceArtifactFs(store, projectId);
  const load = await loadSources(fs, { readOnly: true });
  await saveSources(fs, load, file);
}

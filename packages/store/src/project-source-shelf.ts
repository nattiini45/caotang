/** Folder reads and writes of source shelf metadata, loaded only when a project has a shelf. */

import type { SourcesFileData } from '@caotang/sources';
import type { ArtifactFs } from './artifact-fs.js';
import type { LoadNotice } from './read.js';
import type { ProjectState } from './state.js';
import type { WriteReport } from './write.js';

const BACKUPS = ['sources.json.bak.1', 'sources.json.bak.2', 'sources.json.bak.3'] as const;

/** Rehydrate shelf metadata and surface the shelf parser's notices as ordinary project-load notices. */
export async function readProjectSourceShelf(fs: ArtifactFs, state: ProjectState, notices: LoadNotice[]): Promise<void> {
  const { loadSources } = await import('@caotang/sources');
  const shelf = await loadSources(fs, { readOnly: true });
  if (shelf.status !== 'absent') state.sources = shelf.file;
  for (const notice of shelf.notices) notices.push({ path: 'sources.json', message: notice.message, say: notice.message });
}

/** Write shelf metadata through the shelf format's unknown-preserving save, reporting only an actual change. */
export async function writeProjectSourceShelfFolder(
  fs: ArtifactFs,
  sources: SourcesFileData,
  guard: (path: string) => Promise<void>,
  report: WriteReport,
): Promise<void> {
  const { loadSources, saveSources } = await import('@caotang/sources');
  await guard('sources.json');
  for (const path of BACKUPS) await guard(path);
  const before = (await fs.exists('sources.json')) ? await fs.read('sources.json') : undefined;
  const load = await loadSources(fs, { readOnly: true });
  const beforeData = { version: 1, sources: load.file.sources, annotations: load.file.annotations };
  const afterData = { version: 1, sources: sources.sources, annotations: sources.annotations };
  // A folder write that did not change the shelf leaves its bytes alone, including a BOM, foreign JSON and unreadable text.
  if (!load.writable || JSON.stringify(beforeData) !== JSON.stringify(afterData)) await saveSources(fs, load, sources);
  const after = await fs.read('sources.json');
  if (before === after) return;
  report.written.push('sources.json');
  for (const path of BACKUPS) {
    if (await fs.exists(path)) report.rotated.push(path);
  }
}

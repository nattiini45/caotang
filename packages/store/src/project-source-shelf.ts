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
  const { loadSources, sameSourcesFileData, saveSources } = await import('@caotang/sources');
  // Only the live shelf is a project file and in the caller's digest map; the recovery generations are rotated by the
  // shelf writer and are not guarded, so a folder that already holds them still saves.
  await guard('sources.json');
  const before = (await fs.exists('sources.json')) ? await fs.read('sources.json') : undefined;
  const load = await loadSources(fs, { readOnly: true });
  // A folder write that did not change the shelf leaves its bytes alone, including a BOM, foreign JSON and unreadable text.
  if (!load.writable || !sameSourcesFileData(load.file, sources)) await saveSources(fs, load, sources);
  const after = await fs.read('sources.json');
  if (before === after) return;
  report.written.push('sources.json');
  for (const path of BACKUPS) {
    if (await fs.exists(path)) report.rotated.push(path);
  }
}

/** Folder reads and writes of the research record metadata, loaded only when a project has one (sources-and-evidence.md §2.2, §6.1). */

import type { ResearchFileData } from '@caotang/sources';
import type { ArtifactFs } from './artifact-fs.js';
import type { LoadNotice } from './read.js';
import type { ProjectState } from './state.js';
import type { WriteReport } from './write.js';

const BACKUPS = ['research.json.bak.1', 'research.json.bak.2', 'research.json.bak.3'] as const;

function sameBytes(a: Uint8Array | undefined, b: Uint8Array | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

/** Rehydrate the research record and surface the record parser's notices as ordinary project-load notices. */
export async function readProjectResearch(fs: ArtifactFs, state: ProjectState, notices: LoadNotice[]): Promise<void> {
  const { loadResearch } = await import('@caotang/sources');
  const research = await loadResearch(fs, { readOnly: true });
  if (research.status !== 'absent') state.research = research.file;
  for (const notice of research.notices) notices.push({ path: 'research.json', message: notice.message, say: notice.message });
}

/** Write the research record through the format's unknown-preserving save, reporting only an actual change. */
export async function writeProjectResearchFolder(
  fs: ArtifactFs,
  research: ResearchFileData,
  guard: (path: string) => Promise<void>,
  report: WriteReport,
): Promise<void> {
  const { loadResearch, sameResearchFileData, saveResearch } = await import('@caotang/sources');
  await guard('research.json');
  for (const path of BACKUPS) await guard(path);
  const stored = await fs.exists('research.json');
  // An undone first record leaves an explicit empty set behind; with no file to update there is nothing to write.
  if (!stored && research.records.length === 0) return;
  // Bytes, not text: a damaged file the load recovered from a backup must not abort an unrelated save, and its bytes are
  // still left alone when the record did not change.
  const before = stored ? await fs.readBytes('research.json') : undefined;
  const load = await loadResearch(fs, { readOnly: true });
  // A folder write that did not change the record leaves its bytes alone, including a BOM, foreign JSON, a newer format and
  // unreadable text; an actual edit to a file this build may not save still refuses inside saveResearch.
  if (!sameResearchFileData(load.file, research)) await saveResearch(fs, load, research);
  const after = (await fs.exists('research.json')) ? await fs.readBytes('research.json') : undefined;
  if (sameBytes(before, after)) return;
  report.written.push('research.json');
  for (const path of BACKUPS) {
    if (await fs.exists(path)) report.rotated.push(path);
  }
}

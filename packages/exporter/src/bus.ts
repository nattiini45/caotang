/**
 * The bus side of a compile ([exporter.md §4](../../../docs/architecture/exporter.md)): the port request a dispatch makes, and the
 * reservation, queueing and digest of a plan the bus port has accepted. The plan itself is the exporter's (`exporter.ts`).
 */

import { EXPORTS_DIR } from '@caotang/store';
import type { Emitter } from './emit.js';
import { MediaRefusedError } from './errors.js';
import type { BusPlan, RenderedFile } from './plan.js';
import type { ExportCommandDigest, ExportCommandOutcome, ExportCommandRequest } from './types.js';

/** A bus export command as a caller dispatches it: its name, and the params the bus validated for it. */
export interface ExportDispatch {
  readonly name: 'export.compile' | 'export.compileSelection';
  readonly params: Readonly<Record<string, unknown>>;
}

/**
 * The port request a bus export dispatch makes. This is the mapping the store's export applies make (store commands.ts): a whole-manuscript
 * command names the manuscript and passes its recipe through, and a part command names its nodes. The params are the bus's, already checked.
 */
export function requestOfDispatch(dispatch: ExportDispatch, at: number): ExportCommandRequest {
  const params = dispatch.params;
  const selection: ExportCommandRequest['selection'] =
    dispatch.name === 'export.compileSelection'
      ? { kind: 'nodes', includeRootIds: Array.isArray(params['includeRootIds']) ? params['includeRootIds'].map(String) : [] }
      : { kind: 'manuscript' };
  return {
    selection,
    format: String(params['format']),
    ...(typeof params['recipeName'] === 'string' ? { recipeName: params['recipeName'] } : {}),
    ...(typeof params['templateId'] === 'string' ? { templateId: params['templateId'] } : {}),
    at,
  };
}

/**
 * Reserves the files of an accepted plan, queues their writes behind the apply, and gives the bus its digest and its restore. The names
 * are reserved together, and only after the plan has accepted the compile: a refused plan reserves nothing.
 */
export function publishBusPlan(emitter: Emitter, busPlan: BusPlan, files: RenderedFile[], extraNotes: readonly string[]): ExportCommandOutcome {
  const { format, compiled } = busPlan;
  const entry = { ...compiled.entry, notes: [...compiled.entry.notes, ...extraNotes] };
  const placed = emitter.reserveGroup(files);
  // A slugged article's file name IS its front-matter route: under `frontMatter` an occupied name cannot take a suffix — `post-2.html`
  // would still declare `permalink: post`. Refuse the route's collision rather than write a second file claiming it.
  if (compiled.kind === 'prose' && compiled.format === 'html' && compiled.html?.frontMatter === true) {
    const articles = compiled.html.articles;
    const occupied = placed.filter((file, i) => articles[i]?.slugged === true && file.path !== `${EXPORTS_DIR}/${file.name}`);
    if (occupied.length > 0) {
      emitter.restoreAll(placed.map((file) => file.path));
      const names = occupied.slice(0, 3).map((file) => `"${file.name.replace(/\.html$/, '')}"`);
      throw new MediaRefusedError('html', [
        `the route ${names.join(', ')} is already taken by an export — a second file would publish the same permalink; remove the older export and compile again`,
      ]);
    }
  }
  const paths = placed.map((file) => file.path);
  const job = emitter.publishFiles({
    files: placed.map((file) => ({ path: file.path, format, render: file.render })),
    entry,
  });

  const digest: ExportCommandDigest = {
    jobId: job.id,
    status: 'queued',
    format,
    output: paths[0] ?? '',
    chapterCount: compiled.entry.chapterCount,
    sceneCount: compiled.entry.sceneCount,
    blockCount: compiled.entry.blockCount,
    wordCount: compiled.entry.wordCount,
    skippedDocs: [...compiled.entry.skippedDocs],
    tocIncluded: compiled.entry.tocIncluded,
    notes: [...entry.notes],
    ...(paths.length > 1 ? { outputs: paths } : {}),
  };
  return {
    digest,
    restoreLabel: `delete ${paths.join(', ')}`,
    restore: () => emitter.restoreAll(paths),
  };
}

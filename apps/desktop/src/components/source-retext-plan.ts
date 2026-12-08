/**
 * The re-extraction preview (sources-and-evidence.md §5.4), lazily imported with the inspector's first
 * *Re-extract text* click so the shelf chunk does not carry the reading and hashing path. The host re-reads
 * the stored bytes in the worker, and the count the confirmation names comes from the pure ladder over both
 * projections; only the writer's confirmation dispatches the command.
 */

import { planRetext, serializeReadingProjection, sourceProjectionArtifactPath, type Source, type SourceAnnotation } from '@caotang/sources';
import { sha256Hex } from '@caotang/pictures';
import { readSourceFile } from '@caotang/store';

import type { ProjectSession } from '../app/session.js';
import { readableProjection } from './source-shelf-model.js';

export type RetextPreview =
  | { readonly kind: 'confirm'; readonly stagingId: string; readonly changesStatus: number }
  | { readonly kind: 'scan' }
  | { readonly kind: 'unreadable-projection'; readonly stagingId: string };

export async function planSourceRetext(session: ProjectSession, source: Source, annotations: readonly SourceAnnotation[], missingFile: string): Promise<RetextPreview> {
  if (source.file === undefined) throw new Error(missingFile);
  const bytes = await readSourceFile(session.runtimeStore(), session.projectId, source.file);
  if (bytes === undefined) throw new Error(missingFile);
  const { stagingId, extraction } = await session.stageSourcePdfWithExtraction(bytes);
  if (extraction.scan) {
    session.discardStagedSources([stagingId]);
    return { kind: 'scan' };
  }
  const projectionBytes = await readSourceFile(session.runtimeStore(), session.projectId, sourceProjectionArtifactPath(source));
  if (projectionBytes === undefined) throw new Error(missingFile);
  const oldProjection = readableProjection(JSON.parse(new TextDecoder().decode(projectionBytes)));
  if (oldProjection === null) return { kind: 'unreadable-projection', stagingId };
  const newSha = await sha256Hex(new TextEncoder().encode(serializeReadingProjection(extraction.projection)));
  const plan = planRetext(annotations, oldProjection as never, extraction.projection, source.sha256 ?? '', newSha);
  return { kind: 'confirm', stagingId, changesStatus: plan.changesStatus };
}

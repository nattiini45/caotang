/** The source shelf's metadata commands — sources-and-evidence.md §2.4. Bytes and projections never travel in params. */

import type { CommandDescriptor } from './command.js';
import { requireDeclaredParams } from './params.js';
import type { CommandError, Result } from './result.js';


export type SourceAnchorParams = {
  readonly address: { readonly page: number } | { readonly block: string };
  readonly from: number;
  readonly to: number;
  readonly exact: string;
  readonly prefix: string;
  readonly suffix: string;
  readonly rects?: readonly { readonly x: number; readonly y: number; readonly w: number; readonly h: number }[];
  readonly sourceSha: string;
  readonly textSha: string;
};

export type SourceAnnotationCreateOp = {
  readonly action: 'create';
  readonly sourceId: string;
  readonly kind: 'highlight' | 'citation';
  readonly anchor: SourceAnchorParams;
  readonly note?: string;
  readonly tags?: readonly string[];
};
export type SourceAnnotationUpdateOp = {
  readonly action: 'update';
  readonly annotationId: string;
  readonly note?: string | null;
  readonly tags?: readonly string[] | null;
  /** The page's address as provenance — never fetched (sources-and-evidence.md §2.6); written into `origin.url`. */
  readonly url?: string | null;
};
export type SourceAnnotationDeleteOp = { readonly action: 'delete'; readonly annotationId: string };
export type SourceAnnotationOp = SourceAnnotationCreateOp | SourceAnnotationUpdateOp | SourceAnnotationDeleteOp;
export type SourceAnnotateParams = { readonly ops: readonly SourceAnnotationOp[] };
export type SourceRenameParams = { readonly sourceId: string; readonly title: string };
export type SourceMetaPatch = {
  readonly authors?: readonly string[] | null;
  readonly year?: number | null;
  readonly bibliographyKey?: string | null;
  readonly tags?: readonly string[] | null;
  /** The address the file came from, as provenance — never fetched (sources-and-evidence.md §2.6); written into `origin.url`. */
  readonly url?: string | null;
};
export type SourceSetMetaParams = { readonly sourceId: string; readonly patch: SourceMetaPatch };
export type SourceDeleteParams = { readonly sourceId: string; readonly deleteCitations?: boolean };
/** The re-extraction of one source's reading projection, staged by the host after it re-read the stored bytes (§5.4). */
export type SourceRetextParams = { readonly sourceId: string; readonly stagingId: string };
/** The re-pointing of one annotation's anchor at a passage of the source's current projection (§5.5). */
export type SourceReanchorParams = { readonly annotationId: string; readonly anchor: SourceAnchorParams };

/** One staged, already-extracted PDF the host is holding. `via` is how the writer gave the file to Caotang. */
export type SourceImportItemParams = {
  readonly stagingId: string;
  readonly fileName: string;
  readonly via?: 'file' | 'drop' | 'import';
};
export type SourceImportParams = SourceImportItemParams;
export type SourceImportBatchParams = { readonly items: readonly SourceImportItemParams[] };

// The startup half only closes the key set. The lazy apply re-runs the full validator before any write and raises its
// refusal, so a malformed operation still cannot mutate the shelf; keeping the second half out of this module keeps it lazy.
const shared = { mutates: 'project', agentRisk: 'write-confirm', undo: 'compensable', asyncApply: true } as const;

const sourceImport: CommandDescriptor<SourceImportParams> = {
  mutates: 'project',
  agentRisk: 'write-auto',
  undo: 'compensable',
  asyncApply: true,
  validate: (params) => requireDeclaredParams('source.import', params) as Result<SourceImportParams, CommandError>,
};

const sourceImportBatch: CommandDescriptor<SourceImportBatchParams> = {
  mutates: 'project',
  agentRisk: 'write-auto',
  undo: 'compensable',
  asyncApply: true,
  validate: (params) => requireDeclaredParams('source.importBatch', params) as Result<SourceImportBatchParams, CommandError>,
};

const sourceAnnotate: CommandDescriptor<SourceAnnotateParams> = {
  ...shared,
  validate: (params) => requireDeclaredParams('source.annotate', params) as Result<SourceAnnotateParams, CommandError>,
};

const sourceRename: CommandDescriptor<SourceRenameParams> = {
  ...shared,
  agentRisk: 'write-auto',
  validate: (params) => requireDeclaredParams('source.rename', params) as Result<SourceRenameParams, CommandError>,
};

const sourceSetMeta: CommandDescriptor<SourceSetMetaParams> = {
  ...shared,
  agentRisk: 'write-auto',
  validate: (params) => requireDeclaredParams('source.setMeta', params) as Result<SourceSetMetaParams, CommandError>,
};

const sourceDelete: CommandDescriptor<SourceDeleteParams> = {
  ...shared,
  validate: (params) => requireDeclaredParams('source.delete', params) as Result<SourceDeleteParams, CommandError>,
};

const sourceRetext: CommandDescriptor<SourceRetextParams> = {
  ...shared,
  validate: (params) => requireDeclaredParams('source.retext', params) as Result<SourceRetextParams, CommandError>,
};

const sourceReanchor: CommandDescriptor<SourceReanchorParams> = {
  ...shared,
  validate: (params) => requireDeclaredParams('source.reanchor', params) as Result<SourceReanchorParams, CommandError>,
};

export const sourceCommands = { sourceImport, sourceImportBatch, sourceAnnotate, sourceRename, sourceSetMeta, sourceDelete, sourceRetext, sourceReanchor } as const;

/** The source shelf's metadata commands — sources-and-evidence.md §2.4. Bytes and projections never travel in params. */

import { defineCommand } from './params.js';
import { ok } from './result.js';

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

const sourceImport = defineCommand<SourceImportParams>('source.import', {
  mutates: 'project',
  agentRisk: 'write-auto',
  undo: 'compensable',
  asyncApply: true,
  params: ['stagingId', 'fileName', 'via'],
  validate: (params) => ok(params as unknown as SourceImportParams),
});

const sourceImportBatch = defineCommand<SourceImportBatchParams>('source.importBatch', {
  mutates: 'project',
  agentRisk: 'write-auto',
  undo: 'compensable',
  asyncApply: true,
  params: ['items'],
  validate: (params) => ok(params as unknown as SourceImportBatchParams),
});

const sourceAnnotate = defineCommand<SourceAnnotateParams>('source.annotate', {
  ...shared,
  params: ['ops'],
  validate: (params) => ok(params as unknown as SourceAnnotateParams),
});

const sourceRename = defineCommand<SourceRenameParams>('source.rename', {
  ...shared,
  agentRisk: 'write-auto',
  params: ['sourceId', 'title'],
  validate: (params) => ok(params as unknown as SourceRenameParams),
});

const sourceSetMeta = defineCommand<SourceSetMetaParams>('source.setMeta', {
  ...shared,
  agentRisk: 'write-auto',
  params: ['sourceId', 'patch'],
  validate: (params) => ok(params as unknown as SourceSetMetaParams),
});

const sourceDelete = defineCommand<SourceDeleteParams>('source.delete', {
  ...shared,
  params: ['sourceId', 'deleteCitations'],
  validate: (params) => ok(params as unknown as SourceDeleteParams),
});

const sourceRetext = defineCommand<SourceRetextParams>('source.retext', {
  ...shared,
  params: ['sourceId', 'stagingId'],
  validate: (params) => ok(params as unknown as SourceRetextParams),
});

const sourceReanchor = defineCommand<SourceReanchorParams>('source.reanchor', {
  ...shared,
  params: ['annotationId', 'anchor'],
  validate: (params) => ok(params as unknown as SourceReanchorParams),
});

// The research record's two writing commands (sources-and-evidence.md §6.1). Both are write-confirm for an agent
// because a record is the writer's evidence trail; the full validation runs in the lazy apply's validator.
export type ResearchCitationAddress = { readonly page: number } | { readonly block: string };
export type ResearchCitationParams = {
  readonly id: string;
  readonly sourceId: string;
  readonly annotationId?: string;
  readonly address: ResearchCitationAddress;
  readonly start: number;
  readonly end: number;
  readonly quote: string;
  readonly status?: 'verified' | 'moved' | 'ambiguous' | 'drifted' | 'missing';
  readonly candidates?: readonly { readonly address: ResearchCitationAddress; readonly start: number; readonly end: number }[];
  readonly stance?: 'support' | 'counter';
  readonly verifiedAt?: string;
};
export type ResearchSaveParams = {
  readonly id?: string;
  readonly kind: 'answer' | 'finding';
  readonly title: string;
  readonly body: string;
  /** Absent on an update keeps the record's citations; absent on a create means none. */
  readonly citations?: readonly ResearchCitationParams[];
  readonly origin?: 'writer' | 'agent';
  readonly sessionId?: string;
  readonly turnId?: string;
};
export type ResearchGapParams = {
  readonly id?: string;
  readonly title?: string;
  readonly body?: string;
  readonly citations?: readonly ResearchCitationParams[];
  readonly origin?: 'writer' | 'agent';
  readonly status?: 'open' | 'resolved' | 'dropped';
  readonly supersededBy?: string | null;
  readonly sessionId?: string;
  readonly turnId?: string;
};

const researchShared = { mutates: 'project', agentRisk: 'write-confirm', undo: 'compensable', asyncApply: true } as const;

const researchSave = defineCommand<ResearchSaveParams>('research.save', {
  ...researchShared,
  params: ['id', 'kind', 'title', 'body', 'citations', 'origin', 'sessionId', 'turnId'],
  validate: (params) => ok(params as unknown as ResearchSaveParams),
});

const researchGap = defineCommand<ResearchGapParams>('research.gap', {
  ...researchShared,
  params: ['id', 'title', 'body', 'citations', 'origin', 'status', 'supersededBy', 'sessionId', 'turnId'],
  validate: (params) => ok(params as unknown as ResearchGapParams),
});

export const sourceCommands = { sourceImport, sourceImportBatch, sourceAnnotate, sourceRename, sourceSetMeta, sourceDelete, sourceRetext, sourceReanchor } as const;
export const researchCommands = { researchSave, researchGap } as const;

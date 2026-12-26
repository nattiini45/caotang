/** PDF source imports — sources-and-evidence.md §2.4. Staged bytes and projections are artifact data, never command params. */

import {
  ApplyRefusal,
  type ApplyContext,
  type CommandApply,
  type SourceImportBatchParams,
  type SourceImportItemParams,
  type SourceImportParams,
} from '@caotang/bus';
import { sourceImportValidationCommands } from '@caotang/bus/descriptors-sources-import-validate';
import { newId, type RandomBytes } from '@caotang/ids';
import { sha256Hex } from '@caotang/pictures';
import {
  SOURCE_LIMITS,
  SourceStorageError,
  serializeReadingProjection,
  sourceProjectionPath,
  writeSourceBytes,
  type Source,
  type SourcesArtifactFs,
  type SourcesFileData,
} from '@caotang/sources';
import type { CommandClock } from './commands.js';
import type { UndoRetentionLedger } from './picture-retention.js';
import type { ProjectState } from './state.js';
import type { SourceStaging, StagedSource, StagedSourceExtraction } from './source-staging.js';

export interface ProjectSourcePort {
  readonly staging: SourceStaging;
  /** The artifact filesystem, or its lazy binding when the host keeps the runtime row code out of startup. */
  readonly fs: SourcesArtifactFs | (() => Promise<SourcesArtifactFs>);
  readonly randomBytes?: RandomBytes;
}

type Apply<P> = CommandApply<P, ProjectState>;
const narrow = <P>(apply: Apply<P>) => apply as CommandApply;
const encoder = new TextEncoder();

interface Prepared {
  readonly request: SourceImportItemParams;
  readonly bytes: Uint8Array;
  readonly sha256: string;
  readonly id: string;
  readonly kind: StagedSource['kind'];
  readonly outcome: 'imported' | 'adopted' | 'existing';
  readonly record?: Source;
  readonly projectionText?: string;
  readonly writeOriginal: boolean;
  readonly scan: boolean;
}

function refusal(code: 'invalid-params' | 'limit-exceeded' | 'not-found' | 'io-error' | 'internal', message: string, hint: string, target = 'stagingId'): ApplyRefusal {
  return new ApplyRefusal({ code, message, target, correctiveHint: hint });
}

function shelfOf(state: ProjectState): SourcesFileData {
  return state.sources ?? { version: 1, sources: [], annotations: [] };
}

async function fsOf(port: ProjectSourcePort): Promise<SourcesArtifactFs> {
  return typeof port.fs === 'function' ? port.fs() : port.fs;
}

function titleOf(fileName: string, guessed: string | undefined): string {
  const fallback = fileName.replace(/\.[^./\\]+$/u, '') || fileName;
  if (guessed === undefined) return fallback;
  const title = guessed.trim();
  return title === '' || title === fileName || title === fallback ? fallback : title;
}

function cleanText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function cleanYear(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
}

function cleanAuthors(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const authors = value.flatMap((author) => typeof author === 'string' && author.trim() !== '' ? [author.trim()] : []);
  return authors.length === 0 ? undefined : authors;
}

function pdf(bytes: Uint8Array): boolean {
  return bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d;
}

const SOURCE_ARTIFACT_EXTENSIONS = { pdf: 'pdf', text: 'txt', html: 'html', epub: 'epub', rtf: 'rtf', docx: 'docx', odt: 'odt' } as const;

function extensionOf(kind: StagedSource['kind']): string {
  return SOURCE_ARTIFACT_EXTENSIONS[kind];
}

function sourceFileOf(name: string): { readonly id: string; readonly extension: string } | undefined {
  const match = /^(s_[0-9A-HJKMNP-TV-Z]{10})\.(pdf|txt|html|epub|rtf|docx|odt)$/u.exec(name);
  return match === null ? undefined : { id: match[1]!, extension: match[2]! };
}

async function unrecordedSourceFiles(fs: SourcesArtifactFs, recorded: ReadonlySet<string>): Promise<readonly { readonly id: string; readonly extension: string; readonly name: string }[]> {
  let names: string[] = [];
  try {
    names = await fs.listFiles('sources');
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const file = sourceFileOf(name);
    return file !== undefined && !recorded.has(file.id) ? [{ ...file, name }] : [];
  });
}

async function prepare(
  state: ProjectState,
  port: ProjectSourcePort,
  fs: SourcesArtifactFs,
  requests: readonly SourceImportItemParams[],
  now: Date,
): Promise<{ prepared: Prepared[]; release(): void; commit(): void; cancelled(): boolean }> {
  let reservation: ReturnType<SourceStaging['reserve']>;
  try {
    reservation = port.staging.reserve(requests.map((request) => request.stagingId), state.manifest.project.id);
  } catch (error) {
    if (error instanceof Error && error.name === 'SourceStagingError') throw refusal('not-found', 'the source is no longer held, so nothing was imported', 'choose the file again');
    throw error;
  }
  let done = false;
  const release = () => {
    if (!done) {
      done = true;
      port.staging.release(reservation.id);
    }
  };
  const commit = () => {
    if (!done) {
      done = true;
      port.staging.commit(reservation.id);
    }
  };
  try {
    const shelf = shelfOf(state);
    const byHash = new Map(shelf.sources.flatMap((source) => source.sha256 === undefined ? [] : [[source.sha256, source] as const]));
    const first: { request: SourceImportItemParams; bytes: Uint8Array; sha256: string; kind: StagedSource['kind']; extension: string; extraction: StagedSourceExtraction }[] = [];
    for (const request of requests) {
      const staged = reservation.items.find((item) => item.stagingId === request.stagingId)?.source;
      if (staged === undefined) throw refusal('not-found', 'the source is no longer held, so nothing was imported', 'choose the file again');
      if (staged.bytes.byteLength > SOURCE_LIMITS.originalBytes) throw refusal('limit-exceeded', 'This file is larger than 32 MB, which is the limit for one source.', 'choose a smaller PDF');
      if (staged.kind === 'pdf' && !pdf(staged.bytes)) throw refusal('invalid-params', 'the staged file is not a PDF, so nothing was imported', 'choose a PDF');
      if (staged.kind === 'pdf' && staged.extraction.projection.blocks !== undefined) throw refusal('invalid-params', 'the reading projection does not belong to a PDF', 'read the file again');
      if (staged.kind !== 'pdf' && staged.extraction.projection.blocks === undefined) throw refusal('invalid-params', 'the reading projection does not belong to a text source', 'read the file again');
      first.push({ request, bytes: staged.bytes, sha256: await sha256Hex(staged.bytes), kind: staged.kind, extension: extensionOf(staged.kind), extraction: staged.extraction });
    }

    // An orphan is adoptable only when both its bytes and its extension match the kind being imported: a record's
    // `file` must name a file that exists, so an orphan written under another kind's extension is left alone.
    const missingKeys = new Set(first.filter((item) => !byHash.has(item.sha256)).map((item) => `${item.sha256}:${item.extension}`));
    const unrecorded = new Map<string, string>();
    if (missingKeys.size > 0) {
      const recorded = new Set(shelf.sources.map((source) => source.id));
      for (const file of await unrecordedSourceFiles(fs, recorded)) {
        if (missingKeys.size === 0) break;
        const id = file.id;
        let bytes: Uint8Array;
        try {
          bytes = await fs.readBytes(`sources/${file.name}`);
        } catch {
          continue;
        }
        const sha256 = await sha256Hex(bytes);
        const key = `${sha256}:${file.extension}`;
        if (missingKeys.delete(key)) unrecorded.set(key, id);
      }
    }

    const taken = new Set(shelf.sources.map((source) => source.id));
    const plannedByHash = new Map<string, Prepared>();
    const prepared: Prepared[] = [];
    let newRecords = 0;
    for (const item of first) {
      const existing = byHash.get(item.sha256);
      if (existing !== undefined) {
        prepared.push({ ...item, id: existing.id, outcome: 'existing', writeOriginal: false, scan: existing.text === undefined });
        continue;
      }
      const already = plannedByHash.get(item.sha256);
      if (already !== undefined) {
        prepared.push({ ...item, id: already.id, outcome: 'existing', writeOriginal: false, scan: already.scan });
        continue;
      }

      const extraction = item.extraction;
      const pages = extraction.projection.pages?.length ?? 0;
      if (!extraction.scan && extraction.projection.version !== 1) throw refusal('invalid-params', 'the reading projection is not one this build can write', 'read the PDF again');
      if (pages > SOURCE_LIMITS.pdfPages) throw refusal('limit-exceeded', 'This PDF has more than 2,000 pages.', 'choose a shorter PDF');
      let projectionText: string | undefined;
      let projectionSha: string | undefined;
      if (!extraction.scan) {
        try {
          projectionText = serializeReadingProjection(extraction.projection);
        } catch (error) {
          if (error instanceof SourceStorageError && error.code === 'cap') throw refusal('limit-exceeded', error.message, 'choose a PDF with less text');
          throw error;
        }
        projectionSha = await sha256Hex(encoder.encode(projectionText));
      }
      const candidateId = unrecorded.get(`${item.sha256}:${item.extension}`);
      const adoptedId = candidateId !== undefined && !taken.has(candidateId) ? candidateId : undefined;
      const id = adoptedId ?? newId('s', { taken, ...(port.randomBytes === undefined ? {} : { randomBytes: port.randomBytes }) });
      taken.add(id);
      const stamp = now.toISOString();
      const metadata = extraction.metadata;
      const kind = item.kind;
      const record: Source = {
        id,
        kind,
        title: titleOf(item.request.fileName, cleanText(metadata.title)),
        ...(cleanAuthors(metadata.authors) === undefined ? {} : { authors: cleanAuthors(metadata.authors) }),
        ...(cleanYear(metadata.year) === undefined ? {} : { year: cleanYear(metadata.year) }),
        origin: { importedAt: stamp, via: item.request.via ?? 'file', fileName: item.request.fileName },
        file: `sources/${id}.${item.extension}`,
        sha256: item.sha256,
        bytes: item.bytes.byteLength,
        ...(extraction.scan && kind === 'pdf'
          ? { limitation: 'This PDF has no selectable text, so Caotang cannot search it or quote it — it shows the pages as they are.' }
          : {
              text: {
                extractor: extraction.projection.extractor,
                sha256: projectionSha ?? '',
                ...(extraction.projection.blocks === undefined ? { pages } : { blocks: extraction.projection.blocks.length }),
                extractedAt: stamp,
              },
            }),
        addedAt: stamp,
        updatedAt: stamp,
      };
      const outcome = adoptedId === undefined ? 'imported' : 'adopted';
      const one: Prepared = { ...item, id, outcome, record, ...(projectionText === undefined ? {} : { projectionText }), writeOriginal: adoptedId === undefined, scan: extraction.scan };
      plannedByHash.set(item.sha256, one);
      prepared.push(one);
      newRecords += 1;
    }
    if (shelf.sources.length + newRecords > SOURCE_LIMITS.sourcesPerProject) {
      throw refusal('limit-exceeded', `the shelf already holds ${shelf.sources.length} sources; the cap is ${SOURCE_LIMITS.sourcesPerProject}`, 'delete sources you no longer need', 'items');
    }
    return { prepared, release, commit, cancelled: () => reservation.isCancelled() };
  } catch (error) {
    release();
    throw error;
  }
}

async function writeArtifacts(fs: SourcesArtifactFs, prepared: readonly Prepared[], cancelled: () => boolean): Promise<void> {
  const written = new Set<string>();
  for (const item of prepared) {
    if (written.has(item.id)) continue;
    if (cancelled()) throw refusal('internal', 'the import was cancelled, so nothing was published', 'choose the files again when you are ready');
    try {
      if (item.writeOriginal) await writeSourceBytes(fs, item.id, extensionOf(item.kind), item.bytes);
      else await fs.ensureDir('sources');
      if (item.projectionText !== undefined) await fs.writeAtomic(sourceProjectionPath(item.id), item.projectionText);
    } catch (error) {
      if (error instanceof ApplyRefusal) throw error;
      throw refusal('io-error', `the source file could not be written: ${error instanceof Error ? error.message : String(error)}`, 'check the project storage and try again');
    }
    written.add(item.id);
  }
}

function publish(state: ProjectState, prepared: readonly Prepared[], context: ApplyContext): void {
  const shelf = shelfOf(state);
  const before = { version: 1 as const, sources: [...shelf.sources], annotations: [...shelf.annotations] };
  const additions: Source[] = [];
  for (const item of prepared) {
    if (item.record !== undefined && !shelf.sources.some((source) => source.id === item.record?.id) && !additions.some((source) => source.id === item.record?.id)) additions.push(item.record);
  }
  if (additions.length > 0) state.sources = { version: 1, sources: [...shelf.sources, ...additions], annotations: [...shelf.annotations] };
  // Even a wholly duplicate import captures its no-op restore: the bus makes compensation registration part of success.
  context.undo.compensate('restore the source shelf before the import', () => {
    state.sources = { version: 1, sources: [...before.sources], annotations: [...before.annotations] };
  });
  const existing = prepared.filter((item) => item.outcome === 'existing').length;
  const scans = prepared.filter((item) => item.scan).length;
  context.report({
    affected: [],
    summary: `imported ${additions.length} source${additions.length === 1 ? '' : 's'}${existing === 0 ? '' : `; ${existing} ${existing === 1 ? 'file was' : 'files were'} already on the shelf`}${scans === 0 ? '' : `; ${scans} ${scans === 1 ? 'scan has' : 'scans have'} no selectable text`}`,
  });
}

async function run(state: ProjectState, port: ProjectSourcePort, clock: CommandClock, context: ApplyContext, items: readonly SourceImportItemParams[]): Promise<Prepared[]> {
  const fs = await fsOf(port);
  const planned = await prepare(state, port, fs, items, new Date(clock.now()));
  try {
    await writeArtifacts(fs, planned.prepared, planned.cancelled);
    if (planned.cancelled()) throw refusal('internal', 'the import was cancelled, so nothing was published', 'choose the files again when you are ready');
    publish(state, planned.prepared, context);
    planned.commit();
    return planned.prepared.map((item) => ({ ...item }));
  } catch (error) {
    planned.release();
    throw error;
  }
}

export function sourceImportApply(clock: CommandClock, port: ProjectSourcePort): Apply<SourceImportParams> {
  return async (state, params, context) => {
    const valid = sourceImportValidationCommands.sourceImport.validate(params, state);
    if (!valid.ok) throw new ApplyRefusal(valid.error);
    const [item] = await run(state, port, clock, context, [valid.value]);
    if (item === undefined) throw new Error('source import');
    return { sourceId: item.id, outcome: item.outcome, scan: item.scan };
  };
}

export function sourceImportBatchApply(clock: CommandClock, port: ProjectSourcePort): Apply<SourceImportBatchParams> {
  return async (state, params, context) => {
    const valid = sourceImportValidationCommands.sourceImportBatch.validate(params, state);
    if (!valid.ok) throw new ApplyRefusal(valid.error);
    const imported = await run(state, port, clock, context, valid.value.items);
    return { items: imported.map((item) => ({ sourceId: item.id, outcome: item.outcome, scan: item.scan })) };
  };
}

// The re-extraction rides this lazy seam with the imports: it is the same port, and its small module must not be captured into the startup layers (§5.4).
import { sourceRetextApply } from './commands-sources-retext.js';
export { sourceRetextApply };

export function sourceImportApplies(clock: CommandClock, port: ProjectSourcePort, ledger?: UndoRetentionLedger): Record<'source.import' | 'source.importBatch' | 'source.retext', CommandApply> {
  return {
    'source.import': narrow(sourceImportApply(clock, port)),
    'source.importBatch': narrow(sourceImportBatchApply(clock, port)),
    'source.retext': narrow(sourceRetextApply(clock, port, ledger)),
  };
}

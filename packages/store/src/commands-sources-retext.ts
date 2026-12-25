/** `source.retext` — sources-and-evidence.md §5.4. The re-extracted projection is a new immutable artifact, never an overwrite. */

import {
  ApplyRefusal,
  type CommandApply,
  type SourceRetextParams,
} from '@caotang/bus';
import { sourceValidationCommands } from '@caotang/bus/descriptors-sources-validate';
import { sha256Hex } from '@caotang/pictures';
import {
  SOURCE_LIMITS,
  SourceStorageError,
  serializeReadingProjection,
  sourceRetextProjectionPath,
  verifyAnchor,
  type Source,
  type SourcesFileData,
} from '@caotang/sources';
import type { CommandClock } from './commands.js';
import type { ProjectSourcePort } from './commands-sources-import.js';
import type { UndoRetentionLedger } from './picture-retention.js';
import { sourceProjectionPathsOf, withSourceProjectionLock } from './source-projections.js';
import type { ProjectState } from './state.js';

const encoder = new TextEncoder();

function refusal(code: 'invalid-params' | 'limit-exceeded' | 'not-found' | 'io-error' | 'internal', message: string, hint: string, target = 'stagingId'): ApplyRefusal {
  return new ApplyRefusal({ code, message, target, correctiveHint: hint });
}

function shelfOf(state: ProjectState): SourcesFileData {
  if (state.sources === undefined) throw new Error('no shelf');
  return state.sources;
}

export function sourceRetextApply(clock: CommandClock, port: ProjectSourcePort, ledger?: UndoRetentionLedger): CommandApply<SourceRetextParams, ProjectState> {
  return async (state, params, context) => {
    const valid = sourceValidationCommands.sourceRetext.validate(params, state);
    if (!valid.ok) throw new ApplyRefusal(valid.error);
    params = valid.value;
    const shelf = shelfOf(state);
    const source = shelf.sources.find((candidate) => candidate.id === params.sourceId) as Source;

    const fs = typeof port.fs === 'function' ? await port.fs() : port.fs;
    let reservation: ReturnType<typeof port.staging.reserve>;
    try {
      reservation = port.staging.reserve([params.stagingId], state.manifest.project.id);
    } catch (error) {
      if (error instanceof Error && error.name === 'SourceStagingError') throw refusal('not-found', 'the re-extraction is no longer held, so nothing was written', 're-extract the source again');
      throw error;
    }
    let done = false;
    let noted = false;
    let published = false;
    const release = () => {
      if (!done) {
        done = true;
        port.staging.release(reservation.id);
      }
    };
    try {
      const staged = reservation.items[0]?.source;
      if (staged === undefined) throw refusal('not-found', 'the re-extraction is no longer held, so nothing was written', 're-extract the source again');
      const byteSha = await sha256Hex(staged.bytes);
      if (byteSha !== source.sha256) throw refusal('invalid-params', 'the staged file is not the bytes of this source, so nothing was written', 're-extract the source’s own file', 'sourceId');
      if (staged.extraction.scan) throw refusal('invalid-params', 'the re-extraction found no text, so the projection was not replaced', 'check the extraction and try again');
      const extraction = staged.extraction.projection;
      if (extraction.version !== 1) throw refusal('invalid-params', 'the reading projection is not one this build can write', 'read the PDF again');
      const pages = extraction.pages?.length ?? 0;
      if (pages > SOURCE_LIMITS.pdfPages) throw refusal('limit-exceeded', 'This PDF has more than 2,000 pages.', 'choose a shorter PDF');
      let projectionText: string;
      try {
        projectionText = serializeReadingProjection(extraction);
      } catch (error) {
        if (error instanceof SourceStorageError && error.code === 'cap') throw refusal('limit-exceeded', error.message, 'choose a PDF with less text');
        throw error;
      }
      const projectionSha = await sha256Hex(encoder.encode(projectionText));
      const artifact = sourceRetextProjectionPath(source.id, projectionSha);

      if (reservation.isCancelled()) throw refusal('internal', 'the re-extraction was cancelled, so nothing was written', 're-extract the source again when you are ready');
      return await withSourceProjectionLock(state.manifest.project.id, artifact, async () => {
        // The lock may have been waited on while the writer cancelled: recheck before noting or writing anything.
        if (reservation.isCancelled()) throw refusal('internal', 'the re-extraction was cancelled, so nothing was written', 're-extract the source again when you are ready');
        // A sweep that lists the file while it is written must already find its path retained (§5.4), and its removal of
        // the same path waits for this write and publication (the lock is taken before noting and writing).
        if (ledger !== undefined) {
          ledger.noteProjection(context.commandId, [artifact], 'a re-extraction writing its projection');
          noted = true;
        }
        try {
          await fs.writeAtomic(artifact, projectionText);
        } catch (error) {
          throw refusal('io-error', `the projection could not be written: ${error instanceof Error ? error.message : String(error)}`, 'check the project storage and try again');
        }
        if (reservation.isCancelled()) throw refusal('internal', 'the re-extraction was cancelled, so nothing was published', 're-extract the source again when you are ready');

        const stamp = new Date(clock.now()).toISOString();
        const before = { version: 1 as const, sources: [...shelf.sources], annotations: [...shelf.annotations] };
        const annotations = shelf.annotations.map((annotation) => {
          if (annotation.sourceId !== source.id) return annotation;
          const result = verifyAnchor(annotation.anchor, extraction, byteSha, projectionSha);
          if (result.status === 'verified') return { ...annotation, anchor: { ...annotation.anchor, textSha: projectionSha }, updatedAt: stamp };
          if (result.status === 'moved' && result.anchor !== undefined) return { ...annotation, anchor: result.anchor, updatedAt: stamp };
          return annotation;
        });
        state.sources = {
          version: 1,
          sources: shelf.sources.map((candidate) => candidate.id === source.id
            ? { ...candidate, text: { extractor: extraction.extractor, sha256: projectionSha, pages, extractedAt: stamp, artifact }, updatedAt: stamp }
            : candidate),
          annotations,
        };
        published = true;
        // The captured shelf's re-extraction projections stay reachable while this undo group stands (§5.4).
        ledger?.noteProjection(context.commandId, sourceProjectionPathsOf(before.sources), 'a source re-extraction capture');
        context.undo.compensate(`restore the projection of "${source.title}"`, () => {
          state.sources = { version: 1, sources: [...before.sources], annotations: [...before.annotations] };
        });
        const rewritten = annotations.filter((annotation, index) => annotation !== shelf.annotations[index]).length;
        context.report({
          affected: [],
          summary: context.issuedBy === 'agent'
            ? `the agent’s re-extraction of the source “${source.title}”`
            : `re-extracted "${source.title}"${rewritten === 0 ? '' : `; ${rewritten} annotation${rewritten === 1 ? '' : 's'} re-verified against the new text`}`,
        });
        done = true;
        port.staging.commit(reservation.id);
        return { sourceId: source.id, artifact, sha256: projectionSha };
      });
    } catch (error) {
      // An unsuccessful exit before publication never registers a group: clear the temporary note so a later sweep may drop the file.
      if (noted && !published) ledger?.clearProjection(context.commandId);
      release();
      throw error;
    }
  };
}

/** The source shelf's metadata applies — sources-and-evidence.md §2.4. Artifact bytes never enter these commands. */

import {
  ApplyRefusal,
  type ApplyContext,
  type CommandApply,
  type SourceAnnotateParams,
  type SourceDeleteParams,
  type SourceReanchorParams,
  type SourceRenameParams,
  type SourceSetMetaParams,
} from '@caotang/bus';
import { sourceValidationCommands } from '@caotang/bus/descriptors-sources-validate';
import { newId } from '@caotang/ids';
import { withoutSourceCitations, type Source, type SourceAnnotation, type SourcesFileData } from '@caotang/sources';
import type { CommandClock } from './commands.js';
import type { UndoRetentionLedger } from './picture-retention.js';
import { sourceProjectionPathsOf } from './source-projections.js';
import type { ProjectState } from './state.js';

type SourceApply<P> = CommandApply<P, ProjectState>;
const narrow = <P>(apply: SourceApply<P>) => apply as CommandApply;

function shelfOf(state: ProjectState): SourcesFileData {
  if (state.sources === undefined) throw new Error('no shelf');
  return state.sources;
}

function cloneShelf(shelf: SourcesFileData): SourcesFileData {
  return { version: 1, sources: [...shelf.sources], annotations: [...shelf.annotations] };
}

function compensateShelf(context: ApplyContext, label: string, state: ProjectState, before: SourcesFileData, ledger?: UndoRetentionLedger, afterRestore?: () => void): void {
  // The captured shelf can name re-extraction projections an undo will restore, so the sweep keeps them while this group stands (§5.4).
  ledger?.noteProjection(context.commandId, sourceProjectionPathsOf(before.sources), 'a captured source shelf');
  context.undo.compensate(label, () => {
    state.sources = { version: 1, sources: [...before.sources], annotations: [...before.annotations] };
    afterRestore?.();
  });
}

type SourceApplyOptions = { clock: CommandClock; ledger?: UndoRetentionLedger };


function patchAnnotation(annotation: SourceAnnotation, note: string | null | undefined, tags: readonly string[] | null | undefined, stamp: string): SourceAnnotation {
  const next: Record<string, unknown> = { ...annotation, updatedAt: stamp };
  if (note !== undefined) {
    if (note === null) delete next['note'];
    else next['note'] = note;
  }
  if (tags !== undefined) {
    if (tags === null) delete next['tags'];
    else next['tags'] = [...tags];
  }
  return next as SourceAnnotation;
}

export function sourceAnnotateApply(options: SourceApplyOptions): SourceApply<SourceAnnotateParams> {
  return (state, params, context) => {
    const shelf = shelfOf(state);
    const valid = sourceValidationCommands.sourceAnnotate.validate(params, state);
    if (!valid.ok) throw new ApplyRefusal(valid.error);
    params = valid.value;
    const before = cloneShelf(shelf);
    const stamp = new Date(options.clock.now()).toISOString();
    const next = cloneShelf(shelf);
    const created: string[] = [];
    let updated = 0;
    let deleted = 0;
    for (const op of params.ops) {
      if (op.action === 'create') {
        const id = newId('h', { taken: new Set(next.annotations.map((annotation) => annotation.id)) });
        next.annotations.push({
          id,
          sourceId: op.sourceId,
          kind: op.kind,
          anchor: op.anchor,
          ...(op.note === undefined ? {} : { note: op.note }),
          ...(op.tags === undefined ? {} : { tags: [...op.tags] }),
          origin: context.issuedBy === 'agent' ? 'agent' : 'writer',
          createdAt: stamp,
          updatedAt: stamp,
        });
        created.push(id);
      } else if (op.action === 'update') {
        const index = next.annotations.findIndex((annotation) => annotation.id === op.annotationId);
        next.annotations[index] = patchAnnotation(next.annotations[index]!, op.note, op.tags, stamp);
        updated += 1;
      } else {
        const index = next.annotations.findIndex((annotation) => annotation.id === op.annotationId);
        next.annotations.splice(index, 1);
        deleted += 1;
      }
    }
    state.sources = next;
    compensateShelf(context, 'restore the source annotations', state, before, options.ledger);
    const parts = [
      created.length === 0 ? undefined : `${created.length} created`,
      updated === 0 ? undefined : `${updated} updated`,
      deleted === 0 ? undefined : `${deleted} deleted`,
    ].filter((part) => part !== undefined).join(', ');
    context.report({
      affected: [],
      summary: context.issuedBy === 'agent' ? `the agent’s source annotation change (${parts})` : `changed source annotations (${parts})`,
    });
    return { created, updated, deleted };
  };
}


function patchSource(source: Source, patch: SourceSetMetaParams['patch'], stamp: string): Source {
  const next: Record<string, unknown> = { ...source, updatedAt: stamp };
  for (const key of ['authors', 'year', 'bibliographyKey', 'tags'] as const) {
    const value = patch[key];
    if (value === undefined) continue;
    if (value === null) delete next[key];
    else next[key] = Array.isArray(value) ? [...value] : value;
  }
  if (patch['url'] !== undefined) {
    const origin: Record<string, unknown> = { ...source.origin };
    if (patch['url'] === null) delete origin['url'];
    else origin['url'] = patch['url'];
    next['origin'] = origin;
  }
  return next as Source;
}

export function sourceRenameApply(options: SourceApplyOptions): SourceApply<SourceRenameParams> {
  return (state, params, context) => {
    const shelf = shelfOf(state);
    const valid = sourceValidationCommands.sourceRename.validate(params, state);
    if (!valid.ok) throw new ApplyRefusal(valid.error);
    params = valid.value;
    const before = cloneShelf(shelf);
    const stamp = new Date(options.clock.now()).toISOString();
    const next = cloneShelf(shelf);
    const index = next.sources.findIndex((source) => source.id === params.sourceId);
    next.sources[index] = { ...next.sources[index]!, title: params.title, updatedAt: stamp };
    state.sources = next;
    compensateShelf(context, 'restore the source title', state, before, options.ledger);
    context.report({ affected: [], summary: context.issuedBy === 'agent' ? `the agent’s rename of the source to “${params.title}”` : `renamed the source to "${params.title}"` });
    return { sourceId: params.sourceId, title: params.title };
  };
}

export function sourceSetMetaApply(options: SourceApplyOptions): SourceApply<SourceSetMetaParams> {
  return (state, params, context) => {
    const shelf = shelfOf(state);
    const valid = sourceValidationCommands.sourceSetMeta.validate(params, state);
    if (!valid.ok) throw new ApplyRefusal(valid.error);
    params = valid.value;
    const before = cloneShelf(shelf);
    const stamp = new Date(options.clock.now()).toISOString();
    const next = cloneShelf(shelf);
    const index = next.sources.findIndex((source) => source.id === params.sourceId);
    next.sources[index] = patchSource(next.sources[index]!, params.patch, stamp);
    state.sources = next;
    compensateShelf(context, 'restore the source details', state, before, options.ledger);
    const changed = (['authors', 'year', 'bibliographyKey', 'tags', 'url'] as const).filter((key) => params.patch[key] !== undefined);
    context.report({ affected: [], summary: context.issuedBy === 'agent' ? 'the agent’s source metadata change' : `changed source details (${changed.join(', ')})` });
    return { sourceId: params.sourceId, changed };
  };
}

export function sourceDeleteApply(options: SourceApplyOptions): SourceApply<SourceDeleteParams> {
  return (state, params, context) => {
    const shelf = shelfOf(state);
    const valid = sourceValidationCommands.sourceDelete.validate(params, state);
    if (!valid.ok) throw new ApplyRefusal(valid.error);
    params = valid.value;
    const source = shelf.sources.find((candidate) => candidate.id === params.sourceId);
    if (source === undefined) throw new Error(`no source "${params.sourceId}"`);
    const before = cloneShelf(shelf);
    const beforeResearch = state.research;
    const stamp = new Date(options.clock.now()).toISOString();
    const annotations = shelf.annotations.filter((annotation) => annotation.sourceId === params.sourceId).length;
    state.sources = {
      version: 1,
      sources: shelf.sources.filter((candidate) => candidate.id !== params.sourceId),
      annotations: shelf.annotations.filter((annotation) => annotation.sourceId !== params.sourceId),
    };
    // §5.4: the citations the writer confirmed go with the source, from the research records that held them, and a record
    // that lost one is stamped as updated, so the record list shows what the delete touched.
    const cited = beforeResearch === undefined ? [] : beforeResearch.records.filter((record) => record.citations.some((citation) => citation.sourceId === params.sourceId));
    if (beforeResearch !== undefined && cited.length > 0) {
      const citedIds = new Set(cited.map((record) => record.id));
      state.research = {
        version: 1,
        records: withoutSourceCitations(beforeResearch.records, params.sourceId).map((record) => (citedIds.has(record.id) ? { ...record, updatedAt: stamp } : record)),
      };
    }
    // One compensation per command (§5): the shelf and the research records come back together, and the sweep keeps the
    // re-extraction projections the captured shelf names while the undo group stands.
    compensateShelf(context, `put the source "${source.title}" back`, state, before, options.ledger, () => {
      state.research = beforeResearch;
    });
    context.report({
      affected: [],
      summary: context.issuedBy === 'agent'
        ? `the agent’s deletion of the source “${source.title}”`
        : `deleted the source "${source.title}"${annotations === 0 ? '' : ` and ${annotations} annotation${annotations === 1 ? '' : 's'}`}; its files stay on disk`,
    });
    return { sourceId: params.sourceId, removedAnnotations: annotations };
  };
}

export function sourceReanchorApply(options: SourceApplyOptions): SourceApply<SourceReanchorParams> {
  return (state, params, context) => {
    const shelf = shelfOf(state);
    const valid = sourceValidationCommands.sourceReanchor.validate(params, state);
    if (!valid.ok) throw new ApplyRefusal(valid.error);
    params = valid.value;
    const before = cloneShelf(shelf);
    const stamp = new Date(options.clock.now()).toISOString();
    const next = cloneShelf(shelf);
    const index = next.annotations.findIndex((annotation) => annotation.id === params.annotationId);
    next.annotations[index] = { ...next.annotations[index]!, anchor: params.anchor, updatedAt: stamp };
    state.sources = next;
    compensateShelf(context, 'restore the source anchor', state, before, options.ledger);
    context.report({ affected: [], summary: context.issuedBy === 'agent' ? 'the agent’s re-anchoring of a source annotation' : 're-anchored a source annotation' });
    return { annotationId: params.annotationId };
  };
}

/** Apply one source command through the lazy module, keeping the startup registration a single dynamic-import seam. */
export function apply(name: 'source.annotate' | 'source.rename' | 'source.setMeta' | 'source.delete' | 'source.reanchor', clock: CommandClock, state: ProjectState, params: unknown, context: ApplyContext, ledger?: UndoRetentionLedger): unknown {
  return sourceApplyFactories({ clock, ...(ledger === undefined ? {} : { ledger }) })[name](state, params as never, context);
}

/** The lazy applies by command name, so startup registration carries one lookup instead of two copies of the import seam. */
export function sourceApplyFactories(options: SourceApplyOptions): Record<'source.annotate' | 'source.rename' | 'source.setMeta' | 'source.delete' | 'source.reanchor', CommandApply> {
  return {
    'source.annotate': narrow(sourceAnnotateApply(options)),
    'source.rename': narrow(sourceRenameApply(options)),
    'source.setMeta': narrow(sourceSetMetaApply(options)),
    'source.delete': narrow(sourceDeleteApply(options)),
    'source.reanchor': narrow(sourceReanchorApply(options)),
  };
}


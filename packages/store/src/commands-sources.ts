/** The source shelf's metadata applies — sources-and-evidence.md §2.4. Artifact bytes never enter these commands. */

import {
  ApplyRefusal,
  type ApplyContext,
  type CommandApply,
  type SourceAnnotateParams,
  type SourceDeleteParams,
} from '@caotang/bus';
import { sourceValidationCommands } from '@caotang/bus/descriptors-sources-validate';
import { newId } from '@caotang/ids';
import type { SourceAnnotation, SourcesFileData } from '@caotang/sources';
import type { CommandClock } from './commands.js';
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

function compensateShelf(context: ApplyContext, label: string, state: ProjectState, before: SourcesFileData): void {
  context.undo.compensate(label, () => {
    state.sources = { version: 1, sources: [...before.sources], annotations: [...before.annotations] };
  });
}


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

export function sourceAnnotateApply(options: { clock: CommandClock }): SourceApply<SourceAnnotateParams> {
  return (state, params, context) => {
    const shelf = shelfOf(state);
    const valid = sourceValidationCommands.sourceAnnotate.validate(params, state);
    if (!valid.ok) throw new ApplyRefusal(valid.error);
    params = valid.value;
    // Preflight every id before the first write: a batch is one undoable gesture, never a partial one.
    for (const op of params.ops) {
      if (op.action === 'create' && !shelf.sources.some((source) => source.id === op.sourceId)) throw new Error(`no source "${op.sourceId}"`);
      if (op.action !== 'create' && !shelf.annotations.some((annotation) => annotation.id === op.annotationId)) throw new Error(`no annotation "${op.annotationId}"`);
    }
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
    compensateShelf(context, 'restore the source annotations', state, before);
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

export function sourceDeleteApply(): SourceApply<SourceDeleteParams> {
  return (state, params, context) => {
    const shelf = shelfOf(state);
    const valid = sourceValidationCommands.sourceDelete.validate(params, state);
    if (!valid.ok) throw new ApplyRefusal(valid.error);
    params = valid.value;
    const source = shelf.sources.find((candidate) => candidate.id === params.sourceId);
    if (source === undefined) throw new Error(`no source "${params.sourceId}"`);
    const before = cloneShelf(shelf);
    const annotations = shelf.annotations.filter((annotation) => annotation.sourceId === params.sourceId).length;
    state.sources = {
      version: 1,
      sources: shelf.sources.filter((candidate) => candidate.id !== params.sourceId),
      annotations: shelf.annotations.filter((annotation) => annotation.sourceId !== params.sourceId),
    };
    compensateShelf(context, `put the source "${source.title}" back`, state, before);
    context.report({
      affected: [],
      summary: context.issuedBy === 'agent'
        ? `the agent’s deletion of the source “${source.title}”`
        : `deleted the source "${source.title}"${annotations === 0 ? '' : ` and ${annotations} annotation${annotations === 1 ? '' : 's'}`}; its files stay on disk`,
    });
    return { sourceId: params.sourceId, removedAnnotations: annotations };
  };
}

/** Apply one source command through the lazy module, keeping the startup registration a single dynamic-import seam. */
export function apply(name: 'source.annotate' | 'source.delete', clock: CommandClock, state: ProjectState, params: unknown, context: ApplyContext): unknown {
  return sourceApplyFactories({ clock })[name](state, params as never, context);
}

/** The lazy applies by command name, so startup registration carries one lookup instead of two copies of the import seam. */
export function sourceApplyFactories(options: { clock: CommandClock }): Record<'source.annotate' | 'source.delete', CommandApply> {
  return {
    'source.annotate': narrow(sourceAnnotateApply(options)),
    'source.delete': narrow(sourceDeleteApply()),
  };
}


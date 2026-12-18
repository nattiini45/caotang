/**
 * The closed top-level key sets (command-bus.md §9) of the commands whose descriptor does not yet carry its own `params`. An undeclared
 * key is refused, never dropped (§2's "schema-validated"). `DECLARED_PARAMS` (registry.ts) reads a descriptor's `params` first and
 * this table second; a row moves onto its descriptor and out of here.
 *
 * The descriptor is the preferred home: a command written with `defineCommand` declares its key list beside its `validate`, so the
 * list and the reader cannot drift apart. A row here is the older form and is typed `Partial<Record<CommandName, ...>>`, so
 * `DECLARED_PARAMS` throws for a name that declares no keys in either place rather than leaving a silent hole in the surface.
 */

import type { CommandName } from './command.js';

export const DECLARED_ROWS = {
  'extension.install': ['stagingId'],
  'extension.setEnabled': ['name', 'enabled'],
  'extension.remove': ['name'],
  'project.rename': ['title'],
  'project.restoreRun': ['runId'],
  'project.setMetadata': ['patch'],
  'project.importAsset': ['stagingId', 'target'],
  'vocabulary.upsert': ['kind', 'id', 'name', 'color'],
  'vocabulary.remove': ['kind', 'id'],
  'recipe.save': ['name', 'includeRootIds', 'format', 'templateId', 'options'],
  'recipe.delete': ['name'],
  'binder.saveFilter': ['filter'],
  'binder.deleteFilter': ['filterId'],
  'project.saveGoal': ['goal'],
  'project.deleteGoal': ['goalId'],
  'shot.importImage': ['nodeId', 'stagingId'],
  'shot.importImages': ['items'],
  'screenplay.import': ['format', 'text', 'parentId', 'codex'],
  'dialogue.importInk': ['containers', 'parentId'],
  'dialogue.setMeta': ['nodeId', 'patch'],
  'script.setShowMeta': ['nodeId', 'patch'],
  'script.setEpisodeMeta': ['nodeId', 'patch'],
  'skill.import': ['stagingId'],
  'skill.write': ['name', 'path', 'text'],
  'skill.delete': ['name'],
  'skill.setEnabled': ['name', 'enabled'],
  'timeline.apply': ['ops', 'label'],
  'project.setCalendar': ['calendar', 'lens'],
  'asset.import': ['stagingId', 'links', 'caption', 'alt', 'source', 'largePhotos'],
  'asset.importBatch': ['items', 'largePhotos'],
  'asset.setMeta': ['assetId', 'patch', 'expect'],
  'asset.transcribe': ['into', 'pages', 'title'],
  'asset.setLinkMeta': ['linkId', 'patch', 'expect'],
  'asset.link': ['assetId', 'target', 'role', 'note'],
  'asset.unlink': ['linkId'],
  'asset.makeDocumentLevel': ['linkId'],
  'asset.repin': ['linkId', 'selection'],
  'asset.reorderLinks': ['target', 'orderedIds'],
  'asset.delete': ['assetId'],
  'asset.sweep': [],
  'asset.relink': ['pairs'],
  'asset.storeWorkingCopies': ['assetIds'],
  'source.import': ['stagingId', 'fileName', 'via'],
  'source.importBatch': ['items'],
  'source.annotate': ['ops'],
  'source.rename': ['sourceId', 'title'],
  'source.setMeta': ['sourceId', 'patch'],
  'source.delete': ['sourceId', 'deleteCitations'],
  'source.retext': ['sourceId', 'stagingId'],
  'source.reanchor': ['annotationId', 'anchor'],
  'comic.createBook': ['parentId', 'title', 'settings', 'pages'],
  'comic.setBook': ['nodeId', 'stored', 'expect'],
  'comic.setPage': ['nodeId', 'stored', 'expect'],
  'comic.setScript': ['nodeId', 'scriptDocId', 'expect'],
  'comic.scriptFromPages': ['nodeId', 'expectedRevision'],
  'comic.derive': ['nodeId', 'doc', 'expectedRevision', 'expect'],
  'comic.letter': ['nodeId', 'doc', 'expectedRevision', 'expect', 'panel', 'line'],
  'project.setInstructions': ['text', 'expectedDigest'],
  'memory.write': ['slug', 'type', 'title', 'body', 'expectedDigest'],
  'memory.forget': ['slug'],
  'macro.save': ['macro'],
  'macro.delete': ['macroId'],
  'hook.save': ['hook'],
  'hook.delete': ['hookId'],
  'codex.importBatch': ['entries', 'pages', 'parentId'],
  'binder.importTree': ['parentId', 'nodes', 'vocabulary', 'termColors', 'codex', 'pictures', 'goals'],
  'hall.apply': ['hall', 'codexTypeLabels', 'nodes', 'vocabulary', 'recipes', 'instructions', 'hooks', 'filters', 'goal', 'codex', 'skills'],
  'hall.clear': [],
} as const satisfies Partial<Record<CommandName, readonly string[]>>;

export type DeclaredRowName = keyof typeof DECLARED_ROWS;

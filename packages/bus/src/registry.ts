/**
 * The registry — [command-bus.md §9](docs/architecture/command-bus.md): one record per name holding a descriptor and, once built, its
 * implementation, both reachable from one lookup. A descriptor-only entry is representable and `resolveCommand` refuses it loudly
 * (docs/decisions.md): `apply` stays off the descriptor the harness pre-validates, and one map keeps §9's set from splitting in two.
 */

import { err, ok, type CommandError, type Result } from './result.js';
import { COMMAND_NAMES, type CommandName, type CommandRegistry, type ViewCommandName } from './command.js';
import * as descriptors from './descriptors.js';
import * as extensionCommands from './descriptors-extensions.js';
import * as projectDescriptors from './descriptors-project.js';
import * as furnitureDescriptors from './descriptors-furniture.js';
import {
  coherenceAddKnowledgeFact,
  coherenceDiscardRun,
  coherenceEditKnowledgeFact,
  coherenceRemoveKnowledgeFact,
} from './descriptors-coherence.js';
import * as shotImageDescriptors from './descriptors-shot-image.js';
import * as avScriptDescriptors from './descriptors-av-script.js';
import * as scriptDescriptors from './descriptors-script.js';
import * as skillDescriptors from './descriptors-skills.js';
import { timelineApply } from './descriptors-timeline.js';
import * as pictureDescriptors from './descriptors-pictures.js';
import { sourceCommands } from './descriptors-sources.js';
import * as transcriptionDescriptors from './descriptors-transcription.js';
import * as comicDescriptors from './descriptors-comic.js';
import * as calendarDescriptors from './descriptors-calendar.js';
import * as agentFileDescriptors from './descriptors-agent-files.js';
import * as hookDescriptors from './descriptors-hooks.js';
import * as codexImportDescriptors from './descriptors-codex-import.js';
import * as importTreeDescriptors from './descriptors-import.js';
import { hallApply, hallClear } from './descriptors-halls.js';
import * as macroDescriptors from './descriptors-macros.js';
import { projectRestoreRun } from './descriptors-run-restore.js';
import {
  viewSetActiveDocApply,
  viewSetCorkboardScopeApply,
  viewSetExpandedApply,
  viewSetScrollApply,
  viewSetSelectionApply,
} from './view.js';
import { HINT_READ_TREE } from './params.js';
import { DECLARED_ROWS } from './declared-rows.js';

/** Every command's descriptor. A mapped type over the closed set, so a name in `COMMAND_NAMES` with no entry here does not compile. */
const DESCRIPTORS: { readonly [K in CommandName]: CommandRegistry[K]['descriptor'] } = {
  'binder.create': descriptors.binderCreate,
  'binder.move': descriptors.binderMove,
  'binder.rename': descriptors.binderRename,
  'binder.setMeta': descriptors.binderSetMeta,
  'binder.setSynopsis': descriptors.binderSetSynopsis,
  'binder.setPublish': descriptors.binderSetPublish,
  'notes.set': descriptors.notesSet,
  'notes.append': descriptors.notesAppend,
  'doc.write': descriptors.docWrite,
  'editor.insert': descriptors.editorInsert,
  'editor.replaceRange': descriptors.editorReplaceRange,
  'codex.upsert': descriptors.codexUpsert,
  'codex.attach': descriptors.codexAttach,
  'export.compile': descriptors.exportCompile,
  'export.compileSelection': descriptors.exportCompileSelection,
  'project.deleteNode': descriptors.projectDeleteNode,
  'view.setSelection': descriptors.viewSetSelection,
  'view.setActiveDoc': descriptors.viewSetActiveDoc,
  'view.setScroll': descriptors.viewSetScroll,
  'view.setExpanded': descriptors.viewSetExpanded,
  'view.setCorkboardScope': descriptors.viewSetCorkboardScope,
  'coherence.setSceneMeta': descriptors.coherenceSetSceneMeta,
  'coherence.setFindingStatus': descriptors.coherenceSetFindingStatus,
  'coherence.discardRun': coherenceDiscardRun,
  'coherence.addKnowledgeFact': coherenceAddKnowledgeFact,
  'coherence.editKnowledgeFact': coherenceEditKnowledgeFact,
  'coherence.removeKnowledgeFact': coherenceRemoveKnowledgeFact,
  'mcp.invoke': descriptors.mcpInvoke,
  'mcp.readResource': descriptors.mcpReadResource,
  'storyboard.create': descriptors.storyboardCreate,
  'shot.create': descriptors.shotCreate,
  'shot.setMeta': descriptors.shotSetMeta,
  'project.rename': projectDescriptors.projectRename,
  'project.restoreRun': projectRestoreRun,
  'project.setMetadata': projectDescriptors.projectSetMetadata,
  'project.importAsset': projectDescriptors.projectImportAsset,
  'vocabulary.upsert': projectDescriptors.vocabularyUpsert,
  'vocabulary.remove': projectDescriptors.vocabularyRemove,
  'recipe.save': projectDescriptors.recipeSave,
  'recipe.delete': projectDescriptors.recipeDelete,
  'binder.saveFilter': furnitureDescriptors.binderSaveFilter,
  'binder.deleteFilter': furnitureDescriptors.binderDeleteFilter,
  'project.saveGoal': furnitureDescriptors.projectSaveGoal,
  'project.deleteGoal': furnitureDescriptors.projectDeleteGoal,
  'shot.importImage': shotImageDescriptors.shotImportImage,
  'shot.importImages': shotImageDescriptors.shotImportImages,
  'screenplay.import': scriptDescriptors.screenplayImport,
  'dialogue.importInk': scriptDescriptors.dialogueImportInk,
  'dialogue.setMeta': scriptDescriptors.dialogueSetMeta,
  'script.setShowMeta': avScriptDescriptors.scriptSetShowMeta,
  'script.setEpisodeMeta': avScriptDescriptors.scriptSetEpisodeMeta,
  'skill.import': skillDescriptors.skillImport,
  'skill.write': skillDescriptors.skillWrite,
  'skill.delete': skillDescriptors.skillDelete,
  'skill.setEnabled': skillDescriptors.skillSetEnabled,
  'extension.install': extensionCommands.extensionInstall,
  'extension.setEnabled': extensionCommands.extensionSetEnabled,
  'extension.remove': extensionCommands.extensionRemove,
  'timeline.apply': timelineApply,
  'project.setCalendar': calendarDescriptors.projectSetCalendar,
  'asset.import': pictureDescriptors.pictureCommands.assetImport,
  'asset.importBatch': pictureDescriptors.pictureCommands.assetImportBatch,
  'asset.setMeta': pictureDescriptors.pictureCommands.assetSetMeta,
  'asset.transcribe': transcriptionDescriptors.assetTranscribeDescriptor,
  'asset.setLinkMeta': pictureDescriptors.pictureCommands.assetSetLinkMeta,
  'asset.link': pictureDescriptors.pictureCommands.assetLink,
  'asset.unlink': pictureDescriptors.pictureCommands.assetUnlink,
  'asset.makeDocumentLevel': pictureDescriptors.pictureCommands.assetMakeDocumentLevel,
  'asset.repin': pictureDescriptors.pictureCommands.assetRepin,
  'asset.reorderLinks': pictureDescriptors.pictureCommands.assetReorderLinks,
  'asset.delete': pictureDescriptors.pictureCommands.assetDelete,
  'asset.sweep': pictureDescriptors.pictureCommands.assetSweep,
  'asset.relink': pictureDescriptors.pictureCommands.assetRelink,
  'asset.storeWorkingCopies': pictureDescriptors.pictureCommands.assetStoreWorkingCopies,
  'source.import': sourceCommands.sourceImport,
  'source.importBatch': sourceCommands.sourceImportBatch,
  'source.annotate': sourceCommands.sourceAnnotate,
  'source.rename': sourceCommands.sourceRename,
  'source.setMeta': sourceCommands.sourceSetMeta,
  'source.delete': sourceCommands.sourceDelete,
  'source.retext': sourceCommands.sourceRetext,
  'source.reanchor': sourceCommands.sourceReanchor,
  'comic.createBook': comicDescriptors.comicCreateBook,
  'comic.setBook': comicDescriptors.comicSetBook,
  'comic.setPage': comicDescriptors.comicSetPage,
  'comic.setScript': comicDescriptors.comicSetScript,
  'comic.scriptFromPages': comicDescriptors.comicScriptFromPages,
  'comic.derive': comicDescriptors.comicDerive,
  'comic.letter': comicDescriptors.comicLetter,
  'project.setInstructions': agentFileDescriptors.projectSetInstructions,
  'memory.write': agentFileDescriptors.memoryWrite,
  'memory.forget': agentFileDescriptors.memoryForget,
  'macro.save': macroDescriptors.macroSave,
  'macro.delete': macroDescriptors.macroDelete,
  'hook.save': hookDescriptors.hookSave,
  'hook.delete': hookDescriptors.hookDelete,
  'codex.importBatch': codexImportDescriptors.codexImportBatch,
  'binder.importTree': importTreeDescriptors.binderImportTree,
  'hall.apply': hallApply,
  'hall.clear': hallClear,
};

/**
 * The only applies the bus owns: view state is ephemeral (§2). Every project command's apply is the store's, handed over through
 * `createProjectCommandRegistry()`, so `resolveCommand`'s refusal below is the correct answer for an app that forgets to substitute it.
 */
const VIEW_APPLIES: { readonly [K in ViewCommandName]: NonNullable<CommandRegistry[K]['apply']> } = {
  'view.setSelection': viewSetSelectionApply,
  'view.setActiveDoc': viewSetActiveDocApply,
  'view.setScroll': viewSetScrollApply,
  'view.setExpanded': viewSetExpandedApply,
  'view.setCorkboardScope': viewSetCorkboardScopeApply,
};

/** A fresh registration per name, over the shared descriptors, in §9's order. */
export function buildRegistry(): CommandRegistry {
  return Object.fromEntries(
    COMMAND_NAMES.map((name) => {
      const apply = (VIEW_APPLIES as Partial<Record<CommandName, unknown>>)[name];
      return [name, apply === undefined ? { descriptor: DESCRIPTORS[name] } : { descriptor: DESCRIPTORS[name], apply }];
    }),
  ) as CommandRegistry;
}

export const COMMAND_REGISTRY: CommandRegistry = buildRegistry();

/**
 * Every top-level key §9 declares for each name, in §9's order: a descriptor's own `params`, else its row in declared-rows.ts.
 * `test/registry.test.ts` compares the table with §9, and the three `view.*` "various" rows are declared only here.
 */
export const DECLARED_PARAMS: Readonly<Record<CommandName, readonly string[]>> = Object.fromEntries(
  COMMAND_NAMES.map((name) => {
    const declared = DESCRIPTORS[name].params ?? (DECLARED_ROWS as Partial<Record<CommandName, readonly string[]>>)[name];
    if (declared === undefined) throw new Error(`${name} declares no params: give its descriptor a params list`);
    return [name, declared];
  }),
) as Record<CommandName, readonly string[]>;

/** What `resolveIn` hands back: the entry, with the `apply` its own check proved is there. */
export type ResolvedRegistration<K extends CommandName> = CommandRegistry[K] & {
  readonly apply: NonNullable<CommandRegistry[K]['apply']>;
};

export function isCommandName(value: string): value is CommandName {
  return (COMMAND_NAMES as readonly string[]).includes(value);
}

/** The registered names, in §9's order. */
export function registeredNames(): CommandName[] {
  return [...COMMAND_NAMES];
}

/** One lookup, for anything that needs to know a command (the harness pre-validating a plan): an entry whether or not its effect has landed. */
export function lookupIn<K extends CommandName>(
  registry: CommandRegistry,
  name: K,
): Result<CommandRegistry[K], CommandError> {
  if (!isCommandName(name)) {
    return err({
      code: 'not-found',
      message: `"${name}" is not a v0.1 command`,
      target: name,
      correctiveHint: `valid v0.1 commands: ${COMMAND_NAMES.join(', ')}`,
    });
  }
  return ok(registry[name]);
}

export function lookupCommand<K extends CommandName>(
  name: K,
): Result<CommandRegistry[K], CommandError> {
  return lookupIn(COMMAND_REGISTRY, name);
}

/**
 * The dispatch gate: a registered name with no implementation is refused in prose naming the command and saying nothing was written
 * (§3, §7), and the result carries the `apply` this check proved is there.
 */
export function resolveIn<K extends CommandName>(
  registry: CommandRegistry,
  name: K,
): Result<ResolvedRegistration<K>, CommandError> {
  const found = lookupIn(registry, name);
  if (!found.ok) return found;
  if (found.value.apply === undefined) {
    return err({
      code: 'internal',
      message: `"${name}" is registered but has no implementation in this build, so the bus refused it. It was not dispatched and nothing was written.`,
      target: name,
      correctiveHint: `do not retry ${name} — tell the user this action is not available in this build, and report what you set out to do instead`,
    });
  }
  return ok(found.value as ResolvedRegistration<K>);
}

export function resolveCommand<K extends CommandName>(
  name: K,
): Result<ResolvedRegistration<K>, CommandError> {
  return resolveIn(COMMAND_REGISTRY, name);
}

export { HINT_READ_TREE };

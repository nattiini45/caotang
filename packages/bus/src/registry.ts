/**
 * The registry — one lookup, descriptor and implementation side by side.
 *
 * [command-bus.md §9](docs/architecture/command-bus.md) closes the v0.1 name
 * set; docs/decisions.md decided what an entry in it
 * *is*: one record holding a descriptor and an implementation together, both
 * reachable from one lookup, with the descriptor-only state **representable**
 * because `export.compile`'s effect is seven milestones away — and made *safe*
 * by `resolveCommand` refusing that state loudly.
 *
 * Three shapes were rejected there and the reasons still hold:
 *   - `apply` inside `CommandDescriptor` — puts a stateful effect on the object
 *     the harness pre-validates, next to §2's pure `validate`.
 *   - two maps, one for descriptors and one for implementations — makes the
 *     half-built state easy to create and splits §9's 18 names into two sets
 *     that can disagree.
 *   - omitting `export.compile` until an exporter exists — makes §9's closed set a
 *     lie in the one file whose job is to be the closed set. (Both export names are
 *     in that position: `export.compile` and `export.compileSelection` — the
 *     whole-manuscript / a-part split.)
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
import { researchCommands, sourceCommands } from './descriptors-sources.js';
import * as transcriptionDescriptors from './descriptors-transcription.js';
import * as comicDescriptors from './descriptors-comic.js';
import * as calendarDescriptors from './descriptors-calendar.js';
import * as agentFileDescriptors from './descriptors-agent-files.js';
import * as hookDescriptors from './descriptors-hooks.js';
import * as codexImportDescriptors from './descriptors-codex-import.js';
import * as importTreeDescriptors from './descriptors-import.js';
import { hallApply, hallClear } from './descriptors-halls.js';
import * as macroDescriptors from './descriptors-macros.js';
import * as reviewDescriptors from './descriptors-review.js';
import { projectRestoreRun } from './descriptors-run-restore.js';
import {
  viewSetActiveDocApply,
  viewSetCorkboardScopeApply,
  viewSetExpandedApply,
  viewSetScrollApply,
  viewSetSelectionApply,
} from './view.js';
import { refusal } from './refusal.js';

/**
 * The table. `CommandRegistry` is a mapped type over the closed set, so a name
 * in `COMMAND_NAMES` with no entry here is a **compile error** — the set cannot
 * drift open without the type system noticing, and a name here that §9 does not
 * list fails the spec-parity test in `test/registry.test.ts`.
 *
 * **The applies live elsewhere**: §1 says the bus does not own project state, so
 * a project command's apply is the store's — the `inverse` names in
 * `packages/store/src/commands.ts`, the `compensable` text family and
 * `codex.upsert` + `project.deleteNode` beside it, and the rest through
 * `createProjectCommandRegistry()`, which `execute()` takes as its third
 * parameter. **The only applies this file owns are the five `view.*` names** in
 * `VIEW_APPLIES` below: §2 defines their effect as ephemeral view state, so they
 * need no store and are the pipeline's non-vacuous case. So for a project name
 * `resolveCommand`'s refusal below is the **correct** answer, not a gap — and it
 * is what an app that forgets to substitute the registry sees.
 */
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
  // The run history's removal, and the knowledge facts. Descriptors in descriptors-coherence.ts, applies in the store (commands-coherence.ts).
  'coherence.discardRun': coherenceDiscardRun,
  'coherence.addKnowledgeFact': coherenceAddKnowledgeFact,
  'coherence.editKnowledgeFact': coherenceEditKnowledgeFact,
  'coherence.removeKnowledgeFact': coherenceRemoveKnowledgeFact,
  // The external-call commands. Descriptor only: their applies reach a server (or the writer's picked resource), so the store
  // registry injects them with the client's own descriptor (`ProjectCommandOptions.mcpInvoke`).
  'mcp.invoke': descriptors.mcpInvoke,
  'mcp.readResource': descriptors.mcpReadResource,
  // The storyboard module's shot commands (storyboard.md §3.1). Descriptors here; the applies are
  // the store registry's, injected with the storyboard module's guards (`ProjectCommandOptions.shots`).
  'storyboard.create': descriptors.storyboardCreate,
  'shot.create': descriptors.shotCreate,
  'shot.setMeta': descriptors.shotSetMeta,
  // The project block, the saved recipes, the vocabulary and the cover import. Descriptors here; the applies are
  // the store's (`createProjectCommandRegistry`, commands-project.ts), and `project.importAsset` needs its staged bytes.
  'project.rename': projectDescriptors.projectRename,
  'project.restoreRun': projectRestoreRun,
  'project.setMetadata': projectDescriptors.projectSetMetadata,
  'project.importAsset': projectDescriptors.projectImportAsset,
  'vocabulary.upsert': projectDescriptors.vocabularyUpsert,
  'vocabulary.remove': projectDescriptors.vocabularyRemove,
  'recipe.save': projectDescriptors.recipeSave,
  'recipe.delete': projectDescriptors.recipeDelete,
  // The saved-filter and project-goal descriptors (binder-filters §5, goals-progress §4). The applies
  // are the store's, injected through `createProjectCommandRegistry`, so these are descriptor-only here.
  'binder.saveFilter': furnitureDescriptors.binderSaveFilter,
  'binder.deleteFilter': furnitureDescriptors.binderDeleteFilter,
  'project.saveGoal': furnitureDescriptors.projectSaveGoal,
  'project.deleteGoal': furnitureDescriptors.projectDeleteGoal,
  // Storyboard: the shot's image import. Descriptor only; its apply is the store's (`commands-shot-image.ts`).
  'shot.importImage': shotImageDescriptors.shotImportImage,
  'shot.importImages': shotImageDescriptors.shotImportImages,
  // The two imports and the container settings (screenplay.md §2.2, dialogue-narrative.md §2.1, §4). The applies
  // are the store's (`commands-script.ts`), injected through `createProjectCommandRegistry`, so these are descriptor-only here.
  'screenplay.import': scriptDescriptors.screenplayImport,
  'dialogue.importInk': scriptDescriptors.dialogueImportInk,
  'dialogue.setMeta': scriptDescriptors.dialogueSetMeta,
  // The AV script's show and episode settings (av-script.md §2). Descriptor only; the applies are the store's (`commands-script.ts`).
  'script.setShowMeta': avScriptDescriptors.scriptSetShowMeta,
  'script.setEpisodeMeta': avScriptDescriptors.scriptSetEpisodeMeta,
  // The project's skills (extensibility.md §10). User-only: every descriptor is `agentRisk: 'never'`. The applies are the store's
  // (`commands-skills.ts`), and `skill.import` is registered only when the host injects its staging.
  'skill.import': skillDescriptors.skillImport,
  'skill.write': skillDescriptors.skillWrite,
  'skill.delete': skillDescriptors.skillDelete,
  'skill.setEnabled': skillDescriptors.skillSetEnabled,
  // The writer's extension three (extensions.md §4). Descriptors only, like `mcp.invoke`: an extension lives in app scope, so the
  // host injects the applies, and no store registry carries them.
  'extension.install': extensionCommands.extensionInstall,
  'extension.setEnabled': extensionCommands.extensionSetEnabled,
  'extension.remove': extensionCommands.extensionRemove,
  // The timeline batch (timeline.md §4.3). Descriptor only; its apply is the store's (`commands-timeline.ts`).
  'timeline.apply': timelineApply,
  // The calendar setting is manifest state, so only its descriptor lives here; the store attaches the apply.
  'project.setCalendar': calendarDescriptors.projectSetCalendar,
  // The picture registry (pictures.md §2.4). Descriptors only; the applies are the store's (`commands-pictures.ts`), and the imports are registered only when the host injects its asset port.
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
  // The storage-management three (pictures.md §6.3, §6.5, §6.6.1). Descriptors only; the applies are the store's
  // (commands-pictures.ts), wired when the host injects the asset port — the sweep also its deletion port.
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
  'research.save': researchCommands.researchSave,
  'research.gap': researchCommands.researchGap,
  // The comic track (comics.md §3.2). Descriptors only; the applies are the store's (`commands-comic.ts`).
  'comic.createBook': comicDescriptors.comicCreateBook,
  'comic.setBook': comicDescriptors.comicSetBook,
  'comic.setPage': comicDescriptors.comicSetPage,
  'comic.setScript': comicDescriptors.comicSetScript,
  'comic.scriptFromPages': comicDescriptors.comicScriptFromPages,
  'comic.derive': comicDescriptors.comicDerive,
  'comic.letter': comicDescriptors.comicLetter,
  // The agent's files (context-assembly.md §2, layer LI). The applies are the store's (`commands-agent-files.ts`).
  'project.setInstructions': agentFileDescriptors.projectSetInstructions,
  'memory.write': agentFileDescriptors.memoryWrite,
  'memory.forget': agentFileDescriptors.memoryForget,
  // The writer's macros (extensibility.md §10). User-only: both descriptors are `agentRisk: 'never'`. The applies are the store's (`commands-macros.ts`).
  'macro.save': macroDescriptors.macroSave,
  'macro.delete': macroDescriptors.macroDelete,
  // The writer's hooks (hooks.md). User-only: both descriptors are `agentRisk: 'never'`. The applies are the store's (`commands-hooks.ts`).
  'hook.save': hookDescriptors.hookSave,
  'hook.delete': hookDescriptors.hookDelete,
  // The writer's batch import of codex entries (codex.md §7.1). Descriptor only; the apply is the store's (`commands-codex-import.ts`).
  'codex.importBatch': codexImportDescriptors.codexImportBatch,
  // The commit of the shared import preview (import-preview.md §5). Descriptor only; the apply is the store's (`commands-import.ts`).
  'binder.importTree': importTreeDescriptors.binderImportTree,
  'hall.apply': hallApply,
  'hall.clear': hallClear,
  // A document's pending review (review.md, issue #439). Descriptor only; the apply is the store's (`commands-review.ts`).
  'review.set': reviewDescriptors.reviewSet,
};

/**
 * The only applies the bus owns: view state is ephemeral (§2). Every project command's apply is the store's, handed over through
 * `createProjectCommandRegistry()`, so `resolveCommand`'s refusal below is the correct answer for an app that forgets to substitute it.
 * Keeping them in their own table is what lets `buildRegistry` stamp `apply` only on the names that have one.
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
 * Every top-level key §9 declares for each name, in §9's order — **the accepted
 * surface, stated once**, now derived: every descriptor carries its own `params`
 * list, and a name that declares none throws at build time (the
 * `Record<CommandName, …>` return still makes a missing name a compile error).
 *
 * ## What this is for
 *
 * `test/registry.test.ts` reads §9's Params column out of the spec and compares
 * it against the key set of a *successful* `validate` payload. That measures
 * what **survived**, so a key a descriptor *accepted and dropped* is invisible
 * to it; this table closes that seam. Measured on `binder.rename`:
 * `{nodeId, title, order: 99}` came back `{nodeId, title}`, green.
 *
 * A silent drop is the worst outcome available here, and `codex.upsert`'s
 * `origin` is why it is worse than a typo. codex.md §2 makes provenance load-bearing —
 * hand-authored outranks agent-inferred, so a wrong `origin` changes which entry
 * is canon — and the harness owns it from `context.issuedBy`. An agent that
 * passes `origin: 'agent'` and is silently ignored has been *told* it set
 * something it did not set. A refusal says so.
 *
 * ## Why §2's word "schema-validated" is the authority
 *
 * §2's envelope block types `params: object;` and annotates it
 * *"flat, enum-constrained, **schema-validated**"*. A schema validation is what
 * refuses an unknown key; a hand-written reader that picks the fields it knows is
 * the thing that annotation rules out. §9's Params column is that schema.
 *
 * ## One table, and it is typed so it cannot fall behind
 *
 * Every name's row lives on its own descriptor — so a name added to
 * `COMMAND_NAMES` without a key list throws from this table, and a key list
 * typed into seventeen `validate` functions instead would be the fifth
 * hand-written copy of §9's column that review exists to prevent.
 *
 * ## The three "various" rows
 *
 * §9 gives the `view.*` family the word `various` rather than a literal, so their
 * descriptors in `view.ts` state the minimum shapes directly and
 * `VARIOUS_PARAM_NAMES` (params.ts) spells out the three names for the test to
 * assert. They are held to the same rule as the rest of the set: a `view.*`
 * command refuses a key it does not declare. `registry.test.ts` asserts the count
 * is exactly three, so a fourth "various" row fails instead of joining a hole.
 */
export const DECLARED_PARAMS: Readonly<Record<CommandName, readonly string[]>> = Object.fromEntries(
  COMMAND_NAMES.map((name) => {
    const declared = DESCRIPTORS[name].params;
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

/**
 * One lookup, for anything that needs to *know* a command: the harness
 * pre-validating a plan reads descriptors only, and an entry is returned whether
 * or not its effect has landed.
 *
 * The registry is a parameter so `execute()` can run the same pipeline over
 * a registration that exists; the returned type is `CommandRegistry[K]`, which
 * carries **the state type that name's own apply takes** — `ViewState` for a
 * `view.*` name, `unknown` for the rest the bus does not type.
 */
export function lookupIn<K extends CommandName>(registry: CommandRegistry, name: K): Result<CommandRegistry[K], CommandError> {
  if (!isCommandName(name)) {
    const correctiveHint = `valid v0.1 commands: ${COMMAND_NAMES.join(', ')}`;
    return err(refusal('not-found', `"${name}" is not a v0.1 command`, { target: name, correctiveHint }));
  }
  return ok(registry[name]);
}

export function lookupCommand<K extends CommandName>(
  name: K,
): Result<CommandRegistry[K], CommandError> {
  return lookupIn(COMMAND_REGISTRY, name);
}

/**
 * The dispatch gate. A dispatch must go through here, and a registered name with
 * no implementation is **refused with a model-facing error** rather than
 * dispatched, crashed on, or half-run (docs/decisions.md
 * acceptance criterion; Delegated 3 for `export.compile`).
 *
 * §7's two rules are load-bearing on this path and are tested as such: the
 * message is prose naming the command, never a bare code, and it states that
 * nothing was written — §3's "failure at any step aborts with zero partial
 * effects", which is the property a caller actually has to trust.
 *
 * **`ResolvedRegistration` rather than the bare entry**, because the whole point
 * of resolving is that an `apply` exists: returning the optional field as-is
 * would force every caller — `execute()` included — to re-check what this
 * function just checked.
 */
export function resolveIn<K extends CommandName>(
  registry: CommandRegistry,
  name: K,
): Result<ResolvedRegistration<K>, CommandError> {
  const found = lookupIn(registry, name);
  if (!found.ok) return found;
  if (found.value.apply === undefined) {
    const message = `"${name}" is registered but has no implementation in this build, so the bus refused it. It was not dispatched and nothing was written.`;
    const correctiveHint = `do not retry ${name} — tell the user this action is not available in this build, and report what you set out to do instead`;
    return err(refusal('internal', message, { target: name, correctiveHint }));
  }
  return ok(found.value as ResolvedRegistration<K>);
}

export function resolveCommand<K extends CommandName>(
  name: K,
): Result<ResolvedRegistration<K>, CommandError> {
  return resolveIn(COMMAND_REGISTRY, name);
}

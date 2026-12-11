/**
 * Gestures, each one a single dispatch — ui-modules §2.2, §3.2, §4.1 mapped onto the
 * bus. Components call these; they do not build commands themselves, so the mapping
 * from a gesture to a command is in one file that can be read against the spec.
 *
 * Every function returns the bus's own result, so a caller can report a refusal in
 * the words the command chose, and a success can read what the apply produced.
 */

import type { CodexUpsertOp, CommandError, CommandParams, ExecutionOutcome, Result, VocabularyKind } from '@caotang/bus';
import type { ProjectState } from '@caotang/store';

import { dropRefusalText, newDocumentRefusalText, nodeById, planKeyboardMove, type DropPlan, type KeyboardStep } from '../app/binder-model.js';
import type { ProjectSession } from '../app/session.js';
import type { MediaCreateSpec } from '../media/create-menu.js';
import { defaultTitleOf } from '@caotang/i18n';
import type { Report } from './report.js';

export type Outcome = Result<ExecutionOutcome, CommandError>;

/** `binder.create`'s apply returns the new node's id; this checks that shape rather than trusting it. */
export function createdNodeId(outcome: Outcome): string | undefined {
  if (!outcome.ok) return undefined;
  const result = outcome.value.result;
  if (typeof result !== 'object' || result === null) return undefined;
  const id = (result as { nodeId?: unknown }).nodeId;
  return typeof id === 'string' ? id : undefined;
}

/**
 * Select one node. A document also becomes the active document (§2.5's "open in
 * editor" on a click), and a container becomes the corkboard's scope (§3.1).
 */
export function selectNode(session: ProjectSession, nodeId: string): void {
  session.dispatch('view.setSelection', { nodeIds: [nodeId] });
  const node = nodeById(session.state, nodeId);
  if (!node) return;
  if (node.type === 'document') {
    session.dispatch('view.setActiveDoc', { docId: nodeId });
  } else {
    session.dispatch('view.setCorkboardScope', { nodeId: node.id === 'manuscript' ? null : node.id });
  }
}

export function clearSelection(session: ProjectSession): void {
  session.dispatch('view.setSelection', { nodeIds: [] });
}

export function setExpanded(session: ProjectSession, nodeId: string, expanded: boolean): void {
  session.dispatch('view.setExpanded', { nodeId, expanded });
}

/** A new node. Its default title is the project language's "Untitled" (ui-modules §2.2, i18n.md §7.1); the caller may name it when the empty state already knows the name. */
export function createNode(
  session: ProjectSession,
  parentId: string,
  type: 'folder' | 'document',
  title = defaultTitleOf('document', session.state.manifest.project.language),
): Outcome {
  return session.dispatch('binder.create', { parentId, type, title });
}

/** A media node (media-track.md): a comic book is made with its first page, so the page view has something to show (comics.md §3.2). */
export function createFromSpec(session: ProjectSession, parentId: string, spec: MediaCreateSpec): Outcome {
  return spec.kind === 'comic'
    ? session.dispatch('comic.createBook', { parentId, title: spec.title, pages: 1 })
    : session.dispatch('binder.create', { parentId, type: spec.type, title: spec.title, ...(spec.kind === undefined ? {} : { kind: spec.kind }) });
}

/** The new node's id, or `undefined` when the create was refused, which is said in the status line. */
export function createdId(outcome: Outcome, report: Report): string | undefined {
  const id = createdNodeId(outcome);
  return succeeded(outcome, report) ? id : undefined;
}

/**
 * A folder or document from a New button or menu. The manuscript takes chapters only, so a document there is refused first, in words
 * that say what to do instead.
 */
export function newNode(session: ProjectSession, report: Report, parentId: string, type: 'folder' | 'document', title?: string): string | undefined {
  const refused = type === 'document' ? newDocumentRefusalText(parentId) : undefined;
  if (refused === undefined) return createdId(createNode(session, parentId, type, title), report);
  report({ text: refused, tone: 'error' });
  return undefined;
}

export function renameNode(session: ProjectSession, nodeId: string, title: string): Outcome {
  return session.dispatch('binder.rename', { nodeId, title });
}

/** A rename from a title field: an empty or unchanged title is not a rename, and the command would refuse the empty one. */
export function commitTitle(session: ProjectSession, report: Report, nodeId: string, text: string): void {
  const node = nodeById(session.state, nodeId);
  if (!node || text.length === 0 || text === node.title) return;
  succeeded(renameNode(session, nodeId, text), report);
}

export function deleteNode(session: ProjectSession, nodeId: string): Outcome {
  return session.dispatch('project.deleteNode', { nodeId });
}

/** `binder.move` with the plan the binder model computed — the command still validates it. */
export function moveNode(session: ProjectSession, nodeId: string, plan: Extract<DropPlan, { ok: true }>): Outcome {
  return session.dispatch('binder.move', { nodeId, newParentId: plan.newParentId, index: plan.index });
}

/** A drop the plan accepted: one `binder.move`, and the moved node stays selected so the next keystroke acts on it. */
export function dropMove(session: ProjectSession, report: Report, nodeId: string, plan: Extract<DropPlan, { ok: true }>): void {
  if (succeeded(moveNode(session, nodeId, plan), report)) session.dispatch('view.setSelection', { nodeIds: [nodeId] });
}

/**
 * A keyboard or menu move (ui-modules §2.5, §3.2): the same plan a drop makes. A move with nowhere to go says why in the status
 * line and changes nothing. True when the node moved, so the caller can keep it in focus.
 */
export function keyboardMove(session: ProjectSession, report: Report, nodeId: string, step: KeyboardStep): boolean {
  const plan = planKeyboardMove(session.state, nodeId, step);
  if (!plan.ok) {
    report({ text: dropRefusalText(plan.reason), tone: 'info' });
    return false;
  }
  return succeeded(moveNode(session, nodeId, plan), report);
}

export function setStatus(session: ProjectSession, nodeId: string, status: string | null): Outcome {
  return session.dispatch('binder.setMeta', { nodeId, patch: { status } });
}

export function setLabel(session: ProjectSession, nodeId: string, label: string | null): Outcome {
  return session.dispatch('binder.setMeta', { nodeId, patch: { label } });
}

/** The scene's export style (exporter.md §2): a style in `SCENE_STYLES`, or `null` to clear it. */
export function setSceneStyle(session: ProjectSession, nodeId: string, style: string | null): Outcome {
  return session.dispatch('binder.setMeta', { nodeId, patch: { style } });
}

export function addKeyword(session: ProjectSession, nodeId: string, keyword: string): Outcome {
  return session.dispatch('binder.setMeta', { nodeId, patch: { keywords_add: [keyword] } });
}

export function removeKeyword(session: ProjectSession, nodeId: string, keyword: string): Outcome {
  return session.dispatch('binder.setMeta', { nodeId, patch: { keywords_remove: [keyword] } });
}

export function setSynopsis(session: ProjectSession, nodeId: string, synopsis: string): Outcome {
  return session.dispatch('binder.setSynopsis', { nodeId, synopsis });
}

export function setNotes(session: ProjectSession, nodeId: string, notes: string): Outcome {
  return session.dispatch('notes.set', { nodeId, notes });
}

/** `binder.setPublish` for one field (web-publishing.md §2): the value, or `null` to clear it. */
export function setPublish(
  session: ProjectSession,
  nodeId: string,
  field: 'slug' | 'publishedAt' | 'tags' | 'canonical' | 'description' | 'layout',
  value: string | string[] | null,
): Outcome {
  return session.dispatch('binder.setPublish', { nodeId, patch: { [field]: value } });
}

/**
 * `codex.upsert` for one entry (codex.md §7): a create, or an update that names only the fields it changes. The
 * bus validates the whole op, so a refusal (a duplicate name, a limit) comes back as an error for the panel to say.
 */
export function saveEntry(session: ProjectSession, op: CodexUpsertOp): Outcome {
  return session.dispatch('codex.upsert', { entries: [op] });
}

/** `codex.attach` (codex.md §5): both lists are always given, so the change to the attachments is stated in full. */
export function attachEntry(
  session: ProjectSession,
  entryId: string,
  attachTo: readonly string[],
  detachFrom: readonly string[],
): Outcome {
  return session.dispatch('codex.attach', { entryId, attachTo: [...attachTo], detachFrom: [...detachFrom] });
}

/**
 * `export.compile` (exporter.md §5): the whole manuscript, in one of the formats the exporter writes. A recipe, when named,
 * supplies the options the compile reads (the title page, the contents, the author), so the dialog's controls are saved to
 * the recipe first and the compile names it. A prompt pack names its vendor template as `templateId` (exporter.md §5).
 */
export function compileManuscript(session: ProjectSession, format: string, recipeName?: string, templateId?: string, compileAnyway = false): Outcome {
  return session.dispatch('export.compile', {
    format,
    ...(recipeName === undefined ? {} : { recipeName }),
    ...(templateId === undefined ? {} : { templateId }),
  }, { compileAnyway });
}

/** `project.rename`: the project's title, which the title page and the EPUB's `dc:title` carry. */
export function renameProject(session: ProjectSession, title: string): Outcome {
  return session.dispatch('project.rename', { title });
}

/** `project.setMetadata` (epub-metadata.md): the author, language, ISBN and cover reference. A key left out is left alone. */
export function setProjectDetails(session: ProjectSession, patch: CommandParams['project.setMetadata']['patch']): Outcome {
  return session.dispatch('project.setMetadata', { patch });
}

/** `project.importAsset` for the cover is `session.importCover`, which stages the bytes first (session.ts). */

/**
 * `vocabulary.upsert` (project-format §2): a new term when `id` is absent, or the named term renamed and recoloured.
 * A status or label is the writer's to add, rename and recolour, so this is the only path that writes the vocabulary.
 */
export function saveTerm(
  session: ProjectSession,
  kind: VocabularyKind,
  term: { readonly id?: string; readonly name: string; readonly color: string },
): Outcome {
  return session.dispatch('vocabulary.upsert', { kind, ...term });
}

/** `vocabulary.remove`: drop a term. Nodes that held it lose it, and the undo puts it back where it was. */
export function removeTerm(session: ProjectSession, kind: VocabularyKind, id: string): Outcome {
  return session.dispatch('vocabulary.remove', { kind, id });
}

/** `recipe.save` (exporter.md §2): a named export configuration. Saving a name that exists replaces it. */
export function saveRecipe(session: ProjectSession, recipe: CommandParams['recipe.save']): Outcome {
  return session.dispatch('recipe.save', recipe);
}

/**
 * `export.compileSelection` (exporter.md §5): the nodes named, and nothing inferred from them. A recipe, when named, supplies the
 * options the part compiles with (the title page, the contents, the author and the character limit), as it does for a manuscript.
 */
export function compileSelection(
  session: ProjectSession,
  includeRootIds: readonly string[],
  format: string,
  recipeName?: string,
  templateId?: string,
  compileAnyway = false,
): Outcome {
  return session.dispatch('export.compileSelection', {
    includeRootIds: [...includeRootIds],
    format,
    ...(recipeName === undefined ? {} : { recipeName }),
    ...(templateId === undefined ? {} : { templateId }),
  }, { compileAnyway });
}

/** The first of the selection that still names a node, or `null`: a deleted node may linger in view state (bus view.ts). */
export function liveSelection(state: ProjectState, selection: readonly string[]): string | null {
  for (const id of selection) {
    if (nodeById(state, id)) return id;
  }
  return null;
}

/** True when the gesture went through; a refusal is said in the status line, in the command's own words. */
export function succeeded(outcome: Outcome, report: Report): boolean {
  if (outcome.ok) return true;
  report({ text: explain(outcome.error), tone: 'error' });
  return false;
}

/** A refusal's words, for the status line: what is wrong, then what to do, each as one sentence. */
export function explain(error: CommandError): string {
  const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);
  return error.correctiveHint
    ? `${sentence(error.message)} ${sentence(error.correctiveHint)}`
    : sentence(error.message);
}

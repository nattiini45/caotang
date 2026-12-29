// i18n: package-refs
/**
 * The wording of a turn's task items: one phrase per tool the app can plan or card (TASK_PHRASES), the generic phrase
 * for an external MCP tool built from its server key and alias, and the English rendering of a MessageRef. The table is
 * keyed by TaskToolName, so a registry row of that kind without a phrase here does not compile.
 */

import type { MessageRef } from '@caotang/i18n';

import { isToolName, type CoreToolName } from '../../metadata.js';
import type { CallParams } from '../../types.js';
import { LINE_BREAK } from './model.js';

/* ------------------------------------------------------------------ *
 * Phrases — one per tool, so an item reads as a sentence about its target.
 * ------------------------------------------------------------------ */

/** An item's two lines: the imperative one the list shows, and the present-tense one the header shows while it runs. */
export interface TaskPhrase {
  readonly content: string;
  readonly activeForm: string;
  /** I7: the same two lines as message references, so the app may render them in another language. */
  readonly contentRef?: MessageRef;
  readonly activeFormRef?: MessageRef;
}

export type TaskPhraseFn = (params: CallParams) => TaskPhrase;

/** The content and active-form references of one phrase. */
export type Lines = readonly [MessageRef, MessageRef];

const TARGET_CHARS = 40;

/** A document or entry name, cut so a long title cannot fill the header. The ref carries the cut name as its value. */
export function clipped(name: string): string {
  const trimmed = name.trim();
  return trimmed.length > TARGET_CHARS ? `${trimmed.slice(0, TARGET_CHARS - 1).trimEnd()}…` : trimmed;
}

function textOf(params: CallParams, key: string): string | undefined {
  const value = params[key];
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

function listOf(params: CallParams, key: string): readonly unknown[] {
  const value = params[key];
  return Array.isArray(value) ? value : [];
}

/** The two ICU forms these refs use: `{name}`, and `{count, plural, one {…} other {…}}` with `#` for the count. */
const ICU = /\{(\w+), plural, one \{([^{}]*)\} other \{([^{}]*)\}\}|\{(\w+)\}/g;

/** The English a ref renders as. One pass, so a value that holds braces is inserted as it is. */
export function english(ref: MessageRef): string {
  const values = ref.values ?? {};
  return ref.message.replace(ICU, (_match, count: string | undefined, one: string | undefined, other: string | undefined, name: string | undefined) =>
    count === undefined ? String(values[name ?? '']) : ((values[count] === 1 ? one : other) ?? '').replace('#', String(values[count])));
}

// Literal references at the call site keep every fixed phrase visible to catalogue extraction.
export const plain = (content: MessageRef, activeForm: MessageRef): TaskPhrase => ({ content: english(content), activeForm: english(activeForm), contentRef: content, activeFormRef: activeForm });

/** A phrase about the one thing `key` names (cut to `TARGET_CHARS` unless `cut` is false), or the bare phrase when the call names none. */
const about = (key: string, bare: Lines, named: (value: string) => Lines, cut = true): TaskPhraseFn => (params) => {
  const value = textOf(params, key);
  return plain(...(value === undefined ? bare : named(cut ? clipped(value) : value)));
};

/** A phrase about the list `key` holds: by count, by name when it is one string and `one` is given, or the bare phrase when it is empty. */
const listed = (key: string, none: Lines, many: (count: number) => Lines, one?: (name: string) => Lines): TaskPhraseFn => (params) => {
  const list = listOf(params, key);
  const only = list.length === 1 && typeof list[0] === 'string' ? list[0] : undefined;
  return plain(...(one !== undefined && only !== undefined ? one(clipped(only)) : list.length === 0 ? none : many(list.length)));
};

/**
 * One phrase per tool the app can plan or card, including the extension rows. Keyed by `TaskToolName`, so a row of that kind
 * added without a phrase here does not compile, and `test/agent/progress.test.ts` reads `harness.tools()` back to prove it.
 * External-only host rows have no phrase: the app never plans or cards them. The text is fixed wording plus the call's own params: a tool's
 * description is never used (descriptions of external tools are untrusted).
 */
type TaskToolName = Exclude<CoreToolName, 'scene.brief' | 'scene.apply' | 'shots.brief' | 'shots.apply' | 'dialogue.brief' | 'dialogue.apply'>;

export const TASK_PHRASES: Readonly<Record<TaskToolName, TaskPhraseFn>> = {
  'text.search': () => plain({ id: 'harness.progress.textSearch.content', message: 'Find project passages' }, { id: 'harness.progress.textSearch.active', message: 'Finding project passages' }),
  'source.list': () => plain({ id: 'harness.progress.sourceList.content', message: 'Map a pinned source' }, { id: 'harness.progress.sourceList.active', message: 'Mapping a pinned source' }),
  'source.read': () => plain({ id: 'harness.progress.sourceRead.content', message: 'Read a pinned source' }, { id: 'harness.progress.sourceRead.active', message: 'Reading a pinned source' }),
  'source.search': () => plain({ id: 'harness.progress.sourceSearch.content', message: 'Search pinned sources' }, { id: 'harness.progress.sourceSearch.active', message: 'Searching pinned sources' }),
  'source.cite': () => plain({ id: 'harness.progress.sourceCite.content', message: 'Cite a passage' }, { id: 'harness.progress.sourceCite.active', message: 'Citing a passage' }),
  'research.read': () => plain({ id: 'harness.progress.researchRead.content', message: 'Read the research record' }, { id: 'harness.progress.researchRead.active', message: 'Reading the research record' }),
  'research.save': () => plain({ id: 'harness.progress.researchSave.content', message: 'Save a research record' }, { id: 'harness.progress.researchSave.active', message: 'Saving a research record' }),
  'research.gap': () => plain({ id: 'harness.progress.researchGap.content', message: 'Change a research gap' }, { id: 'harness.progress.researchGap.active', message: 'Changing a research gap' }),
  'session.history': () => plain({ id: 'harness.progress.sessionHistory.content', message: 'Read this role’s earlier turns' }, { id: 'harness.progress.sessionHistory.active', message: 'Reading this role’s earlier turns' }),
  'project.overview': () => plain({ id: 'harness.progress.projectOverview.content', message: 'Read the project overview' }, { id: 'harness.progress.projectOverview.active', message: 'Reading the project overview' }),
  'hall.describe': () => plain({ id: 'harness.progress.hallDescribe.content', message: 'Read what this project’s hall asks for' }, { id: 'harness.progress.hallDescribe.active', message: 'Reading what this project’s hall asks for' }),
  'binder.read_tree': () => plain({ id: 'harness.progress.binderReadTree.content', message: 'Read the binder' }, { id: 'harness.progress.binderReadTree.active', message: 'Reading the binder' }),
  'doc.read': about('doc', [
    { id: 'harness.progress.docRead.bare.content', message: 'Read a document' },
    { id: 'harness.progress.docRead.bare.active', message: 'Reading a document' },
  ], (doc) => [
    { id: 'harness.progress.docRead.content', message: 'Read “{doc}”', values: { doc } },
    { id: 'harness.progress.docRead.active', message: 'Reading “{doc}”', values: { doc } },
  ]),
  'notes.read': about('doc', [
    { id: 'harness.progress.notesRead.bare.content', message: 'Read notes' },
    { id: 'harness.progress.notesRead.bare.active', message: 'Reading notes' },
  ], (doc) => [
    { id: 'harness.progress.notesRead.content', message: 'Read the notes of “{doc}”', values: { doc } },
    { id: 'harness.progress.notesRead.active', message: 'Reading the notes of “{doc}”', values: { doc } },
  ]),
  'meta.set': listed('targets', [
    { id: 'harness.progress.metaSet.none.content', message: 'Update document details' },
    { id: 'harness.progress.metaSet.none.active', message: 'Updating document details' },
  ], (count) => [
    { id: 'harness.progress.metaSet.content', message: 'Update {count, plural, one {# document} other {# documents}}', values: { count } },
    { id: 'harness.progress.metaSet.active', message: 'Updating {count, plural, one {# document} other {# documents}}', values: { count } },
  ], (target) => [
    { id: 'harness.progress.metaSet.one', message: 'Update “{target}”', values: { target } },
    { id: 'harness.progress.metaSet.one.active', message: 'Updating “{target}”', values: { target } },
  ]),
  'notes.append': about('doc', [
    { id: 'harness.progress.notesAppend.bare.content', message: 'Add to the notes' },
    { id: 'harness.progress.notesAppend.bare.active', message: 'Adding to the notes' },
  ], (doc) => [
    { id: 'harness.progress.notesAppend.content', message: 'Add to the notes of “{doc}”', values: { doc } },
    { id: 'harness.progress.notesAppend.active', message: 'Adding to the notes of “{doc}”', values: { doc } },
  ]),
  'synopsis.fill': listed('docs', [
    { id: 'harness.progress.synopsisFill.none.content', message: 'Fill synopses' },
    { id: 'harness.progress.synopsisFill.none.active', message: 'Filling synopses' },
  ], (count) => [
    { id: 'harness.progress.synopsisFill.content', message: 'Fill {count, plural, one {# synopsis} other {# synopses}}', values: { count } },
    { id: 'harness.progress.synopsisFill.active', message: 'Filling {count, plural, one {# synopsis} other {# synopses}}', values: { count } },
  ], (doc) => [
    { id: 'harness.progress.synopsisFill.one', message: 'Fill the synopsis of “{doc}”', values: { doc } },
    { id: 'harness.progress.synopsisFill.one.active', message: 'Filling the synopsis of “{doc}”', values: { doc } },
  ]),
  'scene.draft': about('doc', [
    { id: 'harness.progress.sceneDraft.bare.content', message: 'Draft a scene' },
    { id: 'harness.progress.sceneDraft.bare.active', message: 'Drafting a scene' },
  ], (doc) => [
    { id: 'harness.progress.sceneDraft.content', message: 'Draft “{doc}”', values: { doc } },
    { id: 'harness.progress.sceneDraft.active', message: 'Drafting “{doc}”', values: { doc } },
  ]),
  'binder.restructure': listed('ops', [
    { id: 'harness.progress.binderRestructure.none.content', message: 'Restructure the binder' },
    { id: 'harness.progress.binderRestructure.none.active', message: 'Restructuring the binder' },
  ], (count) => [
    { id: 'harness.progress.binderRestructure.content', message: 'Restructure the binder ({count, plural, one {# change} other {# changes}})', values: { count } },
    { id: 'harness.progress.binderRestructure.active', message: 'Restructuring the binder ({count, plural, one {# change} other {# changes}})', values: { count } },
  ]),
  'continuity.scan': () => plain({ id: 'harness.progress.continuityScan.content', message: 'Scan for continuity problems' }, { id: 'harness.progress.continuityScan.active', message: 'Scanning for continuity problems' }),
  'export.compile': about('format', [
    { id: 'harness.progress.exportCompile.none.content', message: 'Compile an export' },
    { id: 'harness.progress.exportCompile.none.active', message: 'Compiling an export' },
  ], (format) => [
    { id: 'harness.progress.exportCompile.content', message: 'Compile a {format} export', values: { format } },
    { id: 'harness.progress.exportCompile.active', message: 'Compiling a {format} export', values: { format } },
  ], false),
  'codex.read': about('query', [
    { id: 'harness.progress.codexRead.bare.content', message: 'Read the codex' },
    { id: 'harness.progress.codexRead.bare.active', message: 'Reading the codex' },
  ], (query) => [
    { id: 'harness.progress.codexRead.content', message: 'Look up “{query}” in the codex', values: { query } },
    { id: 'harness.progress.codexRead.active', message: 'Looking up “{query}” in the codex', values: { query } },
  ]),
  'codex.write': listed('entries', [
    { id: 'harness.progress.codexWrite.none.content', message: 'Write codex entries' },
    { id: 'harness.progress.codexWrite.none.active', message: 'Writing codex entries' },
  ], (count) => [
    { id: 'harness.progress.codexWrite.content', message: 'Write {count, plural, one {# codex entry} other {# codex entries}}', values: { count } },
    { id: 'harness.progress.codexWrite.active', message: 'Writing {count, plural, one {# codex entry} other {# codex entries}}', values: { count } },
  ]),
  'agent.plan': () => plain({ id: 'harness.progress.agentPlan.content', message: 'Plan' }, { id: 'harness.progress.agentPlan.active', message: 'Planning' }),
  'doc.import': about('title', [
    { id: 'harness.progress.docImport.bare.content', message: 'Import a document' },
    { id: 'harness.progress.docImport.bare.active', message: 'Importing a document' },
  ], (title) => [
    { id: 'harness.progress.docImport.content', message: 'Import “{title}”', values: { title } },
    { id: 'harness.progress.docImport.active', message: 'Importing “{title}”', values: { title } },
  ]),
  'codex.import': listed('entries', [
    { id: 'harness.progress.codexImport.none.content', message: 'Import codex entries' },
    { id: 'harness.progress.codexImport.none.active', message: 'Importing codex entries' },
  ], (count) => [
    { id: 'harness.progress.codexImport.content', message: 'Import {count, plural, one {# codex entry} other {# codex entries}}', values: { count } },
    { id: 'harness.progress.codexImport.active', message: 'Importing {count, plural, one {# codex entry} other {# codex entries}}', values: { count } },
  ]),
  'coherence.scan': () => plain({ id: 'harness.progress.coherenceScan.content', message: 'Scan for coherence problems' }, { id: 'harness.progress.coherenceScan.active', message: 'Scanning for coherence problems' }),
  'coherence.review': () => plain({ id: 'harness.progress.coherenceReview.content', message: 'Review the story for coherence' }, { id: 'harness.progress.coherenceReview.active', message: 'Reviewing the story for coherence' }),
  'coherence.setFindingStatus': () => plain({ id: 'harness.progress.setFindingStatus.content', message: 'Update a finding' }, { id: 'harness.progress.setFindingStatus.active', message: 'Updating a finding' }),
  'tool.search': () => plain({ id: 'harness.progress.toolSearch.content', message: 'Search for tools' }, { id: 'harness.progress.toolSearch.active', message: 'Searching for tools' }),
  'shots.derive': () => plain({ id: 'harness.progress.shotsDerive.content', message: 'Derive shots' }, { id: 'harness.progress.shotsDerive.active', message: 'Deriving shots' }),
  'shots.annotate': () => plain({ id: 'harness.progress.shotsAnnotate.content', message: 'Annotate shots' }, { id: 'harness.progress.shotsAnnotate.active', message: 'Annotating shots' }),
  'prompt.draft': () => plain({ id: 'harness.progress.promptDraft.content', message: 'Draft video prompts' }, { id: 'harness.progress.promptDraft.active', message: 'Drafting video prompts' }),
  'prompt.variant': () => plain({ id: 'harness.progress.promptVariant.content', message: 'Draft a prompt variant' }, { id: 'harness.progress.promptVariant.active', message: 'Drafting a prompt variant' }),
  'dialogue.draft': about('doc', [
    { id: 'harness.progress.dialogueDraft.bare.content', message: 'Draft dialogue' },
    { id: 'harness.progress.dialogueDraft.bare.active', message: 'Drafting dialogue' },
  ], (doc) => [
    { id: 'harness.progress.dialogueDraft.content', message: 'Draft dialogue in “{doc}”', values: { doc } },
    { id: 'harness.progress.dialogueDraft.active', message: 'Drafting dialogue in “{doc}”', values: { doc } },
  ]),
  'dialogue.table': about('doc', [
    { id: 'harness.progress.dialogueTable.bare.content', message: 'Export a dialogue table' },
    { id: 'harness.progress.dialogueTable.bare.active', message: 'Exporting a dialogue table' },
  ], (doc) => [
    { id: 'harness.progress.dialogueTable.content', message: 'Export the dialogue table of “{doc}”', values: { doc } },
    { id: 'harness.progress.dialogueTable.active', message: 'Exporting the dialogue table of “{doc}”', values: { doc } },
  ]),
  'skill.load': about('name', [
    { id: 'harness.progress.skillLoad.bare.content', message: 'Read a skill' },
    { id: 'harness.progress.skillLoad.bare.active', message: 'Reading a skill' },
  ], (name) => [
    { id: 'harness.progress.skillLoad.content', message: 'Read the skill “{name}”', values: { name } },
    { id: 'harness.progress.skillLoad.active', message: 'Reading the skill “{name}”', values: { name } },
  ]),
  'skill.read': () => plain({ id: 'harness.progress.skillRead.content', message: 'Read a skill reference' }, { id: 'harness.progress.skillRead.active', message: 'Reading a skill reference' }),
  'memory.read': about('slug', [
    { id: 'harness.progress.memoryRead.bare.content', message: 'Read the memory notes' },
    { id: 'harness.progress.memoryRead.bare.active', message: 'Reading the memory notes' },
  ], (slug) => [
    { id: 'harness.progress.memoryRead.content', message: 'Read the memory note “{slug}”', values: { slug } },
    { id: 'harness.progress.memoryRead.active', message: 'Reading the memory note “{slug}”', values: { slug } },
  ]),
  'memory.write': about('title', [
    { id: 'harness.progress.memoryWrite.bare.content', message: 'Save a memory note' },
    { id: 'harness.progress.memoryWrite.bare.active', message: 'Saving a memory note' },
  ], (title) => [
    { id: 'harness.progress.memoryWrite.content', message: 'Save the memory note “{title}”', values: { title } },
    { id: 'harness.progress.memoryWrite.active', message: 'Saving the memory note “{title}”', values: { title } },
  ]),
  'instructions.propose': () =>
    plain({ id: 'harness.progress.instructionsPropose.content', message: 'Change CAOTANG.md' }, { id: 'harness.progress.instructionsPropose.active', message: 'Changing CAOTANG.md' }),
  'agent.delegate': about('agent', [
    { id: 'harness.progress.agentDelegate.bare.content', message: 'Hand work to a helper agent' },
    { id: 'harness.progress.agentDelegate.bare.active', message: 'Handing work to a helper agent' },
  ], (agent) => [
    { id: 'harness.progress.agentDelegate.content', message: 'Hand work to the {agent} agent', values: { agent } },
    { id: 'harness.progress.agentDelegate.active', message: 'Handing work to the {agent} agent', values: { agent } },
  ], false),
  'notes.replace': about('doc', [
    { id: 'harness.progress.notesReplace.bare.content', message: 'Rewrite notes' },
    { id: 'harness.progress.notesReplace.bare.active', message: 'Rewriting notes' },
  ], (doc) => [
    { id: 'harness.progress.notesReplace.content', message: 'Rewrite the notes of “{doc}”', values: { doc } },
    { id: 'harness.progress.notesReplace.active', message: 'Rewriting the notes of “{doc}”', values: { doc } },
  ]),
  'synopsis.set': about('doc', [
    { id: 'harness.progress.synopsisSet.bare.content', message: 'Set a synopsis' },
    { id: 'harness.progress.synopsisSet.bare.active', message: 'Setting a synopsis' },
  ], (doc) => [
    { id: 'harness.progress.synopsisSet.content', message: 'Set the synopsis of “{doc}”', values: { doc } },
    { id: 'harness.progress.synopsisSet.active', message: 'Setting the synopsis of “{doc}”', values: { doc } },
  ]),
  'vocabulary.upsert': (params) => {
    const kind = textOf(params, 'kind') ?? 'status';
    return about('name', [
      { id: 'harness.progress.vocabularyUpsert.kind', message: 'Change the {kind} vocabulary', values: { kind } },
      { id: 'harness.progress.vocabularyUpsert.kind.active', message: 'Changing the {kind} vocabulary', values: { kind } },
    ], (name) => [
      { id: 'harness.progress.vocabularyUpsert.content', message: 'Add or change the {kind} “{name}”', values: { kind, name } },
      { id: 'harness.progress.vocabularyUpsert.active', message: 'Adding or changing the {kind} “{name}”', values: { kind, name } },
    ])(params);
  },
  'filter.save': about('name', [
    { id: 'harness.progress.filterSave.bare.content', message: 'Save a filter' },
    { id: 'harness.progress.filterSave.bare.active', message: 'Saving a filter' },
  ], (name) => [
    { id: 'harness.progress.filterSave.content', message: 'Save the filter “{name}”', values: { name } },
    { id: 'harness.progress.filterSave.active', message: 'Saving the filter “{name}”', values: { name } },
  ]),
  'goal.save': about('node', [
    { id: 'harness.progress.goalSave.bare.content', message: 'Set a goal' },
    { id: 'harness.progress.goalSave.bare.active', message: 'Setting a goal' },
  ], (node) => [
    { id: 'harness.progress.goalSave.content', message: 'Set a goal for “{node}”', values: { node } },
    { id: 'harness.progress.goalSave.active', message: 'Setting a goal for “{node}”', values: { node } },
  ]),
  'timeline.read': () => plain({ id: 'harness.progress.timelineRead.content', message: 'Read the timeline' }, { id: 'harness.progress.timelineRead.active', message: 'Reading the timeline' }),
  'pictures.list': () => plain({ id: 'harness.progress.picturesList.content', message: 'List the pictures' }, { id: 'harness.progress.picturesList.active', message: 'Listing the pictures' }),
  'pictures.view': () => plain({ id: 'harness.progress.picturesView.content', message: 'Look at the pictures' }, { id: 'harness.progress.picturesView.active', message: 'Looking at the pictures' }),
  'pictures.annotate': () => plain({ id: 'harness.progress.picturesAnnotate.content', message: 'Update the picture details' }, { id: 'harness.progress.picturesAnnotate.active', message: 'Updating the picture details' }),
  'pictures.attach': () => plain({ id: 'harness.progress.picturesAttach.content', message: 'Change the picture placements' }, { id: 'harness.progress.picturesAttach.active', message: 'Changing the picture placements' }),
  'pictures.import': () => plain({ id: 'harness.progress.picturesImport.content', message: 'Import the staged picture' }, { id: 'harness.progress.picturesImport.active', message: 'Importing the staged picture' }),
  'pictures.place': () => plain({ id: 'harness.progress.picturesPlace.content', message: 'Place the picture in the document' }, { id: 'harness.progress.picturesPlace.active', message: 'Placing the picture in the document' }),
  'pictures.transcribe': () => plain({ id: 'harness.progress.picturesTranscribe.content', message: 'Transcribe the handwritten pages' }, { id: 'harness.progress.picturesTranscribe.active', message: 'Transcribing the handwritten pages' }),
  'comic.derive': () => plain({ id: 'harness.progress.comicDerive.content', message: 'Derive comic pages from the script' }, { id: 'harness.progress.comicDerive.active', message: 'Deriving comic pages from the script' }),
  'comic.letter': () => plain({ id: 'harness.progress.comicLetter.content', message: 'Letter the comic page' }, { id: 'harness.progress.comicLetter.active', message: 'Lettering the comic page' }),
  'comic.scriptFromPages': () => plain({ id: 'harness.progress.comicScriptFromPages.content', message: 'Write a comic script from the pages' }, { id: 'harness.progress.comicScriptFromPages.active', message: 'Writing a comic script from the pages' }),
  'timeline.edit': listed('ops', [
    { id: 'harness.progress.timelineEdit.bare.content', message: 'Edit the timeline' },
    { id: 'harness.progress.timelineEdit.bare.active', message: 'Editing the timeline' },
  ], (count) => [
    { id: 'harness.progress.timelineEdit.content', message: 'Edit the timeline ({count, plural, one {# change} other {# changes}})', values: { count } },
    { id: 'harness.progress.timelineEdit.active', message: 'Editing the timeline ({count, plural, one {# change} other {# changes}})', values: { count } },
  ]),
};

/** Gives a reference its name for display: a document id its title. The reducer stays pure; the caller supplies the project's titles. */
export type NameOf = (ref: string) => string;

const REF_KEYS = ['doc', 'docs', 'targets'];

/** The params with the document references in them shown by name. */
function named(params: CallParams, nameOf: NameOf): CallParams {
  const shown: Record<string, unknown> = { ...params };
  for (const key of REF_KEYS) {
    const value = params[key];
    if (typeof value === 'string') shown[key] = nameOf(value);
    else if (Array.isArray(value)) shown[key] = value.map((entry) => (typeof entry === 'string' ? nameOf(entry) : entry));
  }
  return shown;
}

/**
 * `mcp__<server>__<alias>`: the name an external tool is given (extensibility §3.5), split at the first `__` after a server key of at
 * least one character. A scan rather than a pattern, because the name is the server's own text and a backtracking split of it is
 * quadratic.
 */
function externalName(tool: string): { readonly server: string; readonly alias: string } | null {
  if (!tool.startsWith('mcp__') || LINE_BREAK.test(tool)) return null;
  const split = tool.indexOf('__', 6);
  if (split < 0 || split + 2 >= tool.length) return null;
  return { server: tool.slice(5, split), alias: tool.slice(split + 2) };
}

/**
 * The phrase of any tool a card can name. A native tool takes its table row. An external tool takes a generic phrase built from
 * the server key and the alias in its qualified name, never from its description, which is untrusted input (extensibility §4).
 */
export function phraseFor(tool: string, params: CallParams, nameOf?: NameOf): TaskPhrase {
  if (isToolName(tool)) {
    const row = TASK_PHRASES[tool as TaskToolName];
    if (row !== undefined) return row(nameOf === undefined ? params : named(params, nameOf));
  }
  const external = externalName(tool);
  if (external !== null) {
    const call = `“${external.alias}” on “${external.server}”`;
    return { content: `Call ${call}`, activeForm: `Calling ${call}` };
  }
  return { content: `Run ${tool}`, activeForm: `Running ${tool}` };
}

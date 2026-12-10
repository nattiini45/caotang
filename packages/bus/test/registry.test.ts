/**
 * The registry, checked against [command-bus.md §9](docs/architecture/command-bus.md)
 * itself.
 *
 * The two halves of this file are the two directions a closed set can drift:
 * `COMMAND_NAMES` can grow past what §9 lists, and §9 can grow past what the
 * code registers. The first is caught by the type system (`CommandRegistry` is a
 * mapped type over `CommandName`, so a name with no entry does not compile); the
 * second is caught here, by **reading the spec's table out of the file** and
 * comparing it column by column.
 *
 * A guard whose subject is a document has to read that document. A hand-copied
 * duplicate of §9's table would only prove the copy still matches itself — and a
 * stale number would still pass as current.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { pageFromTemplate, serializeComicPage } from '@caotang/comic';

import {
  COMMAND_NAMES,
  COMMAND_REGISTRY,
  DECLARED_PARAMS,
  FIXED_ROOT_IDS,
  VARIOUS_PARAM_NAMES,
  VIEW_COMMAND_NAMES,
  buildRegistry,
  isCommandName,
  isFixedRootId,
  lookupCommand,
  registeredNames,
  resolveCommand,
} from '../src/index.js';
import { textDigest } from '../src/index.js';
import type { CommandName, ValidationSnapshot } from '../src/index.js';
import {
  CHAPTER_ONE,
  CHAPTER_TWO,
  CODEX_ENTRY,
  MANUSCRIPT,
  RESEARCH,
  REVISION,
  THE_LANDING,
  makeSnapshot,
} from './fixtures.js';

const specPath = resolve(__dirname, '../../../docs/architecture/command-bus.md');
const descriptorsPath = resolve(__dirname, '../src/descriptors.ts');

/**
 * Every name the registry holds beyond §9's table. **Empty:** §9 tabulates all 99 names in `COMMAND_NAMES`.
 * The arithmetic, stated once: §9 tabulates **99 names in 96 rows**, and one row names three commands (the view row, which is why
 * it and only it has no literal key set). Every later row names one command.
 * The view row's three names are the only ones §9 states as "various" rather than as a `{...}`
 * literal, so 96 of the 99 names carry a key set that the tests below read back out of the spec and compare with `DECLARED_PARAMS`.
 * A name added to `COMMAND_NAMES` must get its §9 row in the same change. The stale check below
 * stays: a name listed here that §9 also tabulates fails it.
 */
const UNTABULATED_NAMES: readonly string[] = [];

interface SpecRow {
  name: string;
  agentRisk: string;
  undo: string;
  /** §9's "Params (essentials)" cell, verbatim — backticks and all. */
  params: string;
}

/**
 * §9's rows, read from the spec.
 *
 * Only the **first cell** of each row is scanned: the Notes column legitimately
 * backticks *other* command and tool names (`binder.restructure`, `codex.write`,
 * `scene.draft`), and those are names the registry must not contain. The final
 * view row packs three names into one cell, so every backticked name in cell 0
 * counts.
 */
function readSpecRegistry(): SpecRow[] {
  const spec = readFileSync(specPath, 'utf8');
  const heading = '## 9. v0.1 command registry';
  const at = spec.indexOf(heading);
  // **Asserted on `indexOf`, not on the slice — the finding.** This read the
  // slice and checked `section.length > 0`, but `String.slice(-1)` on a miss
  // returns the file's **last character**, so `section.length` is 1 and the
  // assertion named "§9 not found in command-bus.md" could never fail. A renamed
  // or deleted §9 therefore reported itself 200 lines later as
  // "expected length 18, got 0" — a message about the row count, in a different
  // test, naming neither the spec nor the heading. `indexOf` is the one value
  // that is `-1` exactly when the heading is absent.
  expect(at, '§9 not found in command-bus.md').toBeGreaterThanOrEqual(0);
  const section = spec.slice(at);
  const rows: SpecRow[] = [];
  for (const line of section.split('\n')) {
    if (!line.startsWith('|')) continue;
    // Split on unescaped pipes only: §9's params column contains `type: 'folder'\|'document'`,
    // and a naive split shifts every later column by one.
    const cells = line.split(/(?<!\\)\|/).map((c) => c.trim());
    const first = cells[1] ?? '';
    const names = [...first.matchAll(/`([a-z][a-zA-Z]*\.[a-zA-Z]+)`/g)].map((m) => m[1] ?? '');
    if (names.length === 0) continue;
    // "never (direct)" and "compensable (delete artifact)" are the enum plus a
    // gloss; `project.deleteNode`'s risk is emphasised in the spec as **never**.
    const strip = (cell: string | undefined): string =>
      (cell ?? '').replace(/\*\*/g, '').replace(/\s*\(.*\)$/, '');
    const agentRisk = strip(cells[3]);
    const undo = strip(cells[4]);
    const params = cells[2] ?? '';
    for (const name of names) rows.push({ name, agentRisk, undo, params });
  }
  return rows;
}

/**
 * §9's Params cell → the **top-level** key names of its `{a, b: Type, c?}` literal.
 *
 * `undefined` for a cell that is not a literal — today the three view rows, whose
 * params §9 states as the word "various". The exemption is earned by that word,
 * not by a name list, and the set of exempt rows is asserted separately, so a
 * future row that says "various" fails instead of joining a silent hole.
 *
 * **Keys, not types.** `type: 'folder'\|'document'` and `entries: CodexUpsert[]`
 * are read for their key alone. §9 is a *key* contract; its types live in
 * command.ts and codex.md, and comparing them here would be inventing a type
 * system the spec does not have. `CodexUpsert[]` is the one shape in this column
 * that is not expanded at all — see the `CodexUpsertOp` gap, which has its own
 * build row rather than being folded in here.
 */
function specParamKeys(cell: string): string[] | undefined {
  // **Backticks first, and this is load-bearing.** Every Params cell in §9 is a
  // code span, so a parser that forgot to strip them sees no literal, returns
  // `undefined` for *every* row, and reports an all-exempt, perfectly clean
  // table. That is not hypothetical — it is what this file's own first draft
  // did, and the exempt-count assertion below is the control that caught it.
  const trimmed = cell.replace(/`/g, '').replace(/\*\*/g, '').trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return undefined;

  // Split on commas at nesting depth 0, so `patch: {status?, label?}` stays one
  // part and contributes the key `patch` rather than four nested ones.
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of trimmed.slice(1, -1)) {
    if (ch === '{' || ch === '[') depth += 1;
    else if (ch === '}' || ch === ']') depth -= 1;
    if (ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  parts.push(current);

  return parts
    .map((part) =>
      part
        .trim()
        // `entries: CodexUpsert[]` → `entries`; the annotation after the colon is
        // the type, which this guard does not compare.
        .split(':')[0]!.trim()
        .replace(/\?$/, '')
        .replace(/\[\]$/, ''),
    )
    // `{}` is a command that takes no params (`asset.sweep`): an empty cell, not a key named "".
    .filter((key) => key !== '');
}

/**
 * One valid value per §9 param key — **test data, not a second key list.**
 *
 * The keys come from the spec and the payload is built from them, so a key §9
 * gains with no sample value fails at the coverage assertion below rather than as
 * a confusing parity diff. A key that is absent from a command's own row is
 * simply never looked up.
 *
 * This is the default every row shares. A key that means something else in another
 * row, or that only one row names, has its own value in `ROW_SAMPLE` below, and the
 * row's value wins: `kind` is a node kind for `binder.create` and a `status`|`label`
 * for `vocabulary.*`; `id` is a new node for `storyboard.create` and a term for
 * `vocabulary.upsert`; `nodeId` must be a shot for `shot.setMeta`.
 */
const PARAM_SAMPLE: Record<string, unknown> = {
  parentId: MANUSCRIPT,
  newParentId: CHAPTER_TWO,
  nodeId: THE_LANDING,
  docId: THE_LANDING,
  entryId: CODEX_ENTRY,
  index: 0,
  offset: 0,
  type: 'document',
  // With `type: 'document'` above, a screenplay is the kind that pairs (binder.create takes it; storyboard.md §2.1).
  kind: 'screenplay',
  title: 'A New Scene',
  synopsis: 'A synopsis.',
  notes: 'Some notes.',
  text: 'Some text.',
  divider: true,
  body: 'A new body.',
  expectedRevision: REVISION,
  range: { from: 0, to: 0 },
  patch: { status: 'draft', label: 'act-1', keywords_add: ['sea'], keywords_remove: ['grief'], style: 'section' },
  entries: [{ action: 'create', name: 'Someone New' }],
  detailField: { type: 'character', key: 'role', label: 'Role', kind: 'text' },
  attachTo: [CHAPTER_ONE],
  detachFrom: [],
  includeRootIds: [MANUSCRIPT],
  format: 'md',
  recipeName: 'novel',
  templateId: 'manuscript',
  // A saved recipe's name (`recipe.save`, `recipe.delete`) and its options (`recipe.save`).
  name: 'novel',
  options: { titlePage: true, toc: true, author: 'Ada Writer' },
};

/**
 * Ids that no default fixture holds. `BOARD_ID` is a storyboard folder and `SHOT_ID` a shot in it (`STORYBOARD_STATE`
 * below); the `NEW_*` ids are the ones a create makes.
 */
const BOARD_ID = 'n_8D6XJ4CR2M';
const SHOT_ID = 'n_2B9PQ5FK7N';
const NEW_BOARD_ID = 'n_6T3ZKW8A5R';
const NEW_SHOT_ID = 'n_4M7GHT3VZ9';
/** A coherence finding and a run, and a saved filter and a goal, for the rows whose validate reads them. */
const FINDING_ID = 'f_3RWK8NQ2TD';
const RUN_ID = 'r_9WQ3KD7M2X';
const FACT_ID = 'k_SECRET0001';
const RULE_ID = 'w_9Q8WRN2TQ6';
const FILTER_ID = 'q_7K2QX9M4A1';
const GOAL_ID = 'g_7K2QX9M4A1';
const MACRO_ID = 'm_7K2QX9M4A1';
const HOOK_ID = 'h_7K2QX9M4A1';
/** A shelf source and one annotation of it, for the `source.*` rows (`SOURCE_STATE` below). */
const SOURCE_ID = 's_7K2QX9M4A1';
const SOURCE_ANNOTATION_ID = 'h_5T4RW9KZB2';
/** A dialogue container, for `dialogue.setMeta`, whose validate refuses any other node. */
const DIALOGUE_ID = 'n_7J4VQ9XK2D';
/** Two pictures placed on the landing and a third nothing uses, for the `asset.*` rows (`PICTURE_STATE` below). */
const PICTURE_ID = 'a_7K2QX9M4A1';
const SECOND_PICTURE_ID = 'a_3W8RN2TQ6C';
const UNUSED_PICTURE_ID = 'a_5T4RW9KZB2';
const LINK_ONE = 'l_7K2QX9M4A1';
const LINK_TWO = 'l_3W8RN2TQ6C';
/** A placement anchored to a paragraph of THE_LANDING (`asset.repin`'s own shape, pictures.md §2.3). */
const LINK_PARAGRAPH = 'l_5T4RW9KZB2';
/** A comic book, one page of it and a comic script, for the `comic.*` rows (`COMIC_STATE` below). */
const COMIC_BOOK_ID = 'n_5C9WQ2KX7B';
const COMIC_PAGE_ID = 'n_8H3MZ4TR6P';
const COMIC_SCRIPT_ID = 'n_2V6JD9QK4F';
const COMIC_SCRIPT_TWO_ID = 'n_9X4TM7RB3G';
const COMIC_PAGE_VALUE = serializeComicPage(pageFromTemplate({ size: 'us-comic' }));
/** A show folder and an episode in it, for `script.setShowMeta` and `script.setEpisodeMeta` (av-script.md §2). */
const SHOW_ID = 'n_5H8SHW2Q4P';
const EPISODE_ID = 'n_3E9PSD6K2M';

/**
 * A row's own values, merged over `PARAM_SAMPLE`. Every key here is one §9 declares for that row, and the inverse
 * tripwire below asserts it. `view.setSelection` has no entry: §9 says "various" for it, and its one key is supplied
 * where the refusal test needs it.
 */
const ROW_SAMPLE: Partial<Record<CommandName, Record<string, unknown>>> = {
  // The chapter rule: a new document goes inside a chapter, so the create's parent is one.
  'binder.create': { parentId: CHAPTER_ONE },
  'view.setExpanded': { nodeId: CHAPTER_ONE, expanded: true },
  'view.setCorkboardScope': { nodeId: CHAPTER_ONE },
  'coherence.setSceneMeta': {
    patch: { pov: CODEX_ENTRY, dayOffset: 2, durationDays: 1, expectedPresent_add: [CODEX_ENTRY], timelineMode: 'flashback' },
  },
  'coherence.setFindingStatus': {
    findingId: FINDING_ID,
    status: 'dismissed',
    reason: 'intentional',
    note: 'Deliberate in the flashback.',
  },
  'coherence.discardRun': { runId: RUN_ID },
  // The three knowledge rows (coherence.md §4.4). The fact and the world rule they name are in COHERENCE_STATE.
  'coherence.addKnowledgeFact': { text: 'Mara is the heir', ruleId: RULE_ID, entryId: CODEX_ENTRY },
  'coherence.editKnowledgeFact': { factId: FACT_ID, text: 'Mara is the rightful heir', ruleId: null, entryId: CODEX_ENTRY },
  'coherence.removeKnowledgeFact': { factId: FACT_ID },
  'mcp.readResource': { serverKey: 'research-tools', uri: 'wiki://bible/lighthouse', pickedBy: 'writer', viaTemplate: 'wiki://bible/{page}' },
  'mcp.invoke': {
    serverKey: 'research-tools',
    toolName: 'search_archive',
    args: { query: 'lighthouse' },
    expectedPins: ['c3f9a1e07b'],
  },
  'storyboard.create': {
    id: NEW_BOARD_ID,
    parentId: CHAPTER_ONE,
    title: 'The Landing — Shots',
    scene: { id: THE_LANDING, parentId: CHAPTER_ONE, revision: REVISION },
  },
  'shot.create': { id: NEW_SHOT_ID, parentId: BOARD_ID, title: 'Shot 2', stored: { shotSize: 'MS', durationSec: 4 } },
  'shot.setMeta': {
    nodeId: SHOT_ID,
    stored: { shotSize: 'CU', durationSec: 3 },
    expect: { shotSize: 'MS', durationSec: 4 },
  },
  'project.rename': { title: 'The Lighthouse Keeper, Revised' },
  'project.setMetadata': {
    patch: { author: 'Ada Writer', language: 'en-GB', isbn: '978-3-16-148410-0', coverAssetId: 'a_7K2QX9M4A1' },
  },
  'project.importAsset': { stagingId: 'stg_ABCDEF0123', target: 'cover' },
  'vocabulary.upsert': { kind: 'status', id: 'draft', name: 'Draft', color: '#3fa66a' },
  'vocabulary.remove': { kind: 'status', id: 'final' },
  'binder.saveFilter': {
    filter: { name: 'Sea Scenes', root: 'manuscript', criteria: { keywordsAny: ['sea'], statusId: 'draft' } },
  },
  'binder.deleteFilter': { filterId: FILTER_ID },
  'project.saveGoal': { goal: { nodeId: MANUSCRIPT, comparator: 'at-least', target: 50000, deadline: '2026-12-31' } },
  'project.deleteGoal': { goalId: GOAL_ID },
  // The four newest rows of §9. Each carries only the keys its own row declares (the inverse tripwire below).
  'shot.importImage': { nodeId: SHOT_ID, stagingId: 'stg_ABCDEF0123' },
  'shot.importImages': { items: [{ nodeId: SHOT_ID, stagingId: 'stg_ABCDEF0123' }] },
  'screenplay.import': { format: 'fountain', codex: [{ name: 'ANNA', type: 'character' }] },
  'dialogue.importInk': { containers: [{ title: 'The Harbour', body: 'Mara: The boats are in.' }] },
  'dialogue.setMeta': { nodeId: DIALOGUE_ID, patch: { engineTarget: 'ink-json', autoLineIds: true, locBaseline: 'en-GB' } },
  // The publish patch (web-publishing.md §2): every field its row declares, each a value the descriptor accepts.
  'binder.setPublish': {
    nodeId: THE_LANDING,
    patch: {
      slug: 'the-landing',
      publishedAt: '2026-11-15T12:00:00Z',
      tags: ['serial'],
      canonical: 'https://example.com/posts/the-landing',
      description: 'The ferry was late.',
      layout: 'post',
    },
  },
  'script.setShowMeta': { nodeId: SHOW_ID, patch: { ratePreset: 'broadcast', cueVocabulary: ['music', 'bed'], targetRuntimeSec: 1800 } },
  'script.setEpisodeMeta': { nodeId: EPISODE_ID, patch: { audioUrl: 'https://cdn.example.com/1.mp3', audioBytes: 1024, audioMime: 'audio/mpeg' } },
  // The four skill rows (extensibility.md §10). `skill.write` names a file of a skill the project holds; `skill.setEnabled` flips one that is on.
  'skill.import': { stagingId: 'stg_ABCDEF0123' },
  'skill.write': { name: 'close-third', path: 'references/voice.md', text: 'Stay close to the narrator.' },
  'skill.delete': { name: 'close-third' },
  'skill.setEnabled': { name: 'close-third', enabled: false },
  'extension.install': { stagingId: 'stg_ABCDEF0123' },
  'extension.setEnabled': { name: 'screenplay-coverage', enabled: false },
  'extension.remove': { name: 'screenplay-coverage' },
  // The timeline batch: one meta op against the coherence file COHERENCE_STATE holds (timeline.md §4.3).
  'timeline.apply': {
    ops: [{ op: 'meta', nodeId: THE_LANDING, patch: { dayOffset: -3 }, expect: { dayOffset: null } }],
    label: 'Move the landing before the opening',
  },
  'project.setCalendar': { calendar: { version: 1, id: 'reckoning', name: 'Reckoning' }, lens: 'calendar' },
  'project.restoreRun': { runId: 'run_TEST' },
  // The eight picture rows (pictures.md §2.4). The records, placements and node they name are in PICTURE_STATE.
  'asset.import': {
    stagingId: 'stg_ABCDEF0123',
    links: [{ kind: 'node', nodeId: THE_LANDING }],
    caption: 'The lighthouse at dusk',
    alt: 'A white tower on a dark headland',
    source: { kind: 'import' },
    largePhotos: 'keep-originals',
  },
  'asset.importBatch': {
    items: [{ stagingId: 'stg_ABCDEF0123', links: [{ kind: 'node', nodeId: THE_LANDING }], caption: 'The lighthouse at dusk' }],
    largePhotos: 'working-copies',
  },
  'asset.setMeta': { assetId: PICTURE_ID, patch: { caption: 'The harbour' }, expect: { caption: null } },
  'asset.transcribe': {
    into: 'new-document',
    title: 'Transcribed pages',
    pages: [{ assetId: PICTURE_ID, text: 'The harbour at dawn', model: 'mock-vision', expect: null }],
  },
  'asset.setLinkMeta': { linkId: LINK_ONE, patch: { note: 'Use for the arrival scene' }, expect: { note: null } },
  'asset.link': { assetId: PICTURE_ID, target: { kind: 'node', nodeId: CHAPTER_TWO }, role: 'reference', note: 'Mood board' },
  'asset.unlink': { linkId: LINK_ONE },
  'asset.makeDocumentLevel': { linkId: LINK_PARAGRAPH },
  'asset.repin': { linkId: LINK_PARAGRAPH, selection: { from: 0, to: 4 } },
  'asset.reorderLinks': { target: { kind: 'node', nodeId: THE_LANDING }, orderedIds: [LINK_TWO, LINK_ONE] },
  'asset.delete': { assetId: UNUSED_PICTURE_ID },
  // The storage-management three (pictures.md §6.3, §6.4 step 3, §6.6.1). The sweep takes no params at all.
  'asset.relink': { pairs: [{ assetId: PICTURE_ID, file: 'a_ZZZZZZZZZZ.png' }] },
  'asset.storeWorkingCopies': { assetIds: [UNUSED_PICTURE_ID] },
  'asset.sweep': {},
  // The six source rows (sources-and-evidence.md §2.4). The record and annotation the metadata rows name are in SOURCE_STATE.
  'source.import': { stagingId: 'stg_ABCDEF0123', fileName: 'paper.pdf', via: 'file' },
  'source.importBatch': { items: [{ stagingId: 'stg_ABCDEF0123', fileName: 'paper.pdf', via: 'drop' }] },
  'source.annotate': {
    ops: [{ action: 'create', sourceId: SOURCE_ID, kind: 'highlight', anchor: {
      address: { page: 0 },
      from: 4,
      to: 9,
      exact: 'ferry',
      prefix: 'The ',
      suffix: ' came',
      sourceSha: 'a'.repeat(64),
      textSha: 'b'.repeat(64),
    }, note: 'For the crossing', tags: ['crossing'] }],
  },
  'source.rename': { sourceId: SOURCE_ID, title: 'Crossing studies' },
  'source.setMeta': { sourceId: SOURCE_ID, patch: { authors: ['Ada Example'], year: 2021, bibliographyKey: 'example2021', tags: ['method'] } },
  'source.delete': { sourceId: SOURCE_ID, deleteCitations: true },
  'source.retext': { sourceId: SOURCE_ID, stagingId: 'stage-1' },
  'source.reanchor': { annotationId: SOURCE_ANNOTATION_ID, anchor: {
    address: { page: 0 },
    from: 4,
    to: 9,
    exact: 'ferry',
    prefix: 'The ',
    suffix: ' came',
    sourceSha: 'a'.repeat(64),
    textSha: 'b'.repeat(64),
  } },
  // The five comic rows (comics.md §3.2). The book, its page and the script they name are in COMIC_STATE and COMIC_LINKED_STATE.
  'comic.createBook': { parentId: CHAPTER_ONE, title: 'Issue One', settings: { readingDirection: 'rtl' }, pages: 2 },
  'comic.setBook': {
    nodeId: COMIC_BOOK_ID,
    stored: { readingDirection: 'rtl', letteringFace: 'comic-neue', capsTransform: true, esszett: false, pageSize: 'us-comic' },
    expect: { readingDirection: 'ltr' },
  },
  'comic.setPage': { nodeId: COMIC_PAGE_ID, stored: { size: 'a4', panels: [] }, expect: COMIC_PAGE_VALUE },
  'comic.setScript': { nodeId: COMIC_BOOK_ID, scriptDocId: COMIC_SCRIPT_TWO_ID, expect: COMIC_SCRIPT_ID },
  'comic.scriptFromPages': { nodeId: COMIC_BOOK_ID, expectedRevision: REVISION },
  'comic.derive': { nodeId: COMIC_BOOK_ID, doc: COMIC_SCRIPT_ID, expectedRevision: REVISION, expect: [COMIC_PAGE_VALUE] },
  'comic.letter': { nodeId: COMIC_PAGE_ID, doc: COMIC_SCRIPT_ID, expectedRevision: REVISION, expect: COMIC_PAGE_VALUE, panel: 1, line: 1 },
  // The three agent-file rows (context-assembly.md §2, layer LI). A note's slug and type are the ones its own row declares.
  'project.setInstructions': { text: 'British spelling.', expectedDigest: textDigest('Old rules.') },
  'memory.write': { slug: 'style-dialogue', type: 'style', title: 'Dialogue tags', body: 'Use said, always.', expectedDigest: textDigest('Use said.') },
  'memory.forget': { slug: 'style-dialogue' },
  // The two macro rows (extensibility.md §10). `macro.delete` names the macro the state below holds.
  'macro.save': {
    macro: {
      slug: 'revise-chapter',
      name: 'Revise chapter',
      description: 'Marks a chapter revised.',
      params: { kind: 'object', description: 'The macro params.', properties: { chapter: { kind: 'string', description: 'The chapter.' } }, required: ['chapter'] },
      steps: [{ tool: 'meta.set', params: { node: { $param: 'chapter' }, status: 'revised' }, expect: 'The chapter is marked revised.' }],
    },
  },
  'macro.delete': { macroId: MACRO_ID },
  // The two hook rows (hooks.md). `hook.delete` names the hook the state below holds.
  'hook.save': {
    hook: {
      name: 'No suddenly',
      event: 'tool.before',
      handler: { kind: 'check', check: { kind: 'pattern', patterns: [{ match: 'suddenly', message: 'Show the change instead.' }] } },
      enabled: true,
    },
  },
  'hook.delete': { hookId: HOOK_ID },
  // The writer's codex batch import (codex.md §7.1): one entry citing the one page the same command creates in research.
  'codex.importBatch': {
    entries: [{ name: 'Mara', page: 0, cite: { from: 0, to: 4, quote: 'Mara' } }],
    pages: [{ title: 'Mara', body: 'Mara keeps the light.' }],
    parentId: RESEARCH,
  },
  // The import preview's commit (import-preview.md §5): a chapter holding one scene, under the manuscript.
  'binder.importTree': {
    parentId: 'manuscript',
    nodes: [
      { type: 'folder', title: 'Chapter 1' },
      { type: 'document', title: 'Chapter 1 · 1', parent: 0, body: 'The ferry came at noon. ![](import:image1.png)', status: 'Imported' },
    ],
    vocabulary: { statuses: ['Imported'] },
    termColors: { statuses: { Imported: '#a1b2c3' } },
    codex: { entries: [{ name: 'The Ferry', node: 1, cite: { from: 4, to: 9, quote: 'ferry' } }] },
    pictures: [{ ref: 'import:image1.png', stagingId: 'stg_ABCDEF0123' }],
    goals: [{ target: 50_000, deadline: '2026-05-05' }],
  },
  // A hall's starter (halls.md §5.1): one chapter holding one scene, a term, a recipe, the instructions, a hook, a filter on the new term, a goal and an entry.
  'hall.apply': {
    hall: { id: 'study', version: 1, starter: 'thesis' },
    codexTypeLabels: { subplot: 'Argument' },
    nodes: [{ type: 'folder', title: 'Introduction' }, { type: 'document', title: 'Research question', parent: 0 }],
    vocabulary: [{ kind: 'status', id: 'submitted', name: 'Submitted', color: '#3fa66a' }],
    recipes: [{ name: 'University submission', includeRootIds: ['manuscript'], format: 'docx' }],
    instructions: 'Explain, never write the prose.',
    hooks: [{ name: 'No suddenly', event: 'tool.before', handler: { kind: 'check', check: { kind: 'words', max: 10 } }, enabled: true }],
    filters: [{ name: 'Submitted', criteria: { statusId: 'submitted' } }],
    goal: { nodeId: 'manuscript', comparator: 'at-least', target: 8000 },
    codex: [{ type: 'source', name: 'A source' }],
    skills: [{ name: 'cite-well', files: [{ path: 'SKILL.md', text: '---\nname: cite-well\ndescription: Cite well.\n---\n' }] }],
  },
};

/**
 * The project state a row's validate reads and the default fixture lacks, each built with `makeSnapshot`. Rows that need
 * the same state share one snapshot. A row with no entry validates against `makeSnapshot()`, as every other row does.
 */
const COHERENCE_STATE = makeSnapshot({
  coherence: {
    findings: [{ id: FINDING_ID, status: 'open' }],
    sceneMeta: {},
    runs: [{ id: RUN_ID }],
    knowledge: [{ id: FACT_ID, text: 'Mara is the heir' }],
    worldRules: [{ id: RULE_ID }],
  },
});
const STORYBOARD_STATE = makeSnapshot({
  extraNodes: [
    { id: BOARD_ID, parentId: CHAPTER_ONE, type: 'folder', kind: 'storyboard', title: 'The Landing — Shots' },
    { id: SHOT_ID, parentId: BOARD_ID, type: 'shot', title: 'Shot 1' },
  ],
});
const RECIPE_STATE = makeSnapshot({ recipes: [{ name: 'novel', includeRootIds: [MANUSCRIPT] }] });
const DIALOGUE_STATE = makeSnapshot({
  extraNodes: [{ id: DIALOGUE_ID, parentId: CHAPTER_ONE, type: 'dialogue', title: 'The Harbour' }],
});
const SHOW_STATE = makeSnapshot({
  extraNodes: [
    { id: SHOW_ID, parentId: 'manuscript', type: 'folder', kind: 'show', title: 'The Show' },
    { id: EPISODE_ID, parentId: SHOW_ID, type: 'document', kind: 'av-script', title: 'Episode 1' },
  ],
});
const SKILL_STATE = makeSnapshot({ skills: { 'close-third': [{ path: 'SKILL.md', length: 120 }] } });
const pictureRecord = (id: string): NonNullable<ValidationSnapshot['manifest']['assets']>[number] => ({
  id,
  file: `${id}.png`,
  mime: 'image/png',
  sha256: id.slice(2).toLowerCase().padEnd(64, '0'),
  bytes: 1024,
  createdAt: '2026-05-01T09:00:00.000Z',
});
const PICTURE_STATE = makeSnapshot({
  assets: [pictureRecord(PICTURE_ID), pictureRecord(SECOND_PICTURE_ID), pictureRecord(UNUSED_PICTURE_ID)],
  assetLinks: [
    { id: LINK_ONE, assetId: PICTURE_ID, target: { kind: 'node', nodeId: THE_LANDING }, role: 'reference', order: 10 },
    { id: LINK_TWO, assetId: SECOND_PICTURE_ID, target: { kind: 'node', nodeId: THE_LANDING }, role: 'reference', order: 20 },
    {
      id: LINK_PARAGRAPH,
      assetId: PICTURE_ID,
      target: {
        kind: 'paragraph',
        nodeId: THE_LANDING,
        anchor: { from: 0, to: 4, exact: 'The ', prefix: '', suffix: 'ferry', capturedRevision: 1, blockHash: 'ab12cd34ef568890', ordinal: 0 },
        orphaned: true,
      },
      role: 'reference',
      order: 30,
    },
  ],
});
const comicScript = (id: string) => ({ id, parentId: COMIC_BOOK_ID, type: 'document', kind: 'comic-script', title: id }) as const;
const comicPage = { id: COMIC_PAGE_ID, parentId: COMIC_BOOK_ID, type: 'comic-page', title: 'Page 1', comicPage: COMIC_PAGE_VALUE } as const;
const COMIC_STATE = makeSnapshot({
  extraNodes: [
    { id: COMIC_BOOK_ID, parentId: CHAPTER_ONE, type: 'folder', kind: 'comic', title: 'Issue One', comic: { readingDirection: 'ltr' } },
    comicPage,
  ],
});
/** The same book with its script linked and a second script to relink to: the state `comic.setScript` and `comic.scriptFromPages` read. */
const COMIC_LINKED_STATE = makeSnapshot({
  extraNodes: [
    { id: COMIC_BOOK_ID, parentId: CHAPTER_ONE, type: 'folder', kind: 'comic', title: 'Issue One', comic: { scriptDocId: COMIC_SCRIPT_ID } },
    comicPage,
    comicScript(COMIC_SCRIPT_ID),
    comicScript(COMIC_SCRIPT_TWO_ID),
  ],
  bodies: {
    [THE_LANDING]: 'x',
    [COMIC_SCRIPT_ID]: 'PAGE 1 (6 panels)\n\nPANEL 1\n\n1. ELENA VOSS: The ferry is late.\n',
    [COMIC_SCRIPT_TWO_ID]: 'PAGE 1\n',
  },
});
const MEMORY_STATE = makeSnapshot({
  agentFiles: {
    instructions: { path: 'CAOTANG.md', text: 'Old rules.' },
    memory: [{ slug: 'style-dialogue', title: 'Dialogue tags', body: 'Use said.' }],
    declined: new Map(),
    unreadable: [],
  },
});
const SOURCE_STATE = makeSnapshot({
  sources: {
    sources: [{
      id: SOURCE_ID,
      kind: 'pdf',
      title: 'Crossing notes',
      authors: ['Ada Example'],
      year: 2020,
      bibliographyKey: 'crossing2020',
      tags: ['crossing'],
      file: 'sources/s_7K2QX9M4A1.pdf',
      sha256: 'a'.repeat(64),
      text: { sha256: 'b'.repeat(64) },
    }],
    annotations: [{
      id: SOURCE_ANNOTATION_ID,
      sourceId: SOURCE_ID,
      kind: 'highlight',
      note: 'Existing note',
      tags: ['existing'],
    }],
  },
});
const MACRO_STATE = makeSnapshot({ macros: [{ id: MACRO_ID, slug: 'revise-chapter' }] });
const HOOK_STATE = makeSnapshot({ hooks: [{ id: HOOK_ID }] });
const ROW_STATE: Partial<Record<CommandName, ValidationSnapshot>> = {
  'source.annotate': SOURCE_STATE,
  'source.rename': SOURCE_STATE,
  'source.setMeta': SOURCE_STATE,
  'source.delete': SOURCE_STATE,
  'source.retext': SOURCE_STATE,
  'source.reanchor': SOURCE_STATE,
  'macro.delete': MACRO_STATE,
  'hook.delete': HOOK_STATE,
  'project.setInstructions': MEMORY_STATE,
  'memory.write': MEMORY_STATE,
  'memory.forget': MEMORY_STATE,
  'comic.setBook': COMIC_STATE,
  'comic.setPage': COMIC_STATE,
  'comic.setScript': COMIC_LINKED_STATE,
  'comic.scriptFromPages': COMIC_LINKED_STATE,
  'comic.derive': COMIC_LINKED_STATE,
  'comic.letter': COMIC_LINKED_STATE,
  'asset.setMeta': PICTURE_STATE,
  'asset.transcribe': PICTURE_STATE,
  'asset.setLinkMeta': PICTURE_STATE,
  'asset.link': PICTURE_STATE,
  'asset.repin': PICTURE_STATE,
  'asset.makeDocumentLevel': PICTURE_STATE,
  'asset.relink': PICTURE_STATE,
  'asset.storeWorkingCopies': PICTURE_STATE,
  'asset.unlink': PICTURE_STATE,
  'asset.reorderLinks': PICTURE_STATE,
  'asset.delete': PICTURE_STATE,
  'skill.write': SKILL_STATE,
  'skill.delete': SKILL_STATE,
  'skill.setEnabled': SKILL_STATE,
  'coherence.setSceneMeta': COHERENCE_STATE,
  'coherence.setFindingStatus': COHERENCE_STATE,
  'coherence.discardRun': COHERENCE_STATE,
  // A project that has a hall: `hall.clear` refuses one with neither key as a change that changes nothing, so the row needs a hall to clear.
  'hall.clear': makeSnapshot({ hall: { id: 'study', version: 1, starter: 'thesis' } }),
  'coherence.addKnowledgeFact': COHERENCE_STATE,
  'coherence.editKnowledgeFact': COHERENCE_STATE,
  'coherence.removeKnowledgeFact': COHERENCE_STATE,
  'timeline.apply': COHERENCE_STATE,
  'shot.create': STORYBOARD_STATE,
  'shot.setMeta': STORYBOARD_STATE,
  'dialogue.setMeta': DIALOGUE_STATE,
  'script.setShowMeta': SHOW_STATE,
  'script.setEpisodeMeta': SHOW_STATE,
  'recipe.delete': RECIPE_STATE,
  // Both export names check a recipe name the project holds, and the sample names the recipe this state holds.
  'export.compile': RECIPE_STATE,
  'export.compileSelection': RECIPE_STATE,
};

/** A row's sample: the shared default, with the row's own values over it. */
function rowSample(name: CommandName): Record<string, unknown> {
  return { ...PARAM_SAMPLE, ...(ROW_SAMPLE[name] ?? {}) };
}

/** The snapshot a row validates against: its own state when it names one, the default otherwise. */
function snapshotFor(name: CommandName): ValidationSnapshot {
  return ROW_STATE[name] ?? makeSnapshot();
}

describe('§9 the closed v0.1 registry', () => {
  const specRows = readSpecRegistry();

  it('parses all 99 command names out of §9 — so a broken parse fails, not passes', () => {
    // 99: the rows §9 tabulates, one name each. The count is a
    // claim about the parse, not about the registry — if §9's table loses a row this fails, which is the whole point of asserting
    // it separately.
    expect(specRows).toHaveLength(100);
    expect(new Set(specRows.map((r) => r.name)).size).toBe(100);
  });

  it('registers exactly the names §9 tabulates, in §9 order, plus the stated exceptions', () => {
    expect(registeredNames()).toEqual([...specRows.map((r) => r.name), ...UNTABULATED_NAMES]);
    expect(Object.keys(COMMAND_REGISTRY).sort()).toEqual([...COMMAND_NAMES].sort());
  });

  it('holds the exceptions to exactly the names §9 does not tabulate, which is none', () => {
    const tabulated = new Set(specRows.map((r) => r.name));
    // The arithmetic, stated once: 91 names in COMMAND_NAMES, all of them tabulated, so the exception list is empty.
    expect(COMMAND_NAMES, '100 names: every one tabulated in §9').toHaveLength(100);
    expect(specRows.length + UNTABULATED_NAMES.length).toBe(COMMAND_NAMES.length);
    for (const name of UNTABULATED_NAMES) {
      // A stale exception is a red test, not a silent allowance: once §9 lists the
      // name, the exception has to be deleted in the same change.
      expect(tabulated.has(name), `${name} is now in §9 — remove it from the exceptions in this file`).toBe(false);
    }
    // And the registry holds no name beyond §9's table.
    const beyond = COMMAND_NAMES.filter((name) => !tabulated.has(name));
    expect([...beyond].sort()).toEqual([...UNTABULATED_NAMES].sort());
  });

  it("carries §9's own agentRisk and undo columns into every descriptor", () => {
    for (const row of specRows) {
      const entry = COMMAND_REGISTRY[row.name as keyof typeof COMMAND_REGISTRY];
      expect(entry, `no registry entry for ${row.name}`).toBeDefined();
      expect(
        entry?.descriptor.agentRisk,
        `${row.name} agentRisk`,
      ).toBe(row.agentRisk);
      expect(entry?.descriptor.undo, `${row.name} undo`).toBe(row.undo);
    }
  });

  it('marks the five view commands as ephemeral, and the other eighty-two as project state, the two external names apart', () => {
    // §9's view rows say these commands are never persisted and carry no undo, which is `mutates: 'view'` and
    // `undo: 'none'`. The five view commands are the three original ones and the two binder/corkboard names, ephemeral
    // UI state by the same definition. `mutates: 'none'` is the v0.2 `mcp.invoke` row's (extensibility §6: externals
    // are not project state), so it is held apart, and so is `mcp.readResource`, which reads a resource and changes nothing. The
    // arithmetic is asserted, not implied: 92 names are 5 view + 2 external + 85 project mutations.
    const view = [
      'view.setSelection',
      'view.setActiveDoc',
      'view.setScroll',
      'view.setExpanded',
      'view.setCorkboardScope',
    ] as const;
    for (const name of view) {
      const entry = COMMAND_REGISTRY[name];
      expect(entry.descriptor.mutates, `${name} mutates`).toBe('view');
      expect(entry.descriptor.undo, `${name} undo`).toBe('none');
    }
    expect(COMMAND_REGISTRY['mcp.invoke'].descriptor.mutates, 'mcp.invoke mutates').toBe('none');
    expect(COMMAND_REGISTRY['mcp.invoke'].descriptor.undo, 'mcp.invoke undo').toBe('none');
    expect(COMMAND_REGISTRY['mcp.readResource'].descriptor.mutates, 'mcp.readResource mutates').toBe('none');
    expect(COMMAND_REGISTRY['mcp.readResource'].descriptor.undo, 'mcp.readResource undo').toBe('none');
    const external = ['mcp.invoke', 'mcp.readResource', 'extension.install', 'extension.setEnabled', 'extension.remove'] as const;
    for (const name of external) {
      expect(COMMAND_REGISTRY[name].descriptor.mutates, `${name} mutates`).toBe('none');
      expect(COMMAND_REGISTRY[name].descriptor.undo, `${name} undo`).toBe('none');
    }
    const project = COMMAND_NAMES.filter(
      (name) => !(view as readonly string[]).includes(name) && !(external as readonly string[]).includes(name),
    );
    expect(project, 'the project names: 100 less five view names and the five external names').toHaveLength(90);
    for (const name of project) {
      expect(COMMAND_REGISTRY[name].descriptor.mutates, `${name} mutates`).toBe('project');
    }
  });

  it('gives every command a validate, and every one is a function (not a placeholder)', () => {
    for (const name of COMMAND_NAMES) {
      const entry = COMMAND_REGISTRY[name];
      expect(typeof entry.descriptor.validate, `${name} validate`).toBe('function');
    }
  });

  it('isCommandName narrows only the closed set', () => {
    expect(isCommandName('binder.create')).toBe(true);
    expect(isCommandName('export.compile')).toBe(true);
    expect(isCommandName('export.compileSelection')).toBe(true);
    expect(isCommandName('binder.restructure')).toBe(false);
    // `mcp.invoke` is in the closed set as the v0.2 exception above, so it narrows true.
    expect(isCommandName('mcp.invoke')).toBe(true);
    expect(isCommandName('')).toBe(false);
  });
});

/**
 * The harness above read `cells[1]`, `cells[3]` and
 * `cells[4]` and left `cells[2]` — §9's **Params (essentials)** column — unread,
 * so the `CommandParams` map could drift from §9 without anything going red.
 *
 * **What "the code's accepted-key list" means here, stated exactly.** It is the
 * key set of a *successful* `validate` payload — the same observation a review used for
 * the `codex.upsert` narrowing, and the only one a `validate` can make: a
 * descriptor reads `params[key]` and returns a payload built from named fields,
 * so what a caller *passed* is not observable and what *survived* is.
 *
 * **The seam this leaves, named rather than implied.** An undeclared key that a
 * descriptor *accepts and drops* is invisible here — `binder.rename {nodeId,
 * title, order: 99}` still emits `{nodeId, title}` and stays green. That is
 * And refusing it is the decision; this guard makes
 * the key list it will trust trustworthy, which is what the row says it is for.
 *
 * **The second seam, measured — and this instrument is structurally
 * blind to it.** The payload below is *built from §9's own parse*, so the accepted
 * set and the emitted set shrink together: **a key that leaves §9 is invisible
 * here whenever the descriptor treats that key as optional.** Measured, both
 * ways, same file: dropping `title` from `binder.rename`'s cell reds this suite —
 * but on the *refusal* branch (`params.title must be a string`), because that
 * descriptor requires the key — while dropping the optional `divider` from
 * `notes.append` leaves this suite **green**, and what caught that one was
 * `PARAM_SAMPLE` below: the test's own sample values, not the comparison this
 * file exists to make. So sensitivity to spec-side rot is not a property of this
 * guard; it is inherited from whether the descriptor happens to require the key.
 * **Build the `DECLARED_PARAMS` comparison closes it from the code side**, and
 * that is why it is closed at all — it landed eight hours later, and this comment
 * is the one a reader would have trusted in between.
 *
 * **Measured before the guard existed, when §9 had eighteen names and fifteen literals: all fifteen rows already agreed.** So this
 * is not a fix for a live drift — it is the missing half of a closed set: the code conformed and nothing would have said
 * so. The mutations below are what make it more than a comment.
 */
describe("§9's Params column against the code's accepted keys", () => {
  const specRows = readSpecRegistry();
  const withKeys = specRows.filter((r) => specParamKeys(r.params) !== undefined);
  const exempt = specRows.filter((r) => specParamKeys(r.params) === undefined);

  it('parses eighty-eight key lists and three "various" rows — the parse cannot be vacuous', () => {
    // **The control, and it earns its place by having already been needed.**
    // `specParamKeys` reads `undefined` for any cell that is not a `{…}` literal.
    // §9 writes every real Params cell as a backtick code span, so a parser that
    // forgets to strip the backticks returns `undefined` for all sixty-one rows,
    // the parity loop below iterates over nothing, and the suite stays green
    // while guarding nothing at all. That is precisely what the first draft of
    // this guard did during this build; the numbers here are what made it loud.
    // 100 names less the view row's three, which are exempt, leave 97 with a literal.
    expect(specRows).toHaveLength(100);
    expect(withKeys).toHaveLength(97);
    expect(exempt.map((r) => r.name)).toEqual(['view.setSelection', 'view.setActiveDoc', 'view.setScroll']);
    // …and the exemption is earned by the word "various", not by a hardcoded name.
    for (const row of exempt) expect(row.params).toBe('various');
  });

  it('covers every key §9 declares, and invents none', () => {
    const declared = [...new Set(withKeys.flatMap((r) => specParamKeys(r.params)!))].sort();
    // A key is sampled when the shared default names it, or a row's own sample does.
    const sampled = new Set([
      ...Object.keys(PARAM_SAMPLE),
      ...Object.values(ROW_SAMPLE).flatMap((own) => Object.keys(own ?? {})),
    ]);
    expect(
      declared.filter((key) => !sampled.has(key)),
      'a §9 key with no sample value would be silently uncompared',
    ).toEqual([]);
    // **The inverse tripwire, and it is the one that matters for rot.** A sample
    // carrying a key §9 does not declare is a hand-written key list creeping into
    // the test — the fifth copy of §9's column that review named as the trap this
    // whole obligation exists to avoid. The shared default is held to §9's column
    // as a whole; a row's own sample is held to that row's declared keys.
    expect(Object.keys(PARAM_SAMPLE).filter((key) => !declared.includes(key))).toEqual([]);
    for (const [name, own] of Object.entries(ROW_SAMPLE)) {
      const row = withKeys.find((r) => r.name === name);
      expect(row, `${name} has a row sample, so §9 must spell its Params out as a literal`).toBeDefined();
      const rowKeys = specParamKeys(row!.params)!;
      expect(
        Object.keys(own ?? {}).filter((key) => !rowKeys.includes(key)),
        `${name} carries a sample key that its own §9 row does not declare`,
      ).toEqual([]);
    }
    // And every row is sampled in full: a §9 key its payload would carry as `undefined` is a parity diff that says nothing.
    for (const row of withKeys) {
      const sample = rowSample(row.name as CommandName);
      expect(
        specParamKeys(row.params)!.filter((key) => !(key in sample)),
        `${row.name} has no sample for a key §9 declares`,
      ).toEqual([]);
    }
  });

  it('emits exactly the keys §9 declares, for every one of the seventy-one rows', () => {
    for (const row of withKeys) {
      const name = row.name as CommandName;
      const keys = specParamKeys(row.params)!;
      const sample = rowSample(name);
      const payload: Record<string, unknown> = {};
      for (const key of keys) payload[key] = sample[key];

      const entry = COMMAND_REGISTRY[name];
      expect(entry, `no registry entry for ${row.name}`).toBeDefined();
      const result = entry!.descriptor.validate(payload, snapshotFor(name));
      // A refusal means §9 declares a key the descriptor will not accept — the
      // other direction of the same drift, and the one a key-set diff would miss.
      expect(result.ok, `${row.name} refused a payload carrying exactly §9's keys: ${result.ok ? '' : result.error.message}`).toBe(true);
      if (!result.ok) continue;

      expect(
        Object.keys(result.value as object).sort(),
        `${row.name} key set`,
      ).toEqual([...keys].sort());
    }
  });

  it("holds binder.setMeta's nested patch literal to §9's five fields", () => {
    // §9 spells this one out inline — `patch: {status?, label?, keywords_add?,
    // keywords_remove?, style?}` — and this test reads that literal and no other. The
    // top-level parser deliberately does not see nested keys. §9 now has three more
    // nested literals in the same column (`project.setMetadata`'s `patch`,
    // `binder.saveFilter`'s `filter` and `project.saveGoal`'s `goal`), and none of
    // them is compared to its code list here.
    const row = withKeys.find((r) => r.name === 'binder.setMeta')!;
    const nested = row.params.match(/patch:\s*\{([^}]*)\}/);
    expect(nested, `binder.setMeta's nested patch literal not found in §9: ${row.params}`).not.toBeNull();
    const declared = (nested![1] ?? '')
      .split(',')
      .map((p) => p.trim().replace(/\?$/, ''))
      .sort();

    // **`PATCH_KEYS` read out of the code, not typed out here.** This is the one
    // place in §9's column where the code holds a *closed* list of its own, and
    // that list is the drift vector in the direction the payload cannot show: a
    // key added to `PATCH_KEYS` is accepted at runtime but never reaches the
    // emitted patch, so an emitted-keys comparison stays green while the
    // accepted surface widens past the spec. Reading it out of the file is the
    // same discipline as reading §9 out of the file, and it is what keeps this
    // from becoming a second hand-written copy of the list it checks.
    const descriptorsSrc = readFileSync(descriptorsPath, 'utf8');
    const patchKeysDecl = descriptorsSrc.match(/const PATCH_KEYS = \[([^\]]*)\]/);
    expect(patchKeysDecl, 'PATCH_KEYS not found in descriptors.ts').not.toBeNull();
    const accepted = [...(patchKeysDecl![1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1] ?? '').sort();
    expect(accepted, 'the patch fields binder.setMeta accepts').toEqual(declared);

    // …and the list is genuinely enforced, so the comparison above is not
    // describing a constant nothing reads.
    const refusal = COMMAND_REGISTRY['binder.setMeta'].descriptor.validate(
      { nodeId: THE_LANDING, patch: { [`${declared[0]}_extra`]: 'x' } },
      makeSnapshot(),
    );
    expect(refusal.ok, `an undeclared patch field must be refused`).toBe(false);
    if (!refusal.ok) expect(refusal.error.message).toContain('is not a patch field');

    // …and the narrowing still holds: a full patch emits exactly those keys.
    const result = COMMAND_REGISTRY['binder.setMeta'].descriptor.validate(
      { nodeId: THE_LANDING, patch: rowSample('binder.setMeta')['patch'] },
      makeSnapshot(),
    );
    expect(result.ok, result.ok ? '' : result.error.message).toBe(true);
    if (!result.ok) return;
    expect(Object.keys((result.value as { patch: object }).patch).sort()).toEqual(declared);
  });
});

/**
 * **An undeclared params key is refused, not silently
 * dropped.** The suite above proves §9's keys *reach* the payload; this one proves
 * the converse — a key §9 does not declare **cannot be sent at all**.
 *
 * ## Why the table is compared to the spec and not to the code
 *
 * `DECLARED_PARAMS` is a hand-written table, so comparing it to a hand-written
 * expectation would prove only that the table matches itself. §9 is read out of
 * the file by the same `readSpecRegistry` / `specParamKeys` pair the suite above
 * already uses, so **the authority is the document** and the table is the thing
 * held to it. That is the same discipline as the suite above, and it is why this is
 * an extension of that parser rather than a new one — a fifth copy of §9's column
 * would be one more copy to drift.
 *
 * ## What each assertion is for, because three of them can pass vacuously
 *
 * - **The exempt count.** `DECLARED_PARAMS` covers all 85 names, but §9 gives only
 *   82 a literal; the three `view.*` rows are declared here alone. If §9 ever stops
 *   saying "various", or a fourth row does, the counts disagree and it fails rather
 *   than silently widening what the spec constrains.
 * - **The per-name comparison.** Every name, compared **as sets** — §9's
 *   column is unordered prose and a diff on order would report rot that is not
 *   there.
 * - **The refusal itself, per name.** The table agreeing with §9 is a static
 *   claim; the behaviour is a separate one, and a table nothing reads would pass
 *   every comparison above.
 */
describe("§9's closed key set, and the refusal that enforces it", () => {
  const specRows = readSpecRegistry();
  const withKeys = specRows.filter((r) => specParamKeys(r.params) !== undefined);
  const exempt = specRows.filter((r) => specParamKeys(r.params) === undefined);

  it('declares a key set for all 95 names — the closed set cannot have a hole', () => {
    // 89 = every name §9 tabulates (see UNTABULATED_NAMES above, which is empty).
    expect(Object.keys(DECLARED_PARAMS).sort()).toEqual([...COMMAND_NAMES].sort());
    for (const name of COMMAND_NAMES) {
      // `asset.sweep` is the one command that takes no params at all: its declared set is empty, and an empty set still refuses
      // every key (the refusal test below proves it). An empty set here is a statement, not a hole.
      if (name === 'asset.sweep' || name === 'hall.clear') {
        expect(DECLARED_PARAMS[name]).toEqual([]);
        continue;
      }
      expect(DECLARED_PARAMS[name].length, `${name} declares no keys`).toBeGreaterThan(0);
      // No duplicates: a repeated key would make the set smaller than it reads.
      expect(new Set(DECLARED_PARAMS[name]).size, `${name} repeats a key`).toBe(DECLARED_PARAMS[name].length);
    }
  });

  it('declares exactly the keys §9 declares, for the 97 names §9 spells out', () => {
    expect(withKeys).toHaveLength(97);
    for (const row of withKeys) {
      const name = row.name as CommandName;
      // §9 names `kind` on binder.create (command-bus §9 was widened with the media track), so no key is exempt here.
      expect(
        [...DECLARED_PARAMS[name]].sort(),
        `${name}: DECLARED_PARAMS against §9's Params column`,
      ).toEqual([...specParamKeys(row.params)!].sort());
    }
  });

  it('declares the three "various" rows here, and names exactly those three', () => {
    // The exemption is earned by the word in §9, not by a name list — the same
    // control the suite above uses, so a fourth "various" row fails both.
    for (const row of exempt) expect(row.params).toBe('various');
    expect([...VARIOUS_PARAM_NAMES].sort()).toEqual(exempt.map((r) => r.name).sort());
    expect(VARIOUS_PARAM_NAMES).toHaveLength(3);
    // And each of the three is genuinely declared, not left to the read-view.
    for (const name of VARIOUS_PARAM_NAMES) expect(DECLARED_PARAMS[name].length).toBeGreaterThan(0);
  });

  it('refuses an undeclared key for every one of the 90 §9 names that declare keys, naming the key', () => {
    // **The behavioural half.** For each name: a payload built from §9's own
    // keys that validates, and the same payload plus one unknown key that does
    // not. A table nothing reads fails the second half only.
    for (const row of specRows) {
      const name = row.name as CommandName;
      const entry = COMMAND_REGISTRY[name];
      const declared = DECLARED_PARAMS[name];
      const sample = rowSample(name);
      const snapshot = snapshotFor(name);

      // The declared keys first: if these do not validate, the refusal below
      // would pass for the wrong reason (a payload refused for an unrelated
      // defect is still a refusal).
      const good: Record<string, unknown> = {};
      for (const key of declared) {
        // `nodeIds` is named by no §9 literal (the view row says "various"), so no row sample carries it: the one
        // value it can take is supplied here, and only here.
        good[key] = sample[key] ?? (name === 'view.setSelection' ? [THE_LANDING] : undefined);
      }
      const accepted = entry.descriptor.validate(good, snapshot);
      expect(
        accepted.ok,
        `${name} must accept a payload carrying exactly its declared keys: ${accepted.ok ? '' : accepted.error.message}`,
      ).toBe(true);

      const bad = { ...good, __undeclared__: 'x' };
      const refused = entry.descriptor.validate(bad, snapshot);
      expect(refused.ok, `${name} must refuse an undeclared key`).toBe(false);
      if (refused.ok) continue;
      expect(refused.error.code, `${name} refusal code`).toBe('invalid-params');
      expect(refused.error.message, `${name} refusal names the key`).toContain('"__undeclared__"');
      // §7: the corrective surface, not a bare code — the model needs the set. A command with no params says so instead.
      if (declared.length === 0) expect(refused.error.correctiveHint, `${name} hint says it takes no params`).toContain('takes no params at all');
      else expect(refused.error.correctiveHint, `${name} hint lists the accepted keys`).toContain(declared[0]!);
    }
  });

  it('names the accepted keys in the hint, and the command in the message', () => {
    // The exact case this guards: `binder.rename` used to answer `ok` with
    // `{nodeId, title}` and no complaint at all.
    const refused = COMMAND_REGISTRY['binder.rename'].descriptor.validate(
      { nodeId: THE_LANDING, title: 'A New Name', order: 99 },
      makeSnapshot(),
    );
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.error.message).toBe('binder.rename takes no param "order"');
    expect(refused.error.target).toBe('order');
    expect(refused.error.correctiveHint).toContain('binder.rename accepts only: nodeId, title');
  });

  it('refuses several undeclared keys at once, naming every one', () => {
    // One round trip, not one per key: a model that has to resubmit per typo is
    // the failure mode §2's per-op listing exists to prevent.
    const refused = COMMAND_REGISTRY['binder.rename'].descriptor.validate(
      { nodeId: THE_LANDING, title: 'X', order: 1, parentId: 'x' },
      makeSnapshot(),
    );
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.error.message).toContain('"order"');
    expect(refused.error.message).toContain('"parentId"');
    expect(refused.error.message).toContain('takes no params');
  });

  it('refuses an undeclared key set to undefined — presence, not value', () => {
    // `{nodeId, title, order: undefined}` is a caller that believes it is
    // sending an ordering instruction. A declared optional key (`expectedRevision?`,
    // `divider?`) may of course be absent; an *undeclared* one may not be present
    // at all, or the emitted payload stops meaning what was submitted.
    const refused = COMMAND_REGISTRY['binder.rename'].descriptor.validate(
      { nodeId: THE_LANDING, title: 'X', order: undefined },
      makeSnapshot(),
    );
    expect(refused.ok, 'an undeclared key present as undefined must still be refused').toBe(false);
  });

  it('still accepts a declared optional key that is absent', () => {
    // The counterpart, so the rule above cannot be satisfied by refusing anything
    // shaped like an optional: `doc.write` declares `expectedRevision?`.
    const withoutRevision = COMMAND_REGISTRY['doc.write'].descriptor.validate(
      { docId: THE_LANDING, body: 'New body.' },
      makeSnapshot(),
    );
    expect(withoutRevision.ok, withoutRevision.ok ? '' : withoutRevision.error.message).toBe(true);

    const withDivider = COMMAND_REGISTRY['notes.append'].descriptor.validate(
      { nodeId: THE_LANDING, text: 'More.' },
      makeSnapshot(),
    );
    expect(withDivider.ok, withDivider.ok ? '' : withDivider.error.message).toBe(true);
  });

  it('binds the refusal to the command that owns the key, not a shared list', () => {
    // A key valid for one name and not another: `format` belongs to the two
    // export names, `nodeId` to none of them. If the check ran against a union
    // of every declared key, both of these would be accepted.
    const compile = COMMAND_REGISTRY['export.compile'].descriptor.validate(
      { format: 'md', nodeId: THE_LANDING },
      makeSnapshot(),
    );
    expect(compile.ok, 'export.compile must refuse a binder key').toBe(false);

    const rename = COMMAND_REGISTRY['binder.rename'].descriptor.validate(
      { nodeId: THE_LANDING, title: 'X', format: 'markdown' },
      makeSnapshot(),
    );
    expect(rename.ok, 'binder.rename must refuse an export key').toBe(false);
  });

  it('still refuses a non-object params — the shape check is not lost', () => {
    // The reason the two checks are one function: the combined helper must not
    // have replaced §2's own refusal.
    for (const bad of [null, undefined, 'a string', 42, ['an', 'array']]) {
      const refused = COMMAND_REGISTRY['binder.rename'].descriptor.validate(bad, makeSnapshot());
      expect(refused.ok, `params ${JSON.stringify(bad) ?? String(bad)} must be refused`).toBe(false);
      if (refused.ok) continue;
      expect(refused.error.message).toContain('params must be an object');
    }
  });

  it('runs the key check BEFORE the field checks, so a typo is not a cascade', () => {
    // `titl` is a misspelling of a key this command does declare. The useful
    // refusal is "no param named titl"; the useless one walks the caller through
    // "params.title must be a string, got undefined" for a payload that was never
    // going to validate.
    const refused = COMMAND_REGISTRY['binder.rename'].descriptor.validate(
      { nodeId: THE_LANDING, titl: 'A New Name' },
      makeSnapshot(),
    );
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.error.message).toContain('"titl"');
    expect(refused.error.message).not.toContain('must be a string');
  });
});

/**
 * The codex half of the same obligation, and the one that is not cosmetic.
 *
 * `codex.upsert`'s ops went through `narrowCodexOp`, which **dropped** an
 * undeclared op key on the floor. That was the most consequential silent drop in
 * the package: codex.md §2 makes `origin` harness-owned and load-bearing (hand-authored
 * outranks agent-inferred, so it decides which entry is canon), so an agent
 * passing `origin: 'agent'` was told `ok` about an entry stamped from
 * `context.issuedBy` — a success reported for a write that did not happen.
 *
 * **It is a per-op failure, not a top-level refusal**, because codex.md §7
 * validates the batch as a whole and §2 requires failures listed per-op. The test
 * asserts that, because a top-level refusal would report one bad op and hide the
 * other four from the model.
 */
describe('codex.upsert — an undeclared op key is a per-op refusal', () => {
  it('refuses `origin`, and the hint says who owns provenance', () => {
    const refused = COMMAND_REGISTRY['codex.upsert'].descriptor.validate(
      { entries: [{ action: 'create', name: 'Someone New', origin: 'agent' }] },
      makeSnapshot(),
    );
    expect(refused.ok, 'an op carrying origin must be refused').toBe(false);
    if (refused.ok) return;
    expect(refused.error.message).toContain('"origin"');
    expect(refused.error.message).toContain('codex.upsert entry');
    // The specific hint lives on the **per-op** failure: `batchRefusal`'s own
    // top-level hint is generic on purpose ("fix every listed op and resend the
    // whole batch"), so asserting against the top-level one would be asserting
    // the generic text and pass for the wrong reason.
    const failure = refused.error.details?.failures?.[0];
    expect(failure?.target).toBe('entries[0].origin');
    // The hint has to answer the question the caller was actually asking.
    expect(failure?.correctiveHint).toContain('harness');
  });

  it('lists every failing op, so a batch with one bad key names the good ones too', () => {
    const refused = COMMAND_REGISTRY['codex.upsert'].descriptor.validate(
      {
        entries: [
          { action: 'create', name: 'Fine', origin: 'agent' },
          { action: 'create', name: 'Also Fine' },
          { action: 'create', name: 'Bad Key', updatedAt: 'yesterday' },
        ],
      },
      makeSnapshot(),
    );
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    const failures = refused.error.details?.failures ?? [];
    expect(failures).toHaveLength(2);
    expect(failures.map((f) => f.target)).toEqual(['entries[0].origin', 'entries[2].updatedAt']);
  });

  it('accepts an op carrying every declared field, so the rule is not a blanket refusal', () => {
    const accepted = COMMAND_REGISTRY['codex.upsert'].descriptor.validate(
      {
        entries: [
          {
            action: 'create',
            name: 'Someone New',
            aliases: ['The New One'],
            type: 'character',
            description: 'A description.',
            includePolicy: 'detected',
            caseSensitive: false,
            exclude: ['Nothing'],
            keywords: ['sea'],
          },
        ],
      },
      makeSnapshot(),
    );
    expect(accepted.ok, accepted.ok ? '' : accepted.error.message).toBe(true);
  });

  it('keeps narrowCodexOp in place as defence in depth, not as the enforcement', () => {
    // The emitted op is still narrowed to the declared fields. If the key check
    // above were deleted, this narrowing would still hold — and the payload would
    // still be *silently* missing the field, which is the defect the key check exists to
    // remove. Asserting only the narrowing is asserting the old behaviour.
    const result = COMMAND_REGISTRY['codex.upsert'].descriptor.validate(
      { entries: [{ action: 'create', name: 'Someone New' }] },
      makeSnapshot(),
    );
    expect(result.ok, result.ok ? '' : result.error.message).toBe(true);
    if (!result.ok) return;
    expect(Object.keys((result.value as { entries: object[] }).entries[0]!).sort()).toEqual(['action', 'name']);
  });
});

describe('one lookup, and the half-built state', () => {
  it('buildRegistry returns an independent table, not a shared singleton', () => {
    const first = buildRegistry();
    const second = buildRegistry();
    expect(first).not.toBe(second);
    expect(first['binder.rename']).not.toBe(second['binder.rename']);
    expect(first['binder.rename'].descriptor).toBe(COMMAND_REGISTRY['binder.rename'].descriptor);
  });

  it('lookupCommand returns the entry for every registered name', () => {
    for (const name of COMMAND_NAMES) {
      const found = lookupCommand(name);
      expect(found.ok, `${name} should be found`).toBe(true);
    }
  });

  it('lookupCommand refuses an unknown name with a refusal, not a crash', () => {
    const found = lookupCommand('binder.explode' as 'binder.create');
    expect(found.ok).toBe(false);
    if (found.ok) return;
    expect(found.error.code).toBe('not-found');
    expect(found.error.message).toContain('"binder.explode" is not a v0.1 command');
    // The corrective hint has to be usable: it lists the closed set.
    expect(found.error.correctiveHint).toContain('binder.create');
    expect(found.error.correctiveHint).toContain('project.deleteNode');
  });

  it('a registered name with no implementation is refused, and refuses to throw', () => {
    // docs/decisions.md acceptance criterion.
    //
    // The claim that matters is not "everything is refused" — the `view.*`
    // applies are in the bus — it is "**a name without an implementation is
    // refused**", so the set is derived from the registry rather than asserted
    // as a round number, and the control
    // below keeps the derivation from passing on an empty set.
    const withoutApply = COMMAND_NAMES.filter((name) => COMMAND_REGISTRY[name].apply === undefined);
    expect(withoutApply.length).toBeGreaterThan(0);

    for (const name of withoutApply) {
      let result: ReturnType<typeof resolveCommand> | undefined;
      expect(() => {
        result = resolveCommand(name);
      }, `${name} must not throw`).not.toThrow();
      expect(result?.ok, `${name} has no apply, so it must be refused`).toBe(false);
    }
  });

  it('the unimplemented set is exactly the ninety-five names that are not the view family', () => {
    // The control for the test above: the five view names are the only ones the bus's own registry gives an apply, so the
    // refused set is exactly the other 94 (99 less five).
    const withApply = COMMAND_NAMES.filter((name) => COMMAND_REGISTRY[name].apply !== undefined);
    expect(withApply).toHaveLength(5);
    expect(new Set(withApply)).toEqual(new Set(VIEW_COMMAND_NAMES));
    expect(COMMAND_NAMES.length - withApply.length, '100 names less the five view applies').toBe(95);
    expect(COMMAND_REGISTRY['export.compile'].apply).toBeUndefined();
  });

  it('the refusal is model-facing: prose naming the command, a hint, and zero partial effects', () => {
    const resolved = resolveCommand('export.compile');
    expect(resolved.ok).toBe(false);
    if (resolved.ok) return;
    const { error } = resolved;
    // §7: "never a bare code" — the message is prose, not the code repeated.
    expect(error.message).not.toBe(error.code);
    expect(error.message).toContain('export.compile');
    expect(error.message).toContain('nothing was written');
    // §4: a refusal names the corrective surface.
    expect(error.correctiveHint).toContain('do not retry export.compile');
    expect(error.correctiveHint).toContain('not available in this build');
  });

  it('export.compile is registered with a real descriptor and still no effect', () => {
    // Delegated 3: the name ships now, the effect with the exporter, and
    // omitting the row would make §9's closed set a lie.
    const found = lookupCommand('export.compile');
    expect(found.ok).toBe(true);
    if (!found.ok) return;
    expect(found.value.descriptor.agentRisk).toBe('write-confirm');
    expect(found.value.descriptor.undo).toBe('compensable');
    expect(found.value.apply).toBeUndefined();
  });

  it('the refused path and the found path differ, so the guard is not a no-op', () => {
    // A guard that returns the same thing either way would pass every case above
    // while constraining nothing. `lookupCommand` succeeds where `resolveCommand`
    // refuses: same name, same registry, two different answers.
    const looked = lookupCommand('binder.rename');
    const resolved = resolveCommand('binder.rename');
    expect(looked.ok).toBe(true);
    expect(resolved.ok).toBe(false);
    if (looked.ok) expect(looked.value.apply).toBeUndefined();
  });
});

describe('the descriptor a command is reached through', () => {
  it('is the same object whether reached by lookup or by table index', () => {
    const found = lookupCommand('binder.setSynopsis');
    if (!found.ok) throw new Error('binder.setSynopsis must be registered');
    expect(found.value).toBe(COMMAND_REGISTRY['binder.setSynopsis']);
  });

  it('reserves exactly the three fixed roots project-format §2 names', () => {
    // project-format §2: "Reserved ids: `root`, `manuscript`, `research`
    // (fixed roots, not deletable)". The bus declares this list itself because
    // the dependency runs store → bus; the canonical copy is `packages/store`'s
    // FIXED_ROOT_IDS, and the two must not drift apart silently.
    expect(FIXED_ROOT_IDS).toEqual(['root', 'manuscript', 'research']);
    for (const id of FIXED_ROOT_IDS) expect(isFixedRootId(id), id).toBe(true);
    for (const id of [THE_LANDING, CHAPTER_ONE, 'manuscripts', '']) {
      expect(isFixedRootId(id), id).toBe(false);
    }
  });
});

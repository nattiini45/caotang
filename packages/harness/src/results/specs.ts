/** Each callable row's result spec (results.ts says how they are read). */

import { COHERENCE_REVIEW_RESULT, COHERENCE_SCAN_RESULT, COHERENCE_SET_STATUS_RESULT } from '@caotang/coherence';
import { DIALOGUE_DRAFT_RESULT, DIALOGUE_TABLE_RESULT } from '@caotang/dialogue';
import { TOOL_SEARCH_RESULT } from '@caotang/mcp-client';

import type { ToolName } from '../metadata.js';
import { param, type ObjectSpec } from '../schema.js';
import { sessionHistoryResult } from '../tools/session-history.js';
import { textSearchResult } from '../tools/text-search.js';
import { sourceListResult, sourceReadResult } from '../tools/source-reads.js';
import { sourceSearchResult } from '../tools/source-search.js';
import { sourceCiteResult } from '../tools/source-cite.js';
import { researchGapResult, researchReadResult, researchSaveResult } from '../tools/research.js';

/* ------------------------------------------------------------------ *
 * Shared pieces
 * ------------------------------------------------------------------ */

/** A node named by its id and title. */
export const ref = (what: string) =>
  param.object(`The ${what}.`, { id: param.string(`The ${what}'s id.`), title: param.string(`The ${what}'s title.`) }, ['id', 'title']);

export const strings = (what: string) => param.list(what, param.string('One entry.'));

/** The specs more than one row answers with: an apply answers as the row it mirrors. */

export const synopsisFillResult = param.object(
  'The synopses written.',
  {
    rows: param.list(
      'One row per document.',
      param.object(
        'One document.',
        { doc: ref('document'), action: param.choice('Whether the document had a synopsis.', ['create', 'replace']), words: param.integer('Words in the new synopsis.') },
        ['doc', 'action', 'words'],
      ),
    ),
    count: param.integer('How many synopses were set.'),
  },
  ['rows', 'count'],
);

export const sceneDraftResult = param.object(
  'Where the draft went.',
  {
    doc: ref('document'),
    mode: param.choice('How the draft was placed.', ['draft', 'continue', 'rewrite_selection']),
    words: param.integer('Words in the draft.'),
    range: param.object('The range the draft took.', { from: param.integer('Start offset.'), to: param.integer('End offset.') }, ['from', 'to']),
    revision: param.integer('The document\'s revision after the write.'),
  },
  ['doc', 'mode', 'words', 'range', 'revision'],
);

export const continuityScanResult = param.object(
  'The findings, checked.',
  {
    scope: strings('The titles of the documents checked.'),
    aspects: strings('The aspects asked for.'),
    findings: param.list(
      'One entry per problem.',
      param.object(
        'One finding.',
        {
          aspect: param.choice('What the problem concerns.', ['timeline', 'characters', 'props', 'custom']),
          severity: param.choice('How much it matters.', ['info', 'minor', 'major']),
          docs: strings('The documents the problem spans.'),
          quote: param.string('The quoted span.'),
          note: param.string('What conflicts.'),
        },
        ['aspect', 'severity', 'docs', 'quote', 'note'],
      ),
    ),
    count: param.integer('How many findings.'),
  },
  ['scope', 'aspects', 'findings', 'count'],
);

export const shotsDeriveResult = param.object(
  'The storyboard that was created.',
  {
    folder: param.string('The storyboard folder\'s title.'),
    scene: param.string('The scene\'s title.'),
    shots: param.integer('How many shots were created.'),
  },
  ['folder', 'scene', 'shots'],
);

export const promptDraftResult = param.object(
  'The prompts written.',
  { vendor: param.string('The vendor template.'), writes: param.integer('How many shots got a prompt.') },
  ['vendor', 'writes'],
);

const helperResultFields = {
  agent: param.choice('Which agent ran.', ['reader', 'general']),
  agentPath: param.string('Where the agent sat in the turn.'),
  status: param.choice('How the agent ended.', ['done', 'partial', 'failed']),
  summary: param.string('The agent\'s summary.'),
  proposedSteps: param.list('The steps the agent would take.', param.freeObject('One plan step.')),
  read: strings('The ids of the documents the agent read.'),
  usage: param.object(
    'What the agent used.',
    { modelCalls: param.integer('Model calls.'), promptTokens: param.integer('Prompt tokens.'), completionTokens: param.integer('Completion tokens.') },
    ['modelCalls', 'promptTokens', 'completionTokens'],
  ),
};

export const briefMessage = param.object('One message.', { role: param.string('system or user.'), content: param.string('Its text.') }, ['role', 'content']);

export const briefBaseParts = {
  briefId: param.string('The brief to name when applying.'),
  expiresAt: param.string('When the brief stops being accepted, as an ISO time.'),
  framing: param.string('What the host is told about the messages.'),
  reply: param.string('What to do with the reply.'),
  applyWith: param.freeObject('The params to pass to the apply tool, less the reply.'),
  applyTool: param.choice('The tool that applies the reply.', ['scene.apply', 'dialogue.apply', 'shots.apply']),
  droppedContext: strings('What the context assembly left out.'),
};
const briefParts = {
  ...briefBaseParts,
  revision: param.integer('The revision the brief was made against.'),
  messages: param.list('The messages for the host\'s model.', briefMessage),
};
const briefRequired = ['briefId', 'revision', 'expiresAt', 'framing', 'messages', 'reply', 'applyWith', 'applyTool', 'droppedContext'] as const;

/** A row declared open with no keys yet: its tool's own module shapes its data (`RESULT_CLOSED` leaves it out). */
const openResult = (what: string) => param.object(what, {}, []);

/* ------------------------------------------------------------------ *
 * The table
 * ------------------------------------------------------------------ */

/** A tool that can be called: every registry row but the plan protocol. */
export type CallableToolName = Exclude<ToolName, 'agent.plan'>;
/** The rows the first-load registry declares. Host-only rows join through `HarnessOptions.additionalEntries`. */
export type CoreCallableToolName = Exclude<CallableToolName, 'synopsis.brief' | 'synopsis.apply' | 'prompt.brief' | 'prompt.apply' | 'continuity.brief' | 'continuity.apply' | 'coherence.brief' | 'coherence.apply'>;

/** Each callable row's result spec, keyed by tool name. A row left out is a compile error. */
export const RESULT_SPECS = {
  // The thirteen callable v0.1 rows.
  'project.overview': param.object(
    'The open project at a glance.',
    {
      title: param.string('The project name.'),
      empty: param.boolean('True when the project has no documents.'),
      tree: param.list(
        'Every part of the binder, with what each holds.',
        param.object(
          'One part.',
          {
            id: param.string('The node id.'),
            title: param.string('The title.'),
            type: param.string('folder, document or another node type.'),
            status: param.nullable(param.string('The status id, when one is set.')),
            children: param.list(
              'What the part holds, as many as the response cap allowed.',
              param.object(
                'One child.',
                {
                  id: param.string('The node id.'),
                  title: param.string('The title.'),
                  type: param.string('The node type.'),
                  status: param.nullable(param.string('The status id, when one is set.')),
                },
                ['id', 'title', 'type', 'status'],
              ),
            ),
            childrenTotal: param.integer('How many children the part holds, when the list is shorter.'),
          },
          ['id', 'title', 'type', 'status', 'children'],
        ),
      ),
      vocabulary: param.object(
        'The statuses and labels the project defines.',
        {
          statuses: param.list('The statuses.', param.object('One term.', { id: param.string('Its id.'), name: param.string('Its name.') }, ['id', 'name'])),
          labels: param.list('The labels.', param.object('One term.', { id: param.string('Its id.'), name: param.string('Its name.') }, ['id', 'name'])),
        },
        ['statuses', 'labels'],
      ),
      totalWords: param.integer('Words in the documents the agent may read.'),
      session: param.nullable(
        param.object(
          'Today\'s writing against the session target.',
          { todayWords: param.integer('Words written today.'), target: param.nullable(param.integer('The session target, when one is set.')) },
          ['todayWords', 'target'],
        ),
      ),
      savedFilters: param.integer('How many binder filters are saved.'),
      filters: param.list('The saved filters.', param.object('One filter.', { id: param.string('Its id.'), name: param.string('Its name.') }, ['id', 'name'])),
      goals: param.list(
        'The writing goals.',
        param.object('One goal.', { id: param.string('Its id.'), name: param.string('Its target\'s title.'), target: param.number('Its target.') }, ['id', 'name', 'target']),
      ),
      hall: param.object(
        'The hall the project started from, when it has one (halls.md §7.4).',
        { id: param.string('Its id.'), name: param.string('Its name, in the writer’s language.'), starter: param.string('The starting point inside it, when one was chosen.') },
        ['id', 'name'],
      ),
      withheld: param.integer('How many nodes a rule keeps from the agent, when any.'),
    },
    ['title', 'empty', 'tree', 'vocabulary', 'totalWords', 'session', 'savedFilters', 'filters', 'goals'],
  ),
  'binder.read_tree': param.object(
    'The nodes under the start node, in binder order.',
    {
      root: ref('start node'),
      depth: param.integer('The levels read below the start node.'),
      include: param.choice('What each node carries beyond its place.', ['counts', 'synopsis', 'none']),
      nodes: param.list(
        'The nodes, as many as the response cap allowed.',
        param.object(
          'One node.',
          {
            id: param.string('The node id.'),
            title: param.string('The title.'),
            type: param.string('The node type.'),
            parentId: param.nullable(param.string('The parent\'s id.')),
            order: param.number('The position among its siblings.'),
            depth: param.integer('Levels below the start node.'),
            status: param.nullable(param.string('The status id.')),
            label: param.nullable(param.string('The label id.')),
            synopsis: param.string('The synopsis, when include is synopsis.'),
            words: param.integer('The word count, when include is counts.'),
          },
          ['id', 'title', 'type', 'parentId', 'order', 'depth', 'status', 'label'],
        ),
      ),
      total: param.integer('How many nodes the read found.'),
      truncated: param.boolean('True when the list stops short of total.'),
      withheld: param.integer('How many nodes a rule keeps from the agent, when any.'),
      note: param.string('Why and where the list was cut.'),
    },
    ['root', 'depth', 'include', 'nodes', 'total', 'truncated'],
  ),
  'doc.read': param.object(
    'The document, as text (detailed) or as structure and a lead (concise).',
    {
      doc: ref('document'),
      range: param.object(
        'The range read, when one was asked for.',
        { from: param.integer('Start offset.'), to: param.integer('End offset.'), length: param.integer('The body length.') },
        ['from', 'to', 'length'],
      ),
      format: param.choice('The form the answer is in.', ['detailed', 'concise']),
      text: param.string('The text, when detailed.'),
      words: param.integer('The word count, when detailed.'),
      characters: param.integer('The character count, when detailed.'),
      structure: param.object(
        'The document\'s shape, when concise.',
        {
          words: param.integer('Words.'),
          characters: param.integer('Characters.'),
          paragraphs: param.integer('Paragraphs.'),
          scenes: param.integer('Scenes.'),
          headings: param.list('The first headings.', param.object('One heading.', { level: param.integer('1 to 6.'), text: param.string('Its text.') }, ['level', 'text'])),
        },
        ['words', 'characters', 'paragraphs', 'scenes', 'headings'],
      ),
      synopsis: param.string('The synopsis, when concise.'),
      lead: param.string('The first words, when concise.'),
    },
    ['doc', 'format'],
  ),
  'notes.read': param.object(
    'The inspector fields asked for.',
    {
      doc: ref('document'),
      synopsis: param.string('The synopsis.'),
      keywords: strings('The keywords.'),
      notes: param.string('The notes, cut to the response cap when long.'),
    },
    ['doc'],
  ),
  'meta.set': param.object(
    'The nodes changed, and the patch applied to each.',
    {
      changed: param.list('The nodes changed.', param.object('One node.', { id: param.string('Its id.'), title: param.string('Its title.') }, ['id', 'title'])),
      patch: param.object(
        'The fields that were set.',
        {
          status: param.string('The status id.'),
          label: param.string('The label id.'),
          keywords_add: strings('Keywords added.'),
          keywords_remove: strings('Keywords removed.'),
        },
        [],
      ),
    },
    ['changed', 'patch'],
  ),
  'notes.append': param.object(
    'The document, and how much was appended to its notes.',
    { doc: ref('document'), appended: param.integer('Characters appended.') },
    ['doc', 'appended'],
  ),
  'synopsis.fill': synopsisFillResult,
  'scene.draft': sceneDraftResult,
  'binder.restructure': param.object(
    'The batch that ran.',
    { applied: param.integer('How many operations ran.'), operations: strings('One line per operation.') },
    ['applied', 'operations'],
  ),
  'continuity.scan': continuityScanResult,
  'export.compile': param.object(
    'What was compiled, and what the exporter reported.',
    {
      scope: param.choice('The whole manuscript or a part of it.', ['manuscript', 'part']),
      format: param.string('The export format.'),
      command: param.choice('The command that ran.', ['export.compile', 'export.compileSelection']),
      includeRootIds: strings('The nodes a part export started from.'),
      result: param.nullable(param.freeObject('What the exporter reported for the artifact.')),
      recipe: param.string('The recipe applied, when one was named.'),
    },
    ['scope', 'format', 'command', 'includeRootIds', 'result'],
  ),
  'codex.read': param.object(
    'The codex entries matched.',
    {
      entries: param.list('The entries, as many as the limit allowed.', param.freeObject('One codex entry.')),
      total: param.integer('How many entries matched.'),
      truncated: param.boolean('True when the list stops short of total.'),
      withheld: param.integer('How many entries a rule keeps from the agent, when any.'),
      note: param.string('Why the list was cut.'),
    },
    ['entries', 'total', 'truncated'],
  ),
  'codex.write': param.object(
    'The entries written.',
    {
      created: strings('The ids of the entries created.'),
      updated: strings('The ids of the entries updated.'),
      attachmentChanges: param.integer('How many attachments changed.'),
      diffs: param.list('One diff per entry, as many as the response cap allowed.', param.freeObject('One entry\'s old and new fields.')),
      diffsOmitted: param.integer('How many diffs the cap left out.'),
    },
    ['created', 'updated', 'attachmentChanges', 'diffs'],
  ),
  // The extension rows.
  'doc.import': param.object(
    'The document that was created.',
    {
      doc: ref('document'),
      parent: param.object('The folder it went under.', { title: param.string('Its title.') }, ['title']),
      words: param.integer('Words imported.'),
      characters: param.integer('Characters stored.'),
      scan: param.freeObject('Passages that read like instructions to a model, when any.'),
    },
    ['doc', 'parent', 'words', 'characters'],
  ),
  'codex.import': param.object(
    'The entries created from the document.',
    {
      created: strings('The ids of the entries created.'),
      attached: param.integer('How many entries were attached to the document.'),
      origin: param.choice('Always import.', ['import']),
      diffs: param.list('One card per entry, as many as the response cap allowed.', param.freeObject('One entry as imported.')),
      diffsOmitted: param.integer('How many cards the cap left out.'),
      scan: param.freeObject('Passages that read like instructions to a model, when any.'),
    },
    ['created', 'attached', 'origin', 'diffs'],
  ),
  'coherence.scan': COHERENCE_SCAN_RESULT,
  'coherence.review': COHERENCE_REVIEW_RESULT,
  'coherence.setFindingStatus': COHERENCE_SET_STATUS_RESULT,
  'tool.search': TOOL_SEARCH_RESULT,
  'shots.derive': shotsDeriveResult,
  'shots.annotate': param.object(
    'How many shots changed.',
    { changed: param.integer('Shots changed.'), unchanged: param.integer('Shots that already had these values.') },
    ['changed', 'unchanged'],
  ),
  'prompt.draft': promptDraftResult,
  'prompt.variant': param.object(
    'Three alternatives for one field of one shot. Nothing is written until one is picked.',
    {
      shotId: param.string('The shot.'),
      shotNumber: param.integer('The shot\'s number.'),
      vendor: param.string('The vendor template.'),
      variation: param.string('What varies.'),
      field: param.choice('The field the alternatives replace.', ['prompt.camera', 'prompt.style', 'audio.ambient']),
      current: param.string('The field now.'),
      alternatives: param.list('The alternatives.', param.freeObject('One alternative.')),
      base: param.string('The shot\'s vendor record at staging, as JSON.'),
      model: param.string('The model that wrote them.'),
    },
    ['shotId', 'shotNumber', 'vendor', 'variation', 'field', 'current', 'alternatives', 'base', 'model'],
  ),
  'dialogue.draft': DIALOGUE_DRAFT_RESULT,
  'dialogue.table': DIALOGUE_TABLE_RESULT,
  'skill.load': param.object(
    'The skill, loaded for this turn.',
    {
      skill: param.string('The skill\'s name.'),
      label: param.string('The label the writer sees.'),
      instructions: param.string('The skill\'s instructions.'),
      allowedTools: strings('The effective tool-name intersection for this turn; absent when unrestricted, empty when none are allowed.'),
      note: param.string('Script and unknown-tool notices.'),
      files: strings('Reference and asset paths skill.read can request.'),
    },
    ['skill', 'label', 'instructions'],
  ),
  'skill.read': param.object(
    'One skill reference, read whole.',
    { skill: param.string('The skill’s name.'), path: param.string('The file’s path.'), text: param.string('The file’s text.') },
    ['skill', 'path', 'text'],
  ),
  'hall.describe': param.object(
    'The project’s hall, described in plain words.',
    {
      hall: param.object('The hall the project started from.', { id: param.string('Its id.'), name: param.string('Its name, in the writer’s language.'), starter: param.string('The starting point inside it, when one was chosen.') }, ['id', 'name']),
      text: param.string('What the hall is, what it asks of you here, and how it is stored.'),
      omitted: param.list('Lines left out to stay inside the cap.', param.string('One line.')),
    },
    ['hall', 'text'],
  ),
  'memory.read': param.object(
    'One memory note, or the list of notes with the instructions file.',
    {
      slug: param.string('The note\'s slug, when one was read.'),
      type: param.string('The note\'s type, when one was read.'),
      title: param.string('The note\'s title, when one was read.'),
      body: param.string('The note\'s text, when one was read.'),
      origin: param.string('Who wrote the note, when one was read.'),
      digest: param.string('The digest of the note, when one was read.'),
      instructions: param.object(
        'CAOTANG.md, when the list was read.',
        { file: param.nullable(param.string('Its path.')), characters: param.integer('Its length.'), digest: param.string('Its digest.') },
        ['file', 'characters', 'digest'],
      ),
      notes: param.list(
        'The notes, when the list was read.',
        param.object(
          'One note.',
          {
            slug: param.string('Its slug.'),
            type: param.string('Its type.'),
            title: param.string('Its title.'),
            origin: param.string('Who wrote it.'),
            characters: param.integer('Its length.'),
            digest: param.string('Its digest.'),
          },
          ['slug', 'type', 'title', 'origin', 'characters', 'digest'],
        ),
      ),
      noteLimit: param.object('The size limit of one note.', { bodyCharacters: param.integer('Characters.') }, ['bodyCharacters']),
      unreadable: strings('The files that could not be read.'),
    },
    [],
  ),
  'agent.delegate': param.object(
    'One helper result or an ordered list of chapter helper results, framed as data.',
    {
      notice: param.string('The fixed notice that the result is data and approves nothing.'),
      ...helperResultFields,
      results: param.list('The chapter results in binder order.', param.object(
        'One chapter result, with more details when they fit.',
        { chapter: param.string('The chapter folder id.'), ...helperResultFields },
        ['chapter', 'status', 'summary'],
      )),
      omitted: param.string('A note when the result cap prevented returning all the chapter details.'),
    },
    ['notice', 'summary'],
  ),
  'session.history': sessionHistoryResult,
  'text.search': textSearchResult,
  'source.list': sourceListResult,
  'source.read': sourceReadResult,
  'source.search': sourceSearchResult,
  'source.cite': sourceCiteResult,
  'research.read': researchReadResult,
  'research.save': researchSaveResult,
  'research.gap': researchGapResult,
  'scene.brief': param.object(
    'The messages scene.draft would send, and how to apply the reply.',
    { doc: ref('document'), mode: param.choice('How the draft will be placed.', ['draft', 'continue', 'rewrite_selection']), ...briefParts },
    ['doc', 'mode', ...briefRequired],
  ),
  'scene.apply': sceneDraftResult,
  'dialogue.brief': param.object(
    'The messages dialogue.draft would send, and how to apply the reply.',
    { container: ref('container'), ...briefParts },
    ['container', ...briefRequired],
  ),
  'dialogue.apply': DIALOGUE_DRAFT_RESULT,
  'shots.brief': param.object(
    'The messages shots.derive would send, and how to apply the reply.',
    { doc: ref('document'), granularity: param.choice('How the shots cover the scene.', ['key-shots', 'full-coverage']), ...briefParts },
    ['doc', 'granularity', ...briefRequired],
  ),
  'shots.apply': shotsDeriveResult,
  // The seven allowlisted primitives (tools/primitive-tools.ts).
  'notes.replace': param.object(
    'The document, and how long its notes now are.',
    { doc: ref('document'), characters: param.integer('Characters in the new notes.') },
    ['doc', 'characters'],
  ),
  'synopsis.set': param.object(
    'The document, and how long its synopsis now is.',
    { doc: ref('node'), characters: param.integer('Characters in the new synopsis.') },
    ['doc', 'characters'],
  ),
  'vocabulary.upsert': param.object(
    'The term that was added or changed.',
    {
      kind: param.choice('Whether the term is a status or a label.', ['status', 'label']),
      id: param.nullable(param.string('The term\'s id.')),
      name: param.string('Its name.'),
      color: param.string('Its colour.'),
      added: param.boolean('True when the term is new.'),
    },
    ['kind', 'id', 'name', 'added'],
  ),
  'filter.save': param.object(
    'The filter that was saved.',
    { id: param.nullable(param.string('The filter\'s id.')), name: param.string('Its name.') },
    ['id', 'name'],
  ),
  'goal.save': param.object(
    'The goal that was saved.',
    { id: param.nullable(param.string('The goal\'s id.')), node: param.string('The node it targets.'), target: param.number('Its target.') },
    ['id', 'node', 'target'],
  ),
  'memory.write': param.object(
    'The note that was saved.',
    { slug: param.string('Its slug.'), created: param.boolean('True when the note is new.'), digest: param.string('The digest of its text.') },
    ['slug', 'created', 'digest'],
  ),
  'instructions.propose': param.object(
    'CAOTANG.md as it now stands.',
    { file: param.choice('Always CAOTANG.md.', ['CAOTANG.md']), characters: param.integer('Its length.'), digest: param.string('The digest of its text.') },
    ['file', 'characters', 'digest'],
  ),
  // The timeline, picture and comic rows: open with no keys yet, and listing their keys is the open checklist item for them.
  'timeline.read': openResult('The timeline: scenes in story order per part, the part zones and the unscheduled shelf.'),
  'timeline.edit': openResult('What the timeline batch changed, with the read-back of the changed scenes.'),
  'pictures.list': openResult('The pictures, with their records, placements and uses.'),
  'pictures.view': openResult('The pictures sent as image blocks, and their captions, alt text and transcriptions.'),
  'pictures.annotate': openResult('The pictures and placements whose metadata changed.'),
  'pictures.attach': openResult('The placements made and removed.'),
  'pictures.import': openResult('The picture saved, and where it was placed.'),
  'pictures.place': openResult('The placement made in the document.'),
  'pictures.transcribe': openResult('The reviewed transcription, and where it went.'),
  'comic.derive': openResult('The comic pages made from the script.'),
  'comic.letter': openResult('The lettering placed on the page.'),
  'comic.scriptFromPages': openResult('The script written from the pages.'),
} satisfies Record<CoreCallableToolName, ObjectSpec>;

/** The rows whose result spec is complete, so a key it does not list is refused. The checklist of open rows is every name not here. */
export const RESULT_CLOSED: ReadonlySet<CallableToolName> = new Set<CallableToolName>([
  'session.history',
  'text.search',
  'source.list',
  'source.read',
  'source.search',
  'source.cite',
  'research.read',
  'research.save',
  'research.gap',
  'project.overview',
  'binder.read_tree',
  'doc.read',
  'notes.read',
  'meta.set',
  'notes.append',
  'synopsis.fill',
  'synopsis.apply',
  'scene.draft',
  'binder.restructure',
  'continuity.scan',
  'export.compile',
  'codex.read',
  'codex.write',
  'tool.search',
]);

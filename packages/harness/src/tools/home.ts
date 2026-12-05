/**
 * The home (no-project) session's host-only tool rows (agent-harness.md, "Home session").
 *
 * They are not in the first-load registry: a project harness never has them, and the home harness has only them plus `agent.plan`.
 * Their behaviour is the app's, injected as async ports; the row exists here so the schema, risk and result contract are declared in
 * the same shape as every other tool. Setup rows change the app, not a project, so they need the writer's confirmation and have no undo.
 */

import { toResultSchema } from '@caotang/bus';

import type { ToolMetadata, ToolName } from '../metadata.js';
import { param, toJsonSchema, type ObjectSpec } from '../schema.js';
import type { PortEntry, ToolEntry } from '../types.js';

export const HOME_TOOL_NAMES = ['help.search', 'setup.openProviderSettings', 'setup.testProvider', 'setup.createProject', 'setup.openImport'] as const;
export type HomeToolName = (typeof HOME_TOOL_NAMES)[number];

const asToolName = (name: HomeToolName): ToolName => name as unknown as ToolName;

const helpSearchParams = param.object(
  'Search the user guide bundled with the app.',
  {
    query: param.string('What to look for, in plain words.', { nonBlank: true, maxLength: 300 }),
    limit: param.integer('The most sections to return.', { minimum: 1, maximum: 5, default: 3 }),
  },
  ['query'],
);

const helpSearchResult = param.object(
  'The guide sections that answer the search.',
  {
    query: param.string('The search as it was run.'),
    answers: param.list(
      'The best sections, best first.',
      param.object(
        'One answer.',
        {
          heading: param.string('The guide section’s heading.'),
          text: param.string('The relevant guide text.'),
          score: param.number('How strongly the section matched, higher is better.'),
        },
        ['heading', 'text', 'score'],
      ),
    ),
  },
  ['query', 'answers'],
);

const noParams = (what: string): ObjectSpec => param.object(what, {}, []);

const openedResult = param.object(
  'Whether the app opened what was asked for.',
  { opened: param.boolean('True when the app opened it.') },
  ['opened'],
);

const testProviderResult = param.object(
  'The provider check.',
  {
    profile: param.string('The profile that was checked.'),
    ok: param.boolean('True when the provider answered.'),
    message: param.string('What the writer needs to know, without any key or secret.'),
  },
  ['profile', 'ok', 'message'],
);

const createProjectParams = param.object(
  'Create a project through the app.',
  {
    title: param.string('The project title.', { nonBlank: true, maxLength: 200 }),
    template: param.string('The hall or template id to start from. Leave it out for a blank project.', { nonBlank: true, maxLength: 100 }),
    location: param.choice('Where the project is kept.', ['browser', 'folder'], { default: 'browser' }),
  },
  ['title'],
);

const createProjectResult = param.object(
  'The project creation.',
  {
    title: param.string('The project title.'),
    location: param.choice('Where the project was created.', ['browser', 'folder']),
    opened: param.boolean('True when the new project opened.'),
  },
  ['title', 'location', 'opened'],
);

const openImportParams = param.object(
  'Open or import writing through the app’s existing preview.',
  { kind: param.choice('What the writer wants to open.', ['bundle', 'folder']) },
  [],
);

const openImportResult = param.object(
  'The open or import flow.',
  {
    kind: param.choice('What was opened.', ['bundle', 'folder']),
    opened: param.boolean('True when the existing flow opened.'),
  },
  ['kind', 'opened'],
);

interface HomeRow {
  readonly name: HomeToolName;
  readonly risk: ToolMetadata['risk'];
  readonly cap: number;
  readonly description: string;
  readonly params: ObjectSpec;
  readonly result: ObjectSpec;
  readonly keywords: readonly string[];
}

const ROWS: readonly HomeRow[] = [
  {
    name: 'help.search',
    risk: 'read',
    cap: 6000,
    description:
      'Search the user guide bundled with this app and return the most relevant sections. Use it before answering questions about how Caotang works. Read-only. It reads only the bundled guide; it never reads a project, a file or a key.',
    params: helpSearchParams,
    result: helpSearchResult,
    keywords: ['help', 'guide', 'manual', 'how', 'question', 'setup'],
  },
  {
    name: 'setup.openProviderSettings',
    risk: 'write-confirm',
    cap: 500,
    description:
      'Open Settings at Providers so the writer can add or change a model provider. This changes no project and writes no text, but it changes what the app shows, so the writer confirms it first. It cannot undo opening Settings.',
    params: noParams('Open Settings at Providers.'),
    result: openedResult,
    keywords: ['provider', 'settings', 'model', 'key', 'setup'],
  },
  {
    name: 'setup.testProvider',
    risk: 'write-confirm',
    cap: 1000,
    description:
      'Test the active provider connection, or the named provider profile, by asking it for its model list. The writer confirms before the app contacts the provider. Never use this to expose a key: the result says only whether the provider answered and why not.',
    params: param.object('Test a provider connection.', { profile: param.string('The profile id or exact name. Leave it out for the active provider.', { nonBlank: true, maxLength: 200 }) }, []),
    result: testProviderResult,
    keywords: ['provider', 'test', 'connection', 'model', 'setup'],
  },
  {
    name: 'setup.createProject',
    risk: 'write-confirm',
    cap: 1000,
    description:
      'Create a project through the same app path as the Projects window, then open it. The writer confirms the title, template and location first. A folder location opens the folder picker; cancelling it means no project is created. This is not undoable by the agent.',
    params: createProjectParams,
    result: createProjectResult,
    keywords: ['project', 'create', 'new', 'template', 'hall', 'setup'],
  },
  {
    name: 'setup.openImport',
    risk: 'write-confirm',
    cap: 800,
    description:
      'Open the app’s existing bundle import or folder open flow, so the writer picks the file or folder and reviews the import before anything is written. The agent never picks or reads the file itself. The writer confirms before the chooser opens.',
    params: openImportParams,
    result: openImportResult,
    keywords: ['import', 'open', 'bundle', 'folder', 'file', 'setup'],
  },
];

/** The home rows as registry entries. Keys are cast because host-only rows are deliberately outside the first-load `ToolName` union. */
export function homeToolEntries(): ReadonlyMap<ToolName, ToolEntry> {
  const entries = new Map<ToolName, ToolEntry>();
  for (const row of ROWS) {
    const meta: ToolMetadata = {
      name: asToolName(row.name),
      risk: row.risk,
      undoable: false,
      response_token_cap: row.cap,
      descriptionVersion: 1,
      description: row.description,
      surface: 'extension',
      load: 'core',
      targets: 'project',
      keywords: row.keywords,
    };
    const entry: PortEntry = {
      kind: 'port',
      port: row.name,
      meta,
      params: row.params,
      schema: toJsonSchema(row.params),
      result: row.result,
      resultSchema: toResultSchema(row.result, true),
      resultClosed: true,
    };
    entries.set(asToolName(row.name), entry);
  }
  return entries;
}

/** The names a restricted home harness keeps: every home row, plus the plan protocol the loop writes its cards through. */
export const HOME_SURFACE: readonly ToolName[] = ['agent.plan', ...HOME_TOOL_NAMES.map(asToolName)];

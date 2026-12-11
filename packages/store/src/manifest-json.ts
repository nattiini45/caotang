/**
 * Manifest serializer — [project-format.md §2](docs/architecture/project-format.md).
 *
 * §2 fixes the layout, not just the content: 2-space indent, a fixed key order and one `tree[]` element per line, so a rename or
 * an agent edit is a one-line git diff. `JSON.stringify` cannot express that, so this is a hand-written emitter.
 *
 * Only the schema is emitted: unknown fields found on load are dropped here (§6). The writer does not migrate; it raises the
 * version only as far as the codex data it writes needs (`requiredManifestVersion`).
 */

import type { HookCheck, ProjectHook, ProjectMacro } from '@caotang/bus';
import { isRecord } from '@caotang/ids';
import type { PermissionRule } from './agent-rules.js';
import { jsonValueProblem } from './json-value.js';
import { requiredManifestVersion } from './manifest.js';
import { RECIPE_OPTION_CHECKS } from './validate-project.js';
import type {
  CodexEntry,
  Derived,
  ExportRecipe,
  Manifest,
  ProjectIdentity,
  SavedFilter,
  ProjectGoal,
  TreeNode,
  VocabularyTerm,
} from './manifest.js';
import {
  PRODUCTION_FORMAT,
  MigrationError,
  migrationTarget,
  readFormatVersion,
  type FormatContext,
} from './migrations.js';

const INDENT = '  ';

/** How a value that cannot be written is named in the refusal, so a wrong type can be told from a missing field. */
function describeValue(value: unknown): string {
  if (value === undefined) return 'nothing';
  if (value === null) return 'null';
  if (typeof value === 'string') return `the string ${JSON.stringify(value)}`;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return Array.isArray(value) ? 'a list' : 'an object';
}

/**
 * A JSON string for a field the writer must have. A value that cannot be encoded is a refusal naming the field, before anything
 * reaches the disk: written, it would be the bare word `undefined`, which the next open cannot parse.
 */
function str(value: string, field: string): string {
  if (typeof value !== 'string') {
    throw new Error(`cannot write "${field}": expected a string, got ${describeValue(value)}`);
  }
  return JSON.stringify(value);
}

function strOrNull(value: string | null, field: string): string {
  return value === null ? 'null' : str(value, field);
}

function scalar(value: string | number | boolean | null, field: string): string {
  if (value === null) return 'null';
  if (typeof value === 'number') {
    // `String()` writes a non-finite number bare (`from: NaN`), which fails the next load; the load drops these first.
    if (!Number.isFinite(value)) {
      throw new Error(`cannot write "${field}": ${String(value)} is not a JSON number`);
    }
    return String(value);
  }
  if (typeof value === 'boolean') return String(value);
  if (typeof value === 'string') return str(value, field);
  throw new Error(
    `cannot write "${field}": expected a string, a number, a boolean or null, got ${describeValue(value)}`,
  );
}

/**
 * A value written as the JSON it is: a saved-filter criterion, a node's media metadata, a codex detail. The whole value is checked
 * (json-value.ts), because `JSON.stringify` silently writes NaN as `null` and throws an unnamed `TypeError` for a BigInt; either
 * is a refusal here that names the field.
 */
function criterion(value: unknown, field: string): string {
  const problem = jsonValueProblem(value);
  if (problem !== undefined) {
    throw new Error(`cannot write "${field}${problem.path}": ${problem.reason}`);
  }
  const text = JSON.stringify(value);
  if (text === undefined) {
    throw new Error(`cannot write "${field}": the value cannot be written as JSON`);
  }
  return text;
}

/** A JSON object key. A key is always a string, so this cannot fail. */
function key(name: string): string {
  return JSON.stringify(name);
}

/** Scalar arrays stay inline (`"keywords": []`) — they are short by contract. */
function inlineArray(values: readonly unknown[], field: string): string {
  if (values.length === 0) return '[]';
  return `[${values.map((v) => scalar(v as string, field)).join(', ')}]`;
}

/** One object element per line. `depth` is the indent level of the key itself. */
function objectArray(items: readonly string[], depth: number): string {
  if (items.length === 0) return '[]';
  const inner = INDENT.repeat(depth + 1);
  return `[\n${items.map((i) => `${inner}${i}`).join(',\n')}\n${INDENT.repeat(depth)}]`;
}

/** An object written one `"key": value` member per line. `depth` is the indent level of the key itself. */
function objectBlock(members: readonly string[], depth: number): string {
  if (members.length === 0) return '{}';
  const inner = INDENT.repeat(depth + 1);
  return `{\n${members.map((m) => `${inner}${m}`).join(',\n')}\n${INDENT.repeat(depth)}}`;
}

/** One `"key": value` member of an object block. */
function member(name: string, value: string): string {
  return `${key(name)}: ${value}`;
}

function oneLine(pairs: readonly [string, string][]): string {
  return `{ ${pairs.map(([k, v]) => `${key(k)}: ${v}`).join(', ')} }`;
}

/** {@link oneLine}, or `{}` when there is nothing to write. */
function inlineOrEmpty(pairs: readonly [string, string][]): string {
  return pairs.length === 0 ? '{}' : oneLine(pairs);
}

function term(t: VocabularyTerm): string {
  return oneLine([
    ['id', str(t.id, 'vocabulary.id')],
    ['name', str(t.name, 'vocabulary.name')],
    ['color', str(t.color, 'vocabulary.color')],
  ]);
}

/**
 * The node fields the serializer writes only when they are present, with the writer for each. The load's gate
 * (`test/read-refusal.test.ts`) builds its fixture from this table, so a field the writer gains is one the gate sees.
 */
export const OPTIONAL_NODE_FIELDS: readonly OptionalNodeField[] = (
  [
    ['kind', 'string'],
    ['shot', 'json'],
    ['dialogue', 'json'],
    ['comic', 'json'],
    ['comicPage', 'json'],
    ['showMeta', 'json'],
    ['episodeMeta', 'json'],
    ['publish', 'json'],
    ['style', 'string'],
    ['createdAt', 'string'],
    ['updatedAt', 'string'],
  ] as const
).map(([key, as]) => ({
  key,
  value: (node: TreeNode) => node[key],
  write: (value: unknown) => (as === 'string' ? str(value as string, `node.${key}`) : criterion(value, `node.${key}`)),
}));

/** One optional node field: where its value is, and how it is written. */
interface OptionalNodeField {
  /** The manifest key it is written under. */
  readonly key: 'kind' | 'shot' | 'dialogue' | 'comic' | 'comicPage' | 'showMeta' | 'episodeMeta' | 'publish' | 'style' | 'createdAt' | 'updatedAt';
  /** The node's value for it, or `undefined` when the node does not carry it. */
  readonly value: (node: TreeNode) => unknown;
  /** The text the serializer writes for it. */
  readonly write: (value: unknown) => string;
}

function node(n: TreeNode): string {
  const pairs: [string, string][] = [
    ['id', str(n.id, 'node.id')],
    ['parentId', strOrNull(n.parentId, 'node.parentId')],
    ['type', str(n.type, 'node.type')],
    ['title', str(n.title, 'node.title')],
    ['order', scalar(n.order, 'node.order')],
    ['status', strOrNull(n.status, 'node.status')],
    ['label', strOrNull(n.label, 'node.label')],
    ['keywords', inlineArray(n.keywords, 'node.keywords')],
    ['synopsis', str(n.synopsis, 'node.synopsis')],
    ['notes', str(n.notes, 'node.notes')],
  ];
  // Written only when present (project-format.md §2's media note), so a project without them round-trips with no new key. Media
  // metadata is one line of JSON in the key order the engine gave it: one node, one line.
  for (const field of OPTIONAL_NODE_FIELDS) {
    const value = field.value(n);
    if (value === undefined) continue;
    pairs.push([field.key, field.write(value)]);
  }
  return oneLine(pairs);
}

function source(source: CodexEntry['sources'][number]): string {
  // codex.md §2's EntrySource, in its own key order; the optional fields only when present.
  const fields: [string, string][] = [
    ['docId', str(source.docId, 'source.docId')],
    ['quote', str(source.quote, 'source.quote')],
  ];
  // `scalar` refuses a non-finite offset; the loader drops such a citation first.
  if (source.from !== undefined) fields.push(['from', scalar(source.from, 'source.from')]);
  if (source.to !== undefined) fields.push(['to', scalar(source.to, 'source.to')]);
  if (source.extractedAt !== undefined) fields.push(['extractedAt', str(source.extractedAt, 'source.extractedAt')]);
  return oneLine(fields);
}

function codexEntry(c: CodexEntry): string {
  const pairs: [string, string][] = [
    ['id', str(c.id, 'codex.id')],
    ['name', str(c.name, 'codex.name')],
    ['aliases', inlineArray(c.aliases, 'codex.aliases')],
    ['type', str(c.type, 'codex.type')],
    ['description', str(c.description, 'codex.description')],
    ['includePolicy', str(c.includePolicy, 'codex.includePolicy')],
    ['caseSensitive', scalar(c.caseSensitive, 'codex.caseSensitive')],
    ['exclude', inlineArray(c.exclude, 'codex.exclude')],
    ['attachments', inlineArray(c.attachments, 'codex.attachments')],
    ['keywords', inlineArray(c.keywords, 'codex.keywords')],
    // video-prompt-pack.md §3: written only when there are some, so an entry without them is byte-identical to before.
    ...(c.visualRefs === undefined || c.visualRefs.length === 0
      ? []
      : [['visualRefs', inlineArray(c.visualRefs, 'codex.visualRefs')] as [string, string]]),
    ...(c.citation === undefined || Object.keys(c.citation).length === 0 ? [] : [['citation', criterion(c.citation, 'codex.citation')] as [string, string]]),
    ['origin', str(c.origin, 'codex.origin')],
    ['sources', objectArray(c.sources.map(source), 2)],
  ];
  // A §5.4-rebuilt entry has no timestamps (the redundancy file carries none): omitted, not invented.
  if (c.createdAt !== undefined) pairs.push(['createdAt', str(c.createdAt, 'codex.createdAt')]);
  if (c.updatedAt !== undefined) pairs.push(['updatedAt', str(c.updatedAt, 'codex.updatedAt')]);
  if (c.details !== undefined) pairs.push(['details', criterion(c.details, 'codex.details')]);
  if (c.references !== undefined && c.references.length > 0) pairs.push(['references', criterion(c.references, 'codex.references')]);
  if (c.relations !== undefined && c.relations.length > 0) pairs.push(['relations', criterion(c.relations, 'codex.relations')]);
  return oneLine(pairs);
}

/** binder-filters §2. `root` is written only when the filter is scoped, so an unscoped filter round-trips with no new key. */
function savedFilter(f: SavedFilter): string {
  const pairs: [string, string][] = [
    ['id', str(f.id, 'filter.id')],
    ['name', str(f.name, 'filter.name')],
  ];
  if (f.root !== undefined) pairs.push(['root', str(f.root, 'filter.root')]);
  pairs.push(
    ['criteria', inlineObject(f.criteria)],
    ['createdAt', str(f.createdAt, 'filter.createdAt')],
    ['updatedAt', str(f.updatedAt, 'filter.updatedAt')],
  );
  return oneLine(pairs);
}

/** goals-progress §2.2. `deadline` and `archived` are written only when present, so an open-ended goal carries no empty key. */
function projectGoal(g: ProjectGoal): string {
  const pairs: [string, string][] = [
    ['id', str(g.id, 'goal.id')],
    ['nodeId', str(g.nodeId, 'goal.nodeId')],
    ['metric', str(g.metric, 'goal.metric')],
  ];
  // goals-progress §9.3: a session kind is written only when there is one, so a project goal round-trips with no new key.
  if (g.kind !== undefined && g.kind !== 'project') pairs.push(['kind', str(g.kind, 'goal.kind')]);
  // goals-progress §9.3: a reset day is written only when the writer chose one, so a goal with the default window keeps its bytes.
  if (g.resetDay !== undefined) {
    pairs.push([
      'resetDay',
      g.resetDay === 'last' ? str('last', 'goal.resetDay') : scalar(g.resetDay, 'goal.resetDay'),
    ]);
  }
  pairs.push(['comparator', str(g.comparator, 'goal.comparator')], ['target', scalar(g.target, 'goal.target')]);
  if (g.deadline !== undefined) pairs.push(['deadline', str(g.deadline, 'goal.deadline')]);
  if (g.archived !== undefined) pairs.push(['archived', scalar(g.archived, 'goal.archived')]);
  pairs.push(['createdAt', str(g.createdAt, 'goal.createdAt')], ['updatedAt', str(g.updatedAt, 'goal.updatedAt')]);
  return oneLine(pairs);
}

const ASSET_RECORD_KEYS = [
  'id',
  'file',
  'mime',
  'sha256',
  'bytes',
  'width',
  'height',
  'orientation',
  'caption',
  'alt',
  'decorative',
  'tags',
  'source',
  'transcription',
  'workingCopy',
  'createdAt',
  'updatedAt',
] as const;

const ASSET_LINK_KEYS = ['id', 'assetId', 'target', 'role', 'order', 'note', 'when'] as const;

/**
 * One `assets[]` or `assetLinks[]` entry: the keys this build knows, in the spec's order, then any key a newer build added, in the
 * order it was read, so a record that passes through this build comes out with every field it came in with (pictures.md §2.1).
 */
function pictureEntry(entry: object, known: readonly string[], field: string): string {
  const record = entry as Record<string, unknown>;
  const pairs: [string, string][] = [];
  for (const name of known) {
    if (record[name] !== undefined) pairs.push([name, criterion(record[name], `${field}.${name}`)]);
  }
  for (const name of Object.keys(record)) {
    if (!known.includes(name) && record[name] !== undefined) pairs.push([name, criterion(record[name], `${field}.${name}`)]);
  }
  return oneLine(pairs);
}

/** Readable entries first, then the ones this build could not read, untouched. */
function pictureArray(entries: readonly object[], unreadable: readonly unknown[] | undefined, known: readonly string[], field: string): string {
  const lines = entries.map((entry) => pictureEntry(entry, known, field));
  for (const raw of unreadable ?? []) lines.push(criterion(raw, field));
  return objectArray(lines, 1);
}

/**
 * extensibility.md §10. A macro is a block, not a line: its fields one to a line and its steps one to a line, so a changed step is a one-line
 * diff. A step's params and the macro's param spec are written as the JSON they are, in the key order they hold.
 */
function macroBlock(m: ProjectMacro): string {
  const steps = m.steps.map((step) =>
    oneLine([
      ['tool', str(step.tool, 'macro.step.tool')],
      ['params', criterion(step.params, 'macro.step.params')],
      ['expect', str(step.expect, 'macro.step.expect')],
    ]),
  );
  return objectBlock(
    [
      member('id', str(m.id, 'macro.id')),
      member('slug', str(m.slug, 'macro.slug')),
      member('name', str(m.name, 'macro.name')),
      member('description', str(m.description, 'macro.description')),
      member('params', criterion(m.params, 'macro.params')),
      member('steps', objectArray(steps, 3)),
    ],
    2,
  );
}

/**
 * agent-harness §4, Rules. One rule per line under `agent.rules`, keys in a fixed order; `scope`, `access` and `note` are written only
 * when present, so a rule round-trips with no new key. A project with no rules, no hooks and no other `agent` key writes no `agent` key at all.
 */
function agentRule(r: PermissionRule): string {
  const pairs: [string, string][] = [['effect', str(r.effect, 'rule.effect')], ['tool', str(r.tool, 'rule.tool')]];
  if (r.scope !== undefined) {
    pairs.push(['scope', 'subtree' in r.scope ? oneLine([['subtree', str(r.scope.subtree, 'rule.scope')]]) : oneLine([['path', str(r.scope.path, 'rule.scope')]])]);
  }
  if (r.access !== undefined) pairs.push(['access', str(r.access, 'rule.access')]);
  if (r.note !== undefined) pairs.push(['note', str(r.note, 'rule.note')]);
  return oneLine(pairs);
}

/** A hook's check, with a pattern list one pattern to a line so a changed pattern is a one-line diff. */
function hookCheck(check: HookCheck, depth: number): string {
  if (check.kind !== 'pattern') return criterion(check, 'hook.handler.check');
  const patterns = check.patterns.map((p) => oneLine([['match', str(p.match, 'hook.pattern.match')], ['message', str(p.message, 'hook.pattern.message')]]));
  return `{ "kind": "pattern", "patterns": ${objectArray(patterns, depth)} }`;
}

/**
 * hooks.md. A hook is a block, not a line: its fields one to a line, in a fixed order, and the optional ones only when present, so a
 * hook round-trips with no new key.
 */
function hookBlock(h: ProjectHook): string {
  const members = [member('id', str(h.id, 'hook.id')), member('name', str(h.name, 'hook.name')), member('event', str(h.event, 'hook.event'))];
  if (h.matcher !== undefined) members.push(member('matcher', criterion(h.matcher, 'hook.matcher')));
  members.push(member('handler', `{ "kind": "check", "check": ${hookCheck(h.handler.check, 4)} }`));
  if (h.onBlock !== undefined) members.push(member('onBlock', str(h.onBlock, 'hook.onBlock')));
  if (h.failClosed !== undefined) members.push(member('failClosed', scalar(h.failClosed, 'hook.failClosed')));
  members.push(member('enabled', scalar(h.enabled, 'hook.enabled')));
  return objectBlock(members, 3);
}

const AGENT_KNOWN = new Set(['rules', 'hooks']);

/**
 * Keys a project never carries because the app's settings own them (agent-harness §4: a project carries no permission mode or budget). A
 * file that names one is read and ignored, and a save leaves it out.
 */
const AGENT_SETTINGS_KEYS = new Set(['mode', 'defaultMode', 'lockAuto', 'budget', 'loadEveryTool', 'keepTraces']);

/** The keys under `agent` this build does not know, in the order they were read: written back as they were, except the app's settings. */
function agentExtras(agent: NonNullable<Manifest['agent']>): [string, unknown][] {
  return Object.entries(agent).filter(([name, value]) => !AGENT_KNOWN.has(name) && !AGENT_SETTINGS_KEYS.has(name) && value !== undefined);
}

function hasAgentBlock(agent: Manifest['agent']): agent is NonNullable<Manifest['agent']> {
  if (agent === undefined) return false;
  return (agent.rules?.length ?? 0) > 0 || (agent.hooks?.length ?? 0) > 0 || agentExtras(agent).length > 0;
}

function agentBlock(agent: NonNullable<Manifest['agent']>): string {
  const members: string[] = [];
  if (agent.rules !== undefined && agent.rules.length > 0) members.push(member('rules', objectArray(agent.rules.map(agentRule), 2)));
  if (agent.hooks !== undefined && agent.hooks.length > 0) members.push(member('hooks', objectArray(agent.hooks.map(hookBlock), 2)));
  for (const [name, value] of agentExtras(agent)) members.push(member(name, criterion(value, `agent.${name}`)));
  return objectBlock(members, 1);
}

/** A free-form map (saved-filter criteria) on one line. */
function inlineObject(value: Record<string, unknown>): string {
  return inlineOrEmpty(Object.entries(value).map(([k, v]): [string, string] => [k, criterion(v, `filter.criteria.${k}`)]));
}

function projectIdentity(p: ProjectIdentity): string {
  // The EPUB floor (epub-metadata.md) only when present, in its specified order.
  const members = [
    member('id', str(p.id, 'project.id')),
    member('name', str(p.name, 'project.name')),
    member('createdAt', str(p.createdAt, 'project.createdAt')),
    member('modifiedAt', str(p.modifiedAt, 'project.modifiedAt')),
  ];
  if (p.language !== undefined) members.push(member('language', str(p.language, 'project.language')));
  if (p.identifier !== undefined) members.push(member('identifier', projectIdentifier(p.identifier)));
  if (p.coverAssetId !== undefined) members.push(member('coverAssetId', strOrNull(p.coverAssetId, 'project.coverAssetId')));
  if (p.author !== undefined) members.push(member('author', str(p.author, 'project.author')));
  return objectBlock(members, 1);
}

/** `{ "uuid": …, "isbn": … }` on one line, the isbn only when set (epub-metadata.md). */
function projectIdentifier(id: NonNullable<ProjectIdentity['identifier']>): string {
  // `isbn: null` is the writer's "no ISBN yet", so it is written, not omitted.
  const fields: [string, string][] = [['uuid', str(id.uuid, 'project.identifier.uuid')]];
  if (id.isbn !== undefined) fields.push(['isbn', strOrNull(id.isbn, 'project.identifier.isbn')]);
  return oneLine(fields);
}

/** exporter.md §2's recipe, in the key order it is specified in. */
function exportRecipe(r: ExportRecipe): string {
  const fields: [string, string][] = [
    ['name', str(r.name, 'recipe.name')],
    ['includeRootIds', `[${r.includeRootIds.map((id) => str(id, 'recipe.includeRootIds')).join(', ')}]`],
    ['format', str(r.format, 'recipe.format')],
  ];
  if (r.templateId !== undefined) fields.push(['templateId', str(r.templateId, 'recipe.templateId')]);
  // Only when the recipe has options, and only the keys it sets.
  if (r.options !== undefined) fields.push(['options', recipeOptions(r.options)]);
  return oneLine(fields);
}

/**
 * exporter.md §2's options, in the table's order, and only the keys that are set. Each value is written only when it passes the check
 * the load keeps it by (`RECIPE_OPTION_CHECKS`), so a value of another type can never reach the file unquoted.
 */
function recipeOptions(o: NonNullable<ExportRecipe['options']>): string {
  const pairs: [string, string][] = [];
  for (const [name, ok] of RECIPE_OPTION_CHECKS) {
    const value: unknown = o[name];
    if (value === undefined || !ok(value)) continue;
    pairs.push([name, typeof value === 'string' ? str(value, `recipe.options.${name}`) : String(value)]);
  }
  return inlineOrEmpty(pairs);
}

/**
 * The timeline's lens setting: the lens choice, then the calendar with one member per line and one month, intercalary entry, leap
 * rule or era per line, so a rename or a new month is a one-line diff. Members keep the order the editor saved them in.
 */
function timelineSettings(timeline: NonNullable<Manifest['timeline']>): string {
  const members: string[] = [];
  if (timeline.lens !== undefined) members.push(member('lens', str(timeline.lens, 'timeline.lens')));
  if (timeline.calendar !== undefined) {
    const lines = Object.entries(timeline.calendar).map(([name, value]) => {
      const field = `timeline.calendar.${name}`;
      const items = Array.isArray(value) && value.length > 0 && value.every(isRecord)
        ? objectArray(value.map((item) => criterion(item, field)), 3)
        : criterion(value, field);
      return member(name, items);
    });
    members.push(member('calendar', objectBlock(lines, 2)));
  }
  return objectBlock(members, 1);
}

function derived(d: Derived): string {
  // A count goes through `scalar`, which refuses a non-finite value rather than writing it bare; the loader drops one first.
  const counts = Object.keys(d.wordCounts)
    .sort()
    .map((k) => member(k, scalar(d.wordCounts[k] ?? 0, `derived.wordCounts.${k}`)));
  const members = [member('wordCounts', objectBlock(counts, 2)), member('computedAt', str(d.computedAt, 'derived.computedAt'))];
  // Only a version above 1 is written, so a project that was never rebuilt keeps its bytes.
  if (d.ruleVersion !== undefined && d.ruleVersion > 1) members.push(member('ruleVersion', scalar(d.ruleVersion, 'derived.ruleVersion')));
  return objectBlock(members, 1);
}

/**
 * Serialize a manifest to its canonical `caotang.json` text. `wordCounts` keys are sorted, so a reorg writes a byte-identical
 * manifest (§8). Throws `MigrationError` if the manifest is too new or still needs a migration.
 */
export function serializeManifest(
  manifest: Manifest,
  format: FormatContext = PRODUCTION_FORMAT,
): string {
  const from = readFormatVersion(manifest);
  const target = migrationTarget(format);
  if (from < target || from > format.current) {
    throw new MigrationError(
      from < target
        ? `Cannot write the v${from} manifest: it has not been migrated to v${target}. Load it first.`
        : `Cannot write the v${from} manifest: it is newer than this build (v${format.current}). Use a newer Caotang.`,
      from,
      format.current,
    );
  }

  const version = format === PRODUCTION_FORMAT ? requiredManifestVersion(manifest) : from;
  const vocabulary = objectBlock(
    [
      member('statuses', objectArray(manifest.vocabulary.statuses.map(term), 2)),
      member('labels', objectArray(manifest.vocabulary.labels.map(term), 2)),
    ],
    1,
  );
  const members = [
    member('app', str(manifest.app, 'manifest.app')),
    member('formatVersion', String(version)),
    member('project', projectIdentity(manifest.project)),
    member('vocabulary', vocabulary),
    member('tree', objectArray(manifest.tree.map(node), 1)),
    member('derived', derived(manifest.derived)),
  ];

  // Additive arrays only when present (the picture registry's only when it holds an entry, pictures.md §2.1): a load→write cycle
  // must not invent entries the author never made.
  if (manifest.codex !== undefined) members.push(member('codex', objectArray(manifest.codex.map(codexEntry), 1)));
  if (manifest.codexDetailFields !== undefined && manifest.codexDetailFields.length > 0) {
    const fields = manifest.codexDetailFields.map(({ type, key: fieldKey, label, kind }) => oneLine([
      ['type', str(type, 'codexDetailFields.type')],
      ['key', str(fieldKey, 'codexDetailFields.key')],
      ['label', str(label, 'codexDetailFields.label')],
      ['kind', str(kind, 'codexDetailFields.kind')],
    ]));
    members.push(member('codexDetailFields', objectArray(fields, 1)));
  }
  if (manifest.filters !== undefined) members.push(member('filters', objectArray(manifest.filters.map(savedFilter), 1)));
  if (manifest.goals !== undefined) members.push(member('goals', objectArray(manifest.goals.map(projectGoal), 1)));
  if ((manifest.assets?.length ?? 0) > 0 || (manifest.unreadableAssets?.length ?? 0) > 0) {
    members.push(member('assets', pictureArray(manifest.assets ?? [], manifest.unreadableAssets, ASSET_RECORD_KEYS, 'assets')));
  }
  if ((manifest.assetLinks?.length ?? 0) > 0 || (manifest.unreadableAssetLinks?.length ?? 0) > 0) {
    members.push(member('assetLinks', pictureArray(manifest.assetLinks ?? [], manifest.unreadableAssetLinks, ASSET_LINK_KEYS, 'assetLinks')));
  }
  if (manifest.recipes !== undefined) members.push(member('recipes', objectArray(manifest.recipes.map(exportRecipe), 1)));
  if (manifest.disabledSkills !== undefined) members.push(member('disabledSkills', inlineArray(manifest.disabledSkills, 'disabledSkills')));
  if (manifest.macros !== undefined && manifest.macros.length > 0) members.push(member('macros', objectArray(manifest.macros.map(macroBlock), 1)));
  if (hasAgentBlock(manifest.agent)) members.push(member('agent', agentBlock(manifest.agent)));
  if (manifest.hall !== undefined) {
    const pairs: [string, string][] = [
      ['id', str(manifest.hall.id, 'hall.id')],
      ['version', scalar(manifest.hall.version, 'hall.version')],
    ];
    if (manifest.hall.starter !== undefined) pairs.push(['starter', str(manifest.hall.starter, 'hall.starter')]);
    members.push(member('hall', oneLine(pairs)));
  }
  if (manifest.codexTypeLabels !== undefined && Object.keys(manifest.codexTypeLabels).length > 0) {
    const pairs = Object.entries(manifest.codexTypeLabels).map(([type, label]): [string, string] => [type, str(label, `codexTypeLabels.${type}`)]);
    members.push(member('codexTypeLabels', oneLine(pairs)));
  }
  if (manifest.timeline !== undefined && (manifest.timeline.lens !== undefined || manifest.timeline.calendar !== undefined)) {
    members.push(member('timeline', timelineSettings(manifest.timeline)));
  }
  return `${objectBlock(members, 0)}\n`;
}

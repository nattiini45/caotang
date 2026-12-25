/**
 * `hall.apply` ([halls.md §5.1](docs/architecture/halls.md)): a hall's starter written into the project as one command and so one undo group. The
 * params are a resolved plan: every string is already in the project's language, and `packages/halls` builds them from a definition and the
 * project. The apply is the store's (`packages/store/src/commands-halls.ts`).
 *
 * **Additive only.** The apply never deletes, renames or moves. It skips a node whose parent already holds a sibling with that title, a term
 * whose id the vocabulary holds, a recipe whose name is taken and a codex label the project already sets, so applying twice changes nothing.
 *
 * **Each part is validated by the command it stands for**: a recipe by `recipe.save`, a filter by `binder.saveFilter`, a goal by
 * `project.saveGoal`, a hook by `hook.save`, a term by `vocabulary.upsert` and the instructions by `project.setInstructions`. So a hall can
 * never write what the one command would refuse.
 *
 * **`agentRisk: 'never'`.** A hall is a structure and a vocabulary decision; the agent cannot apply, change or remove one (halls.md §5.1).
 */

import { CODEX_TYPES } from './codex-enums.js';
import type { CommandDescriptor, ValidationSnapshot } from './command.js';
import { projectSetInstructions } from './descriptors-agent-files.js';
import { binderSaveFilter, projectSaveGoal, type ProjectGoalParams, type SavedFilterParams } from './descriptors-furniture.js';
import { hookSave } from './descriptors-hooks.js';
import { recipeSave, vocabularyUpsert } from './descriptors-project.js';
import type { HookDraft } from './hook-rules.js';
import { defineCommand, changesNothing, invalid, limitExceeded, showValue } from './params.js';
import { SKILL_LIMITS, isSkillName, skillFilesProblem } from '@caotang/skills';
import { ok, type CommandError, type Result } from './result.js';
import type { RecipeSaveParams, VocabularyUpsertParams } from './command.js';

/** A node of the skeleton. `parent` is the index of an earlier folder in the same list; a node without one goes to the manuscript, or to research when `place` says so. */
export interface HallApplyNode {
  readonly type: 'folder' | 'document';
  readonly title: string;
  readonly parent?: number;
  readonly place?: 'research';
  /** The document the writer lands on after the apply (halls.md §2): its body, written once. */
  readonly body?: string;
}

export interface HallApplyCodexEntry {
  readonly type: string;
  readonly name: string;
  readonly description?: string;
}

/** `hall.clear` carries nothing: the project's hall key and the codex labels are the whole of what it clears. */
export type HallClearParams = Record<string, never>;

/** One skill folder the apply writes: its name and its files as text, so a hall definition needs no bytes. */
export interface HallApplySkill {
  readonly name: string;
  readonly files: readonly { readonly path: string; readonly text: string }[];
}

export type HallApplyParams = {
  readonly hall: { readonly id: string; readonly version: number; readonly starter?: string };
  readonly codexTypeLabels?: Readonly<Record<string, string>>;
  readonly nodes?: readonly HallApplyNode[];
  readonly vocabulary?: readonly VocabularyUpsertParams[];
  readonly recipes?: readonly RecipeSaveParams[];
  readonly instructions?: string;
  readonly hooks?: readonly HookDraft[];
  readonly filters?: readonly SavedFilterParams[];
  readonly goal?: ProjectGoalParams;
  readonly codex?: readonly HallApplyCodexEntry[];
  readonly skills?: readonly HallApplySkill[];
};

export const HALL_NODE_TITLE_MAX = 200;
export const HALL_NODES_MAX = 200;
export const HALL_CODEX_NAME_MAX = 120;
export const HALL_CODEX_DESCRIPTION_MAX = 4_000;
export const HALL_LABEL_MAX = 40;
/** A hall's skill text is measured in the bytes the project will hold, the same way `skill.write` measures it. */
const skillBytes = new TextEncoder();
const HALL_ID = /^[a-z][a-z0-9-]{1,39}$/;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function list(raw: unknown, field: string): Result<readonly unknown[], CommandError> {
  if (raw === undefined) return ok([]);
  if (!Array.isArray(raw)) return invalid(`params.${field} must be a list, got ${showValue(raw)}`, undefined, field);
  return ok(raw);
}

/** Runs a part through the descriptor of the command it stands for, naming the part in a refusal. */
function through<P>(descriptor: CommandDescriptor<P>, params: unknown, snapshot: ValidationSnapshot, at: string): Result<P, CommandError> {
  const read = descriptor.validate(params, snapshot);
  if (read.ok) return read;
  return { ok: false, error: { ...read.error, message: `${at}: ${read.error.message}`, target: at } };
}

function readNodes(raw: unknown): Result<HallApplyNode[], CommandError> {
  const items = list(raw, 'nodes');
  if (!items.ok) return items;
  if (items.value.length > HALL_NODES_MAX) return limitExceeded(`params.nodes holds ${items.value.length} nodes, limit ${HALL_NODES_MAX}`, undefined, 'nodes');
  const nodes: HallApplyNode[] = [];
  for (const [index, item] of items.value.entries()) {
    const at = `nodes[${index}]`;
    if (!isRecord(item) || Object.keys(item).some((key) => !['type', 'title', 'parent', 'place', 'body'].includes(key))) {
      return invalid(`${at} must be { type, title, parent?, place?, body? }`, undefined, at);
    }
    const type = item['type'];
    if (type !== 'folder' && type !== 'document') return invalid(`${at}.type must be "folder" or "document"`, undefined, `${at}.type`);
    const title = item['title'];
    if (typeof title !== 'string' || title.trim() === '' || [...title].length > HALL_NODE_TITLE_MAX) {
      return invalid(`${at}.title must be 1 to ${HALL_NODE_TITLE_MAX} characters`, undefined, `${at}.title`);
    }
    const parent = item['parent'];
    if (parent !== undefined && (typeof parent !== 'number' || !Number.isInteger(parent) || parent < 0 || parent >= index || nodes[parent]?.type !== 'folder')) {
      return invalid(`${at}.parent must be the index of an earlier folder`, undefined, `${at}.parent`);
    }
    const place = item['place'];
    if (place !== undefined && (place !== 'research' || parent !== undefined)) return invalid(`${at}.place may only be "research", on a node with no parent`, undefined, `${at}.place`);
    if (type === 'document' && parent === undefined && place !== 'research') {
      return invalid(`${at} is a document directly under the manuscript`, 'put it in a folder, or place it in research', at);
    }
    const body = item['body'];
    if (body !== undefined && (type !== 'document' || typeof body !== 'string')) return invalid(`${at}.body must be text, on a document`, undefined, `${at}.body`);
    nodes.push({ type, title, ...(parent === undefined ? {} : { parent }), ...(place === undefined ? {} : { place }), ...(body === undefined ? {} : { body }) });
  }
  return ok(nodes);
}

const TERM_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** The id of a term the vocabulary does not hold yet, or undefined for one it holds (an update, which the apply skips) or one with no id. */
function newTermId(item: unknown, snapshot: ValidationSnapshot): Result<string, CommandError> | undefined {
  if (!isRecord(item) || item['id'] === undefined) return undefined;
  const id = item['id'];
  if (typeof id !== 'string' || !TERM_ID.test(id)) return invalid('a vocabulary id must be 1 to 40 lowercase letters, digits or hyphens', undefined, 'vocabulary');
  const terms = item['kind'] === 'label' ? snapshot.manifest.vocabulary.labels : snapshot.manifest.vocabulary.statuses;
  return terms.some((term) => term.id === id) ? undefined : ok(id);
}

/** The snapshot as the apply will see it after its own terms: a filter or hook of the hall may name a status the hall adds. */
function withAddedTerms(snapshot: ValidationSnapshot, terms: readonly VocabularyUpsertParams[]): ValidationSnapshot {
  const add = (kind: 'status' | 'label', held: readonly { readonly id: string; readonly name?: string }[]) => [
    ...held,
    ...terms.filter((term) => term.kind === kind && term.id !== undefined && !held.some((h) => h.id === term.id)).map((term) => ({ id: term.id as string, name: term.name })),
  ];
  const { vocabulary } = snapshot.manifest;
  return { ...snapshot, manifest: { ...snapshot.manifest, vocabulary: { statuses: add('status', vocabulary.statuses), labels: add('label', vocabulary.labels) } } };
}

export const hallApply = defineCommand<HallApplyParams>('hall.apply', {
  mutates: 'project',
  agentRisk: 'never',
  undo: 'compensable',
  params: ['hall', 'codexTypeLabels', 'nodes', 'vocabulary', 'recipes', 'instructions', 'hooks', 'filters', 'goal', 'codex', 'skills'],
  validate: (p, snapshot) => {
    const hall = p['hall'];
    if (!isRecord(hall) || Object.keys(hall).some((key) => !['id', 'version', 'starter'].includes(key))) return invalid('params.hall must be { id, version, starter? }', undefined, 'hall');
    if (typeof hall['id'] !== 'string' || !HALL_ID.test(hall['id'])) return invalid('params.hall.id must be 2 to 40 lowercase letters, digits or hyphens', undefined, 'hall.id');
    if (typeof hall['version'] !== 'number' || !Number.isInteger(hall['version']) || hall['version'] < 1) return invalid('params.hall.version must be a whole number of at least 1', undefined, 'hall.version');
    const starter = hall['starter'];
    if (starter !== undefined && (typeof starter !== 'string' || starter.length < 1 || starter.length > 40)) return invalid('params.hall.starter must be 1 to 40 characters', undefined, 'hall.starter');
    const out: { -readonly [K in keyof HallApplyParams]: HallApplyParams[K] } = {
      hall: { id: hall['id'], version: hall['version'], ...(starter === undefined ? {} : { starter }) },
    };

    const labels = p['codexTypeLabels'];
    if (labels !== undefined) {
      if (!isRecord(labels)) return invalid('params.codexTypeLabels must be an object of codex type to label', undefined, 'codexTypeLabels');
      for (const [type, label] of Object.entries(labels)) {
        if (!CODEX_TYPES.includes(type)) return invalid(`codexTypeLabels names "${type}", which is not a codex type`, undefined, `codexTypeLabels.${type}`);
        if (typeof label !== 'string' || label.trim() === '' || label.length > HALL_LABEL_MAX) return invalid(`codexTypeLabels.${type} must be 1 to ${HALL_LABEL_MAX} characters`, undefined, `codexTypeLabels.${type}`);
      }
      out.codexTypeLabels = labels as Record<string, string>;
    }

    const nodes = readNodes(p['nodes']);
    if (!nodes.ok) return nodes;
    if (nodes.value.length > 0) out.nodes = nodes.value;

    let withTerms = snapshot;
    const parts = [
      ['vocabulary', vocabularyUpsert, (v: unknown) => v],
      ['recipes', recipeSave, (v: unknown) => v],
      ['hooks', hookSave, (v: unknown) => ({ hook: v })],
      ['filters', binderSaveFilter, (v: unknown) => ({ filter: v })],
    ] as const;
    for (const [field, descriptor, wrap] of parts) {
      const items = list(p[field], field);
      if (!items.ok) return items;
      const read: unknown[] = [];
      for (const [index, item] of items.value.entries()) {
        const at = `${field}[${index}]`;
        // A new term keeps the hall's id, which vocabulary.upsert reads as "update this one": it is checked as a new term, then given its id.
        // Provenance is the apply's to stamp from `params.hall`; an origin in the plan could name another hall or version, so it is refused.
        if (field === 'hooks' && isRecord(item) && item['origin'] !== undefined) {
          return invalid(`${at}.origin is stamped by the apply from the hall, not passed in the plan`, 'leave origin out of a hook in a hall plan', `${at}.origin`);
        }
        const newTerm = field === 'vocabulary' ? newTermId(item, snapshot) : undefined;
        if (newTerm !== undefined && !newTerm.ok) return newTerm;
        const checked = newTerm === undefined ? item : { ...(item as Record<string, unknown>), id: undefined };
        const one = through(descriptor as CommandDescriptor<unknown>, wrap(checked), field === 'vocabulary' ? snapshot : withTerms, at);
        if (!one.ok) return one;
        const value = one.value as Record<string, unknown>;
        read.push(field === 'hooks' ? value['hook'] : field === 'filters' ? value['filter'] : newTerm === undefined ? value : { ...value, id: newTerm.value });
      }
      if (read.length > 0) (out as Record<string, unknown>)[field] = read;
      if (field === 'vocabulary') withTerms = withAddedTerms(snapshot, read as VocabularyUpsertParams[]);
    }

    const instructions = p['instructions'];
    // Instructions the project already holds word for word are nothing to write; the apply skips them, as it skips any part already present.
    if (instructions !== undefined && !(instructions === snapshot.agentFiles?.instructions?.text && snapshot.agentFiles.instructions.path === 'CAOTANG.md')) {
      const read = through(projectSetInstructions, { text: instructions }, snapshot, 'instructions');
      if (!read.ok) return read;
      out.instructions = read.value.text;
    }
    const goal = p['goal'];
    if (goal !== undefined) {
      const read = through(projectSaveGoal, { goal }, snapshot, 'goal');
      if (!read.ok) return read;
      out.goal = read.value.goal;
    }

    const codex = list(p['codex'], 'codex');
    if (!codex.ok) return codex;
    const entries: HallApplyCodexEntry[] = [];
    for (const [index, item] of codex.value.entries()) {
      const at = `codex[${index}]`;
      if (!isRecord(item) || Object.keys(item).some((key) => !['type', 'name', 'description'].includes(key))) return invalid(`${at} must be { type, name, description? }`, undefined, at);
      if (typeof item['type'] !== 'string' || !CODEX_TYPES.includes(item['type'])) return invalid(`${at}.type must be a codex type`, `use one of: ${CODEX_TYPES.join(', ')}`, `${at}.type`);
      const name = item['name'];
      if (typeof name !== 'string' || name.trim() === '' || name.length > HALL_CODEX_NAME_MAX) return invalid(`${at}.name must be 1 to ${HALL_CODEX_NAME_MAX} characters`, undefined, `${at}.name`);
      const description = item['description'];
      if (description !== undefined && (typeof description !== 'string' || description.length > HALL_CODEX_DESCRIPTION_MAX)) {
        return invalid(`${at}.description must be text of at most ${HALL_CODEX_DESCRIPTION_MAX} characters`, undefined, `${at}.description`);
      }
      entries.push({ type: item['type'], name, ...(description === undefined ? {} : { description }) });
    }
    if (entries.length > 0) out.codex = entries;

    const skills = list(p['skills'], 'skills');
    if (!skills.ok) return skills;
    if (skills.value.length > SKILL_LIMITS.maxSkills) return limitExceeded(`params.skills holds ${skills.value.length} skills, limit ${SKILL_LIMITS.maxSkills}`, undefined, 'skills');
    const folders: HallApplySkill[] = [];
    for (const [index, item] of skills.value.entries()) {
      const at = `skills[${index}]`;
      if (!isRecord(item) || Object.keys(item).some((key) => !['name', 'files'].includes(key))) return invalid(`${at} must be { name, files[{ path, text }] }`, undefined, at);
      const name = item['name'];
      if (typeof name !== 'string' || !isSkillName(name)) return invalid(`${at}.name is not a skill name`, `use lower-case letters, digits and hyphens, up to ${SKILL_LIMITS.maxNameChars} characters`, `${at}.name`);
      const raw = item['files'];
      if (!Array.isArray(raw) || raw.length === 0) return invalid(`${at}.files must list the skill's files`, 'give [{ path, text }], starting with SKILL.md', `${at}.files`);
      const files: { path: string; text: string }[] = [];
      for (const [j, file] of (raw as unknown[]).entries()) {
        const fit = `${at}.files[${j}]`;
        if (!isRecord(file) || Object.keys(file).some((key) => !['path', 'text'].includes(key))) return invalid(`${fit} must be { path, text }`, undefined, fit);
        const path = file['path'];
        const text = file['text'];
        if (typeof path !== 'string' || path === '') return invalid(`${fit}.path must be a path inside the skill folder`, undefined, `${fit}.path`);
        if (typeof text !== 'string') return invalid(`${fit}.text must be text`, undefined, `${fit}.text`);
        files.push({ path, text });
      }
      // The same reader `skill.import` and the load use, so a hall cannot ask for a skill folder the project would refuse.
      const problem = skillFilesProblem(name, files.map((file) => ({ path: file.path, bytes: { length: skillBytes.encode(file.text).length } })));
      if (problem !== undefined) return invalid(`${at}: ${problem.message}`, undefined, at);
      folders.push({ name, files });
    }
    if (folders.length > 0) out.skills = folders;
    return ok(out);
  },
});

/**
 * `hall.clear` ([halls.md §5.2](docs/architecture/halls.md)): **Remove hall**, which clears the project's hall key and the codex labels a hall
 * wrote, and nothing else. It removes no node, no document, no recipe and no hook: by then the skeleton is the writer's work, and the panel
 * names what the hall made in one line rather than sweeping it away.
 *
 * **One compensable restore**, like the apply it reverses: the before-image of the two manifest keys, put back by one undo. `agentRisk:
 * 'never'`, on the same footing as the apply — a hall is a structure and a vocabulary decision, so the agent cannot remove one.
 */
export const hallClear = defineCommand<HallClearParams>('hall.clear', {
  mutates: 'project',
  agentRisk: 'never',
  undo: 'compensable',
  params: [],
  validate: (_p, snapshot) => {
    // A project with neither key has nothing to forget, and saying it removed a hall would be an activity row about a change that never
    // happened, with an undo behind it that puts nothing back (command-bus §8's changes-nothing refusal).
    const hall = snapshot.manifest.hall;
    const labels = Object.keys(snapshot.manifest.codexTypeLabels ?? {}).length;
    if (hall === undefined && labels === 0) {
      return changesNothing('this project has no hall to remove', 'pick a hall in Project details if you want one', 'hall');
    }
    return ok({});
  },
});

/**
 * The apply of `hall.apply` ([halls.md §5.1](docs/architecture/halls.md)): a hall's starter written into the project as one command and so
 * one undo group. Its descriptor is the bus's (`descriptors-halls.ts`), which validates every part through the command it stands for.
 *
 * **Additive, and idempotent by shape.** A node is made only where its parent holds no sibling with that title (an existing folder is reused
 * as the parent of its children), a term only where its id is free, a recipe only where its name is free, a codex entry only where no entry
 * of that type has that name, and a codex label only where the project sets none. Applying the same plan twice changes nothing the second time.
 *
 * **One restore.** The apply keeps one before-image of every manifest part it may touch, of the agent files and of the project's skills, and
 * the nodes it made; its one `compensate` removes those nodes (last first) and puts the before-image back, so the manifest returns to its
 * bytes and the skill folders it wrote are gone.
 */

import { newId } from '@caotang/ids';
import { type ApplyContext, type CommandApply, type CommandRegistry, type HallApplyParams, type HallClearParams, hallApply, hallClear } from '@caotang/bus';
import type { SkillFile } from '@caotang/skills';
import { skillFilePath } from './paths.js';

import { holdAgentFiles } from './commands-agent-files.js';
import { mintFurnitureId } from './commands-furniture.js';
import { mintHookId } from './commands-hooks.js';
import type { ApplyClock } from './commands-project.js';
import { INSTRUCTIONS_FILE } from './agent-files.js';
import type { CodexEntry } from './manifest.js';
import { addDocument, addNode, nodeById, removeNode, type ProjectState } from './state.js';

type ProjectApply<P> = CommandApply<P, ProjectState>;

const TOUCHED = ['hall', 'codexTypeLabels', 'vocabulary', 'recipes', 'filters', 'goals', 'codex', 'agent'] as const;

function childTitled(state: ProjectState, parentId: string, title: string): string | undefined {
  return state.manifest.tree.find((node) => node.parentId === parentId && node.title === title)?.id;
}

export function hallApplyApply(clock: ApplyClock): ProjectApply<HallApplyParams> {
  return (state, params, context: ApplyContext) => {
    const before: Partial<Record<(typeof TOUCHED)[number], unknown>> = {};
    for (const key of TOUCHED) before[key] = structuredClone(state.manifest[key]);
    const filesBefore = state.agentFiles;
    const at = new Date(clock.now());
    const stamp = at.toISOString();
    const added: string[] = [];

    state.manifest.hall = structuredClone(params.hall);

    if (params.codexTypeLabels !== undefined) {
      const labels = { ...(state.manifest.codexTypeLabels ?? {}) };
      for (const [type, label] of Object.entries(params.codexTypeLabels)) {
        if (labels[type] === undefined) labels[type] = label;
      }
      if (Object.keys(labels).length > 0) state.manifest.codexTypeLabels = labels;
    }

    // The nodes, in reading order. A node whose title its parent already holds is not made again; its children go under the one that is there.
    const ids: string[] = [];
    const created: string[] = [];
    let documents = 0;
    let folders = 0;
    for (const node of params.nodes ?? []) {
      const parentId = node.parent !== undefined ? (ids[node.parent] as string) : node.place === 'research' ? 'research' : 'manuscript';
      const existing = childTitled(state, parentId, node.title);
      if (existing !== undefined) {
        ids.push(existing);
        continue;
      }
      const made = node.type === 'folder'
        ? addNode(state, { parentId, title: node.title, type: 'folder', now: at })
        : addDocument(state, { parentId, title: node.title, body: node.body ?? '', type: 'document', now: at });
      if (node.type === 'folder') folders += 1;
      else documents += 1;
      ids.push(made.id);
      created.push(made.id);
    }

    for (const term of params.vocabulary ?? []) {
      const terms = state.manifest.vocabulary[term.kind === 'status' ? 'statuses' : 'labels'];
      const id = term.id ?? term.name;
      if (terms.some((candidate) => candidate.id === id)) continue;
      terms.push({ id, name: term.name, color: term.color });
      added.push(`${term.kind} "${term.name}"`);
    }

    for (const recipe of params.recipes ?? []) {
      const recipes = state.manifest.recipes ?? [];
      if (recipes.some((candidate) => candidate.name === recipe.name)) continue;
      recipes.push(structuredClone(recipe) as (typeof recipes)[number]);
      state.manifest.recipes = recipes;
      added.push(`recipe "${recipe.name}"`);
    }

    for (const filter of params.filters ?? []) {
      const filters = state.manifest.filters ?? [];
      if (filters.some((candidate) => candidate.name === filter.name)) continue;
      filters.push({
        id: mintFurnitureId('q', new Set(filters.map((candidate) => candidate.id))),
        name: filter.name,
        ...(filter.root === undefined ? {} : { root: filter.root }),
        criteria: { ...filter.criteria },
        createdAt: stamp,
        updatedAt: stamp,
      });
      state.manifest.filters = filters;
      added.push(`filter "${filter.name}"`);
    }

    if (params.goal !== undefined) {
      const goals = state.manifest.goals ?? [];
      const goal = params.goal;
      const same = goals.some((g) => g.nodeId === goal.nodeId && g.metric === (goal.metric ?? 'words') && g.comparator === goal.comparator && g.target === goal.target);
      if (!same) {
        const { id: _ignored, ...rest } = goal;
        goals.push({ ...structuredClone(rest), metric: goal.metric ?? 'words', id: mintFurnitureId('g', new Set(goals.map((g) => g.id))), createdAt: stamp, updatedAt: stamp } as (typeof goals)[number]);
        state.manifest.goals = goals;
        added.push('a goal');
      }
    }

    for (const entry of params.codex ?? []) {
      const codex: CodexEntry[] = state.manifest.codex ?? [];
      if (codex.some((candidate) => candidate.type === entry.type && candidate.name === entry.name)) continue;
      codex.push({
        id: newId('c', { taken: new Set(codex.map((candidate) => candidate.id)) }),
        name: entry.name,
        aliases: [],
        type: entry.type,
        description: entry.description ?? '',
        includePolicy: 'detected',
        caseSensitive: false,
        exclude: [],
        attachments: [],
        keywords: [],
        origin: 'manual',
        sources: [],
        createdAt: stamp,
        updatedAt: stamp,
      });
      state.manifest.codex = codex;
      added.push(`codex entry "${entry.name}"`);
    }

    if (params.hooks !== undefined && params.hooks.length > 0) {
      const hooks = [...(state.manifest.agent?.hooks ?? [])];
      for (const hook of params.hooks) {
        if (hooks.some((candidate) => candidate.name === hook.name && candidate.event === hook.event)) continue;
        const { id: _ignored, ...rest } = hook;
        // The apply stamps the hall it is applying, so a hook the hall wrote is a tag a filter can find (halls.md §5.1).
        hooks.push({ ...structuredClone(rest), origin: `hall:${params.hall.id}@${params.hall.version}`, id: mintHookId(new Set(hooks.map((candidate) => candidate.id))) });
        added.push(`hook "${hook.name}"`);
      }
      state.manifest.agent = { ...(state.manifest.agent ?? {}), hooks };
    }

    // A skill lands as its folder of files and nothing else: unreviewed, waiting for the writer's review and pin, exactly as a skill
    // imported from a folder does (extensibility.md §10). One the project already holds is left alone, so a second apply changes nothing.
    const skillsBefore = new Map([...state.skills].map(([folder, files]) => [folder, files.map((file) => ({ path: file.path, bytes: file.bytes.slice() }))]));
    const removedBefore = new Set(state.removedSkillFiles);
    for (const skill of params.skills ?? []) {
      if (state.skills.has(skill.name)) continue;
      const files: SkillFile[] = skill.files.map((file) => ({ path: file.path, bytes: new TextEncoder().encode(file.text) })).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      state.skills.set(skill.name, files);
      for (const file of files) state.removedSkillFiles.delete(skillFilePath(skill.name, file.path));
      added.push(`skill "${skill.name}"`);
    }

    if (params.instructions !== undefined && state.agentFiles.instructions?.text !== params.instructions) {
      holdAgentFiles(state, { ...state.agentFiles, instructions: { path: INSTRUCTIONS_FILE, text: params.instructions } });
      added.push(INSTRUCTIONS_FILE);
    }

    context.undo.compensate(`undo the ${params.hall.id} hall`, () => {
      for (const id of [...created].reverse()) if (nodeById(state, id) !== undefined) removeNode(state, id);
      const manifest = state.manifest as unknown as Record<string, unknown>;
      for (const key of TOUCHED) {
        if (before[key] === undefined) delete manifest[key];
        else manifest[key] = before[key];
      }
      holdAgentFiles(state, filesBefore);
      // The skill folders this apply made go the way `skill.delete` takes one away: their files go on the next save's removal list, so a
      // save after the undo does not leave them in `.agents/skills/`. The folders it found come back as they were.
      for (const [folder, files] of state.skills) {
        if (skillsBefore.has(folder)) continue;
        for (const file of files) state.removedSkillFiles.add(skillFilePath(folder, file.path));
      }
      state.skills.clear();
      for (const [folder, files] of skillsBefore) {
        state.skills.set(folder, files);
        for (const file of files) state.removedSkillFiles.delete(skillFilePath(folder, file.path));
      }
      for (const path of removedBefore) state.removedSkillFiles.add(path);
    });

    const parts = [`${documents} document${documents === 1 ? '' : 's'}`, `${folders} folder${folders === 1 ? '' : 's'}`, ...added];
    context.report({
      affected: created.filter((id) => !created.includes(nodeById(state, id)?.parentId ?? '')).map((id) => ({ nodeId: id, title: nodeById(state, id)?.title ?? id })),
      summary: `applied the ${params.hall.id} hall: ${parts.join(', ')}`,
    });
    return { nodeIds: ids, created, documents, folders, added };
  };
}

/** The apply, narrowed to the registry's state type (the bus does not type project state; see `commands.ts`'s `narrow`). */
function narrow<P>(apply: ProjectApply<P>): CommandApply<P, unknown> {
  return apply as CommandApply<P, unknown>;
}

export function hallCommandRegistrations(options: { readonly clock: ApplyClock }): Partial<CommandRegistry> {
  return {
    'hall.apply': { descriptor: hallApply, apply: narrow(hallApplyApply(options.clock)) },
    'hall.clear': { descriptor: hallClear, apply: narrow(hallClearApply()) },
  };
}


/**
 * **Remove hall** ([halls.md §5.2](docs/architecture/halls.md)): the project's hall key and the codex labels a hall wrote, cleared as one
 * compensable step. It touches no node, no document, no recipe, no filter, no hook and no word of text: a writer who removes a hall keeps
 * everything the hall made, and the panel has already named it.
 *
 * The labels go only where a definition wrote them — the ones the project's `hall` names are not tracked per label, so every label goes —
 * and the before-image of both keys is what one undo puts back.
 */
export function hallClearApply(): ProjectApply<HallClearParams> {
  return (state, _params, context) => {
    const before = { hall: state.manifest.hall, codexTypeLabels: state.manifest.codexTypeLabels };
    const had = before.hall === undefined ? [] : [`the ${before.hall.id} hall`];
    const labels = Object.keys(before.codexTypeLabels ?? {}).length;
    delete state.manifest.hall;
    delete state.manifest.codexTypeLabels;
    context.undo.compensate('undo removing the hall', () => {
      const manifest = state.manifest as unknown as Record<string, unknown>;
      for (const [key, value] of Object.entries(before)) {
        if (value === undefined) delete manifest[key];
        else manifest[key] = value;
      }
    });
    // No node: a hall's removal touches the manifest's two keys, not the binder, and naming the root would say otherwise.
    context.report({
      affected: [],
      summary: labels === 0 ? `removed ${had.join(', ') || 'the hall'}` : `removed ${had.join(', ') || 'the hall'} and ${labels} label${labels === 1 ? '' : 's'}`,
    });
    return { cleared: before.hall?.id ?? null, labels };
  };
}

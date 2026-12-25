/**
 * What a hall asks of an agent, in plain words ([halls.md §7.4](../../../docs/architecture/halls.md)): the briefing the in-app agent and an MCP
 * host get, rendered from the project's **live** state rather than stored as prose anywhere.
 *
 * That is the whole point of deriving it: a hook the writer deleted, a label they changed and a recipe they renamed all show up correctly, and
 * the description can never claim a hook that is not there. It reads, it grants nothing, and it names no document.
 */

import type { ProjectState } from '@caotang/store';

/** What the project's hall is called, which only a definition knows: the rest is read from the project. */
export interface HallName {
  readonly id: string;
  readonly name: string;
  readonly starter?: string;
}

/** The most the briefing may say, in characters. One screenful; a hall with more is cut with a line saying so. */
export const HALL_BRIEF_MAX = 4_000;

const CHECK_KIND_NOTE: Readonly<Record<string, string>> = {
  deny: 'refuses',
  pattern: 'flags words in',
  words: 'counts words in',
  status: 'reads statuses in',
  coherence: 'reads findings around',
  confidentiality: 'enforces confidentiality',
};

/**
 * The hooks the hall's apply wrote that are still in the project, as one line each: what it does, where, and why.
 *
 * A hook can only refuse at `tool.before` with `onBlock: 'block'` — `onBlock` is `warn` unless the writer set it, and a block cannot undo a
 * step that already ran — so a warn-only hook, a `tool.after` hook and any hook on another event say what they actually do instead of
 * claiming to stop calls they cannot (hooks.md §2 and the check table in §5).
 */
function hookLines(state: ProjectState): string[] {
  return (state.manifest.agent?.hooks ?? []).map((hook) => {
    const check = hook.handler.check;
    const tools = hook.matcher?.tools?.join(', ') ?? 'every tool call';
    const why = check.kind === 'deny' ? check.reason : check.kind === 'words' && check.max !== undefined ? `at most ${check.max} words` : '';
    const does = CHECK_KIND_NOTE[check.kind] ?? 'checks';
    const where = hook.event === 'tool.before' || hook.event === 'tool.after' ? tools : HOOK_MOMENTS[hook.event]?.when ?? 'during a run';
    // "refuses" and "warns about" read as a sentence about the tools; every other verb needs the preposition the place wants.
    const action = hook.event !== 'tool.before' ? does : hook.onBlock === 'block' ? 'refuses' : 'warns about';
    const joiner = action === 'refuses' || action === 'warns about' ? ' ' : ` ${HOOK_MOMENTS[hook.event]?.preposition ?? 'over'} `;
    return `- A hook ${hook.enabled ? '' : 'that is switched off '}${action}${joiner}${where}${why === '' ? '' : `: ${why}`}`;
  });
}

/**
 * Each event that is not a tool call, said as the moment it happens (hooks.md §2), with the word a check's own verb wants before that
 * moment. The two tool events name their tools instead.
 */
const HOOK_MOMENTS: Readonly<Record<string, { readonly when: string; readonly preposition: string }>> = {
  'export.before': { when: 'every export', preposition: 'before' },
  'export.after': { when: 'every export', preposition: 'after' },
  'project.save': { when: 'every project save', preposition: 'at' },
  'turn.submit': { when: 'every turn submission', preposition: 'at' },
  'turn.end': { when: 'every turn that ends', preposition: 'at' },
  'provider.before': { when: 'every provider call', preposition: 'at' },
};

/** The recipes the project holds, which a hall's plan usually made: the one to compile with unless asked otherwise. */
function recipeLines(state: ProjectState): string[] {
  return (state.manifest.recipes ?? []).map((recipe) => `- A saved export recipe, “${recipe.name}” (${recipe.format}), is the one to compile with unless the writer says otherwise.`);
}

/** The project's own words for codex types, where they differ from the canonical id. */
function labelLines(state: ProjectState): string[] {
  return Object.entries(state.manifest.codexTypeLabels ?? {}).map(([type, label]) => `- A codex entry of type “${type}” is shown to the writer as “${label}”.`);
}

/**
 * The briefing. `undefined` for a project with no hall: a hall-less project's requests stay byte-for-byte what they are, and there is nothing
 * to describe. `listed` is what the text had to leave out, so the caller can say so in the prompt preview rather than dropping it in silence.
 */
export function describeHall(state: ProjectState, name: HallName | undefined): { readonly text: string; readonly listed: readonly string[] } | undefined {
  if (name === undefined) return undefined;
  const starter = name.starter === undefined ? '' : ` › ${name.starter}`;
  const head = [
    `The project's hall, in the writer's words: ${name.name}${starter}, from a hall the writer chose when creating the project.`,
    '',
    'What this hall is. A starting room: a set of ordinary project data — a binder skeleton, statuses, codex types, an export recipe, agent instructions, hooks — that the writer can change or delete at any time. It is not a mode and it gates nothing: every tool, view and format stays available. Treat it as the writer\'s stated intentions, not as rules you must enforce.',
  ];
  const store = '\n\nHow it is stored. `caotang.json` holds the hall\'s id, its version and the writer\'s codex labels; the definition itself is not in the project. Nothing about the hall reaches a provider beyond this description.';
  const asks = [...hookLines(state), ...recipeLines(state), ...labelLines(state)];
  if (state.agentFiles.instructions !== undefined) asks.unshift('- The writer wrote standing instructions for you; they arrive with every request.');

  // Only the asks are ever cut, and each one cut is named in `listed`: the head and the storage paragraph always close the briefing, because a
  // reader who is told what the hall asks and not where it lives has been given half an answer.
  const listed: string[] = [];
  const render = (): string =>
    [...head, ...(asks.length === 0 ? [] : ['', 'What it asks of you here.', ...asks]), store].join('\n');
  let text = render();
  while (text.length > HALL_BRIEF_MAX && asks.length > 0) {
    const dropped = asks.pop();
    if (dropped !== undefined) listed.unshift(dropped);
    text = render();
  }
  return { text: text.length > HALL_BRIEF_MAX ? text.slice(0, HALL_BRIEF_MAX) : text, listed };
}

/**
 * Hooks — [hooks.md](../../../docs/architecture/hooks.md). Writer-authored pure checks at tool, turn, export and explicit save events.
 * Every check is a synchronous function over the project, scoped to the nodes the event touches.
 *
 * What a hook can do is narrower than what the gate can: it can allow, warn, block (before a call), or add a labelled note for the model
 * (after one). It never approves a call, rewrites its params or writes the project. A hook runs after the gate has answered (the rules,
 * the grant, the port's state check), so an `allow` is no more than "nothing to say".
 *
 * A hook that throws is a warning, "the step was not checked", and never a silent pass; it blocks only when the writer set `failClosed`.
 */

import { HOOKS_MAX, type HookEvent } from '@caotang/bus';
import type { ProjectState } from '@caotang/store';

import { TOOL_NAMES, metadataFor, mirroredToolNames, type ToolMetadata } from './metadata.js';
import { ANY_NODE, descendantsOf, resolveNode } from './resolve.js';
import { globMatches } from './rules.js';
import type { CallParams } from './types.js';
import { defined, isRecord, messageOf, quote } from './util.js';
import { runCheck, type Failure } from './hooks/checks.js';
import { HOOK_SLOW_MS, type HookDeps, type HookDecision, type HookInput, type HookRun, type HookRunner, type HookSource, type HookSpec } from './hooks/types.js';

export type { HookDecision, HookDeps, HookInput, HookRun, HookRunner, HookSource, HookSpec } from './hooks/types.js';
export { HOOK_SLOW_MS, HOOK_TEXT_CAP } from './hooks/types.js';
export { STAGED_PROSE, WRITTEN_TEXT, proseOf } from './hooks/prose.js';
export { countWholeWord, foldText } from './hooks/words.js';

/* ------------------------------------------------------------------ *
 * The runner
 * ------------------------------------------------------------------ */

const AFTER_NOTE = ' The step has already run; the writer can undo it.';

/** Events that always warn, whatever `onBlock` says: there is no step left to stop and no turn left to block. */
const WARN_ONLY_EVENTS: ReadonlySet<HookEvent> = new Set(['project.save', 'turn.end', 'export.after']);
/** Events at which a hook that threw may block under `failClosed` (hooks.md §3). */
const FAIL_CLOSED_BLOCKS: ReadonlySet<HookEvent> = new Set(['tool.before', 'turn.submit', 'export.before', 'provider.before']);

/** Whether a matcher name can stand for a tool of this build. `*` and the external tools (`mcp__…`, which come and go) are never flagged. */
function namesATool(entry: string, toolNames: readonly string[]): boolean {
  return entry === '*' || entry.startsWith('mcp__') || toolNames.some((name) => globMatches(entry, name));
}

/** The names in a hook's matcher that stand for no tool, when none of them does: the hook can never fire. Empty for any other hook. */
function deadNames(spec: HookSpec, toolNames: readonly string[] = TOOL_NAMES): readonly string[] {
  const tools = spec.matcher?.tools;
  if (tools === undefined || tools.some((entry) => namesATool(entry, toolNames))) return [];
  return tools;
}

/**
 * One sentence for each name in an enabled hook's matcher that matches no tool, so the hook never fires: a misspelt name, or a glob
 * that is not one a rule would take. `*` and the external tools are not flagged.
 */
export function hookWarnings(hooks: readonly HookSpec[], toolNames: readonly string[]): readonly string[] {
  const out: string[] = [];
  for (const hook of hooks) {
    if (!hook.enabled) continue;
    for (const entry of hook.matcher?.tools ?? []) {
      if (!namesATool(entry, toolNames)) out.push(`Hook ${quote(hookLabel(hook.name))}: ${quote(entry)} matches no tool, so it never fires. Check the spelling`);
    }
  }
  return out;
}

function isWriteCall(input: HookInput, lookup: (tool: string) => ToolMetadata | undefined): boolean {
  if (input.write !== undefined) return input.write;
  // An external tool whose caller did not say counts as a write: it is not in the tool table, and a hook must not pass what it cannot place.
  if (input.tool.startsWith('mcp__')) return true;
  return (lookup(input.tool)?.risk ?? '').startsWith('write');
}

function matches(spec: HookSpec, input: HookInput, lookup: (tool: string) => ToolMetadata | undefined): boolean {
  if (!spec.enabled || spec.event !== input.event) return false;
  const issuer = spec.matcher?.issuedBy ?? (input.event.startsWith('tool.') || input.event.startsWith('turn.') ? 'agent' : 'any');
  if (issuer !== 'any' && issuer !== (input.issuedBy ?? 'agent')) return false;
  const tools = spec.matcher?.tools;
  if (tools === undefined) return true;
  // A hook whose names match no tool never fires on its own account. Before a call it speaks on every write instead, so it is not
  // taken for a hook that found nothing to object to (see `evaluate`).
  if (deadNames(spec).length > 0) return input.event === 'tool.before' && isWriteCall(input, lookup);
  if (tools.some((name) => globMatches(name, input.tool))) return true;
  // A row that stands for in-app tools is held by the hooks written for those tools, as it is by its rules (metadata `mirrors`).
  const mirrored = lookup(input.tool);
  return mirrored !== undefined && mirroredToolNames(mirrored).some((tool) => tools.some((name) => globMatches(name, tool)));
}

function decisionOf(spec: HookSpec, input: HookInput, failure: Failure): HookDecision {
  if (input.event === 'tool.after') {
    const note = failure.detail === undefined ? failure.reason : `${failure.reason}\n${failure.detail}`;
    return { action: 'context', text: spec.onBlock === 'block' ? `${note}${AFTER_NOTE}` : note };
  }
  if (WARN_ONLY_EVENTS.has(input.event)) return { action: 'warn', reason: failure.reason };
  // A confidentiality check at provider.before is the project's lock: a non-local target is refused whatever onBlock says.
  if (input.event === 'provider.before' && spec.handler.check.kind === 'confidentiality') return { action: 'block', reason: failure.reason };
  return spec.onBlock === 'block' ? { action: 'block', reason: failure.reason } : { action: 'warn', reason: failure.reason };
}

function now(): number {
  return globalThis.performance?.now() ?? Date.now();
}

/** Runs the hooks that match an input, in declaration order. The first block ends the run: the hooks after it are not asked. */
export function createHookRunner(source: HookSource, deps: HookDeps): HookRunner {
  const clock = deps.now ?? now;
  const lookup = deps.metadata ?? metadataFor;
  const specsNow = (): readonly HookSpec[] => (typeof source === 'function' ? (source() ?? []) : source).slice(0, HOOKS_MAX);

  const evaluate = (input: HookInput): readonly HookRun[] => {
    const runs: HookRun[] = [];
    for (const spec of specsNow()) {
      if (!matches(spec, input, lookup)) continue;
      const started = clock();
      let decision: HookDecision;
      let failed: string | undefined;
      let detail: string | undefined;
      try {
        const dead = deadNames(spec);
        if (dead.length > 0) {
          // A hook the writer meant to stop steps that can never fire is a hook that could not run, not a clean pass.
          if (spec.failClosed === true && spec.onBlock === 'block') throw new Error(`no tool is named ${dead.map(quote).join(', ')}`);
          decision = { action: 'warn', reason: `No tool is named ${dead.map(quote).join(', ')}, so this hook never fires. Check the spelling.` };
        } else {
          const failure = runCheck(spec.handler.check, input, deps);
          detail = failure?.detail;
          decision = failure === undefined ? { action: 'allow' } : decisionOf(spec, input, failure);
        }
      } catch (thrown) {
        failed = messageOf(thrown);
        const reason = `The hook could not run (${failed}), so the step was not checked.`;
        decision = spec.failClosed === true && FAIL_CLOSED_BLOCKS.has(input.event) ? { action: 'block', reason } : { action: 'warn', reason };
      }
      const ms = Math.max(0, clock() - started);
      if (ms > HOOK_SLOW_MS && decision.action === 'allow') {
        decision = { action: 'warn', reason: `The hook took ${(ms / 1000).toFixed(1)} seconds, over the ${HOOK_SLOW_MS / 1000} a check should take. Narrow its scope or turn it off.` };
      }
      runs.push({
        hookId: spec.id,
        name: spec.name,
        event: input.event,
        tool: input.tool,
        ...defined({ callId: input.callId }),
        decision,
        ms,
        ...defined({ failed, detail }),
      });
      if (decision.action === 'block') break;
    }
    return runs;
  };

  return { preflight: evaluate, run: evaluate };
}

export function exportHookNodes(state: ProjectState, params: CallParams): readonly string[] {
  const selection = isRecord(params['selection']) ? params['selection'] : undefined;
  let roots: readonly string[];
  if (selection !== undefined && typeof selection['root'] === 'string') {
    const resolved = resolveNode(state, selection['root'], ANY_NODE, 'node', 'selection.root');
    if (!resolved.ok) throw new Error(resolved.error.message);
    roots = [resolved.value.id];
  } else if (Array.isArray(params['includeRootIds'])) {
    roots = params['includeRootIds'].filter((id): id is string => typeof id === 'string');
  } else {
    roots = state.manifest.recipes?.find((recipe) => recipe.name === params['recipeName'])?.includeRootIds ?? ['manuscript'];
  }
  const included = new Set(roots);
  if (selection?.['includeSubtrees'] !== false) {
    for (const root of roots) for (const node of descendantsOf(state, root)) included.add(node.id);
  }
  return state.manifest.tree.filter((node) => node.type === 'document' && included.has(node.id)).map((node) => node.id);
}

export function hookMessages(runs: readonly HookRun[]): readonly string[] {
  return runs.flatMap((run) => run.decision.action === 'allow' ? [] : [
    `Hook “${hookLabel(run.name)}”: ${run.decision.action === 'context' ? run.decision.text : run.decision.reason}`,
  ]);
}

/* ------------------------------------------------------------------ *
 * What a run becomes
 * ------------------------------------------------------------------ */

/** A hook's name as it may sit on a line of its own in a prompt: one line, no marker characters, clipped. */
export function hookLabel(name: string): string {
  let out = '';
  for (const char of name) {
    const code = char.codePointAt(0) as number;
    out += code < 0x20 || code === 0x7f || char === '"' || char === '<' || char === '>' || char === '\\' ? ' ' : char;
  }
  return out.trim().slice(0, 60);
}

/** A run that blocked its call. */
export type BlockedRun = HookRun & { readonly decision: Extract<HookDecision, { readonly action: 'block' }> };

/** The first block among the runs, if any. */
export function blockOf(runs: readonly HookRun[]): BlockedRun | undefined {
  return runs.find((run): run is BlockedRun => run.decision.action === 'block');
}

/** The words of a block, as the card and the model read them. */
export function blockWords(run: BlockedRun, tool: string): string {
  return `The hook ${quote(hookLabel(run.name))} stopped ${tool}: ${run.decision.reason}`;
}

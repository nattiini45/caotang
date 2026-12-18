import { MODEL_HOOK_LIMIT, MODEL_HOOK_PROMPT_MAX, MODEL_HOOK_TOOLS, modelHookTransformField, type ModelHook } from '@caotang/harness';
import { isIdWithPrefix, isRecord } from '@caotang/ids';
import { HOOK_NAME_MAX } from '@caotang/bus';
import { hooksForProject, readHooksByProject, type HooksByProject } from './project-hooks.js';

export type ModelHooksByProject = HooksByProject<ModelHook>;

export const modelHooksForProject: (hooks: ModelHooksByProject, projectId: string) => readonly ModelHook[] = hooksForProject;

export function canTransformModelHook(event: ModelHook['event'], tool: string | null): boolean {
  return event === 'tool.before' && tool !== null && modelHookTransformField(tool) !== undefined;
}

function readHook(value: unknown): ModelHook | undefined {
  if (!isRecord(value)) return undefined;
  const { id, name, enabled, event, tool, prompt, failClosed, canTransform } = value;
  if (typeof id !== 'string' || !isIdWithPrefix('r', id) ||
      typeof name !== 'string' || name.trim() === '' || name.length > HOOK_NAME_MAX ||
      typeof prompt !== 'string' || prompt.trim() === '' || prompt.length > MODEL_HOOK_PROMPT_MAX ||
      typeof enabled !== 'boolean' || typeof failClosed !== 'boolean' ||
      (event !== 'tool.before' && event !== 'tool.after' && event !== 'turn.end') ||
      typeof tool !== 'string' || (event !== 'turn.end' && !MODEL_HOOK_TOOLS.some(candidate => candidate === tool))) return undefined;
  const common = { id, name: name.trim(), enabled, prompt: prompt.trim() };
  if (event === 'turn.end') return { ...common, event, tool: '', failClosed: false };
  return {
    ...common, event, tool,
    failClosed: event === 'tool.before' && failClosed,
    ...(canTransform === true && canTransformModelHook(event, tool) ? { canTransform: true } : {}),
  };
}

export function readModelHooks(value: unknown): ModelHooksByProject {
  return readHooksByProject(value, readHook, MODEL_HOOK_LIMIT, (id) => isIdWithPrefix('p', id));
}

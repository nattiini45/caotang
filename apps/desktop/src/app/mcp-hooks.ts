import type { McpReadHook } from '@caotang/harness';
import { isRecord } from '@caotang/ids';
import { hooksForProject, readHooksByProject, type HooksByProject } from './project-hooks.js';

export const MCP_HOOK_LIMIT = 20;
export type McpHooksByProject = HooksByProject<McpReadHook>;

export const mcpHooksForProject: (hooks: McpHooksByProject, projectId: string) => readonly McpReadHook[] = hooksForProject;

function readHook(value: unknown): McpReadHook | undefined {
  if (!isRecord(value)) return undefined;
  const { id, name, enabled, event, tool, serverKey, toolName, pin, failClosed } = value;
  if (typeof id !== 'string' || !/^r_[0-9A-Z]{10}$/.test(id) ||
      typeof name !== 'string' || name.trim() === '' || name.length > 60 ||
      typeof enabled !== 'boolean' || typeof failClosed !== 'boolean' ||
      (event !== 'tool.before' && event !== 'tool.after') ||
      typeof tool !== 'string' || !/^[a-z][\w.-]{0,79}$/.test(tool) ||
      typeof serverKey !== 'string' || serverKey === '' || serverKey.length > 128 ||
      typeof toolName !== 'string' || toolName === '' || toolName.length > 256 ||
      typeof pin !== 'string' || !/^[a-f0-9]{64}$/.test(pin)) return undefined;
  return { id, name: name.trim(), enabled, event, tool, serverKey, toolName, pin, failClosed };
}

export function readMcpHooks(value: unknown): McpHooksByProject {
  return readHooksByProject(value, readHook, MCP_HOOK_LIMIT, (id) => id !== '' && id.length <= 128);
}

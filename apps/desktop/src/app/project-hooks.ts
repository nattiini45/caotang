import { isRecord } from '@caotang/ids';

/** Hooks kept per project in the app settings, by project id. */
export type HooksByProject<T> = Readonly<Record<string, readonly T[]>>;

/** A project's hooks; an id that is not a stored project (`constructor`) has none. */
export function hooksForProject<T>(hooks: HooksByProject<T>, projectId: string): readonly T[] {
  return Object.hasOwn(hooks, projectId) ? hooks[projectId] ?? [] : [];
}

/** The stored hooks as `readHook` accepts them: the first `limit` of each project, one per id, and no project left with none. */
export function readHooksByProject<T extends { readonly id: string }>(
  value: unknown,
  readHook: (entry: unknown) => T | undefined,
  limit: number,
  projectOk: (id: string) => boolean,
): HooksByProject<T> {
  if (!isRecord(value)) return {};
  const projects: [string, T[]][] = [];
  for (const [id, stored] of Object.entries(value)) {
    if (!projectOk(id) || !Array.isArray(stored)) continue;
    const hooks: T[] = [];
    for (const entry of stored.slice(0, limit)) {
      const hook = readHook(entry);
      if (hook !== undefined && !hooks.some((item) => item.id === hook.id)) hooks.push(hook);
    }
    if (hooks.length > 0) projects.push([id, hooks]);
  }
  return Object.fromEntries(projects);
}

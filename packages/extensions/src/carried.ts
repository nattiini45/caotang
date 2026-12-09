/**
 * The carried extensions of a project (extensions.md §7): `.agents/extensions/<name>/` folders ride the project, and this reads
 * the listing into one group per extension. Bytes never pass through here — the app reads them and feeds the plain bundle
 * reader, so a carried bundle is checked exactly like a picked folder. What is not a valid bundle is ignored, never an error,
 * exactly as loaders ignore the folder today.
 */

import { NAME_PATTERN } from './name-pattern.js';

/** The project folder the carried extensions ride in (project-format.md §1). */
export const CARRIED_ROOT = '.agents/extensions';

/**
 * Groups a project's file paths by the carried extension they belong to. Each group's paths are relative to the extension's
 * own root, so they feed `readBundle` unchanged. A folder whose name is not a valid extension name, and anything directly in
 * the root, is ignored.
 */
export function carriedGroups(paths: readonly string[]): ReadonlyMap<string, readonly string[]> {
  const groups = new Map<string, string[]>();
  const prefix = `${CARRIED_ROOT}/`;
  for (const path of paths) {
    if (!path.startsWith(prefix)) continue;
    const rest = path.slice(prefix.length);
    const slash = rest.indexOf('/');
    if (slash <= 0) continue;
    const name = rest.slice(0, slash);
    if (!NAME_PATTERN.test(name)) continue;
    const inner = rest.slice(slash + 1);
    if (inner === '') continue;
    const group = groups.get(name) ?? [];
    group.push(inner);
    groups.set(name, group);
  }
  for (const [name, group] of groups) groups.set(name, group.sort());
  return groups;
}

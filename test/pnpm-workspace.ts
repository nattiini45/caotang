/**
 * The build allowlist, read from **pnpm-workspace.yaml**.
 *
 * Not from a `pnpm` block in package.json: reading it from there would be a silent wrong answer rather than an error, because
 * pnpm 12 does not read that key at all, so a manifest carrying it would satisfy such a helper while pnpm ignored the entry
 * entirely — and, as measured, failed the install with ERR_PNPM_IGNORED_BUILDS.
 *
 * Parsed by hand because the repo reads its own lockfile by hand for the same reason, and because a YAML parser for one
 * optional list is a dependency this guard does not justify. Absent means "no allowlist", which is a legitimate state, not a
 * parse failure. pnpm 12.9.1's approval command writes `allowBuilds:` with a boolean per package; the older
 * `onlyBuiltDependencies:` list is read too so either spelling is held to the same rule.
 */
import { repoFile } from './support/repo.js';

/** Every allowlist entry, in file order, mapped to whether its install script runs. */
export function buildAllowlist(): Map<string, boolean> {
  const yaml = repoFile('pnpm-workspace.yaml');
  const entries = new Map<string, boolean>();
  const map = /^allowBuilds:\s*\n((?:[ \t]+[^\n]*\n?)*)/m.exec(yaml)?.[1] ?? '';
  for (const match of map.matchAll(/^\s{2}'?([^':\s]+)'?:\s*(true|false)\s*$/gm)) entries.set(match[1]!, match[2] === 'true');
  const list = /^onlyBuiltDependencies:\s*\n((?:[ \t]+[^\n]*\n?)*)/m.exec(yaml)?.[1] ?? '';
  for (const match of list.matchAll(/^\s{2}-\s+'?([^'\s]+)'?\s*$/gm)) entries.set(match[1]!, true);
  return entries;
}

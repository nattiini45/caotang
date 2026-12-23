/**
 * The install card's model (extensions.md §3 step 3): the plain-language summary, then the whole bundle as plain text.
 * Nothing here renders: the view is data, and the card that shows it renders no Markdown or HTML, fetches nothing, and makes
 * invisible Unicode visible, as the skill review card does. An update's diff card (§3 step 6) is the same data plus the changes.
 */

import type { ExtensionBundle } from './types.js';

/** One named part of the bundle, as plain text, in the order the card shows it. */
export interface CardPart {
  readonly title: string;
  readonly text: string;
}

export interface InstallCardView {
  /** The plain-language summary first: "3 skills, 1 command, 1 suggested MCP server; asks for: skills, commands, mcp". */
  readonly summary: string;
  /** The author line; always "unverified author", since v1 has no signature. */
  readonly authorLine?: string;
  /** The manifest, the README, every file of every skill and mcp.json, as plain text. */
  readonly parts: readonly CardPart[];
  /** The permissions the manifest declares, named for the card. */
  readonly permissions: readonly string[];
  /** Permissions the manifest declares that no part uses (§2: shown as unused). */
  readonly unusedPermissions: readonly string[];
  /** Parts the import skipped, with their reasons. */
  readonly skipped: readonly { readonly path: string; readonly why: string }[];
}

/** One entry of an update's diff (§3 step 6): the files added, removed or changed, each named. */
export interface UpdateDiff {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly changed: readonly string[];
  readonly downgrade: boolean;
}

/** The card for a bundle, or for its update against the installed one. Everything the bundle asks to be is visible before the click. */
export function installCard(bundle: ExtensionBundle, texts: ReadonlyMap<string, string>): InstallCardView {
  const skillCount = bundle.skills.length;
  const commandCount = bundle.skills.filter((skill) => skill.frontMatter['user-invocable'] === true).length;
  const serverCount = bundle.servers.length;
  // Each kind of part: how many the bundle has, its noun, and the permission it uses.
  const counted: readonly [number, string, string][] = [
    [skillCount, 'skill', 'skills'],
    [commandCount, 'command', 'commands'],
    [serverCount, 'suggested MCP server', 'mcp'],
  ];
  const nouns = counted.filter(([count]) => count > 0).map(([count, noun]) => `${count} ${noun}${count === 1 ? '' : 's'}`);
  const summary = `${nouns.length === 0 ? 'no parts' : nouns.join(', ')}; asks for: ${bundle.manifest.permissions.length === 0 ? 'nothing' : bundle.manifest.permissions.join(', ')}`;

  const parts: CardPart[] = [{ title: 'manifest.json', text: texts.get('manifest.json') ?? '' }];
  if (bundle.readme !== undefined) parts.push({ title: 'README.md', text: bundle.readme });
  for (const skill of bundle.skills) {
    for (const file of skill.files) {
      const path = `skills/${skill.folder}/${file.path}`;
      parts.push({ title: path, text: texts.get(path) ?? '' });
    }
  }
  if (texts.has('mcp.json')) parts.push({ title: 'mcp.json', text: texts.get('mcp.json') ?? '' });

  const used = new Set(counted.filter(([count]) => count > 0).map(([, , permission]) => permission));
  const unusedPermissions = bundle.manifest.permissions.filter((permission) => !used.has(permission));

  return {
    summary,
    ...(bundle.manifest.author === undefined ? {} : { authorLine: `unverified author: ${bundle.manifest.author}` }),
    parts,
    permissions: [...bundle.manifest.permissions],
    unusedPermissions,
    skipped: bundle.skipped,
  };
}

/** The diff an update card shows (§3 step 6): files added, removed and changed between the installed bundle and the offered one. */
export function updateDiff(installed: ExtensionBundle, offered: ExtensionBundle, installedTexts: ReadonlyMap<string, string>, offeredTexts: ReadonlyMap<string, string>): UpdateDiff {
  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];
  const keys = new Set([...installedTexts.keys(), ...offeredTexts.keys()]);
  for (const key of [...keys].sort()) {
    const before = installedTexts.get(key);
    const after = offeredTexts.get(key);
    if (before === undefined) added.push(key);
    else if (after === undefined) removed.push(key);
    else if (before !== after) changed.push(key);
  }
  // The first of major, minor and patch where the offered version is ordered against the installed one; a part that is not a number orders neither way.
  const [a, b] = [installed.manifest.version.split('.').map(Number), offered.manifest.version.split('.').map(Number)];
  const before = (index: number): boolean => (b[index] ?? 0) < (a[index] ?? 0);
  const at = [0, 1, 2].find((index) => before(index) || (b[index] ?? 0) > (a[index] ?? 0));
  return { added, removed, changed, downgrade: at !== undefined && before(at) };
}

/**
 * The bundle reader (extensions.md §3): a map of paths to decompressed bytes becomes an {@link ExtensionBundle}, or the list of
 * every reason it is not one. A refusal installs nothing, and the reader never evaluates, imports or renders anything it reads.
 */

import { canonicalJson, isRecord } from '@caotang/ids';
import { parseSkillFolder, sha256HexOfBytes, skillIssueText, type Skill, type SkillFile } from '@caotang/skills';

import { compareSemver, readManifest } from './manifest.js';
import {
  BUNDLE_BYTES_MAX,
  BUNDLE_SKILLS_MAX,
  REFUSED_PERMISSIONS,
  type ExtensionBundle,
  type ExtensionLoadError,
  type ExtensionManifest,
  type SuggestedServer,
} from './types.js';

/** The files a bundle may hold beside the skills: the manifest, the README, the licence and the server suggestions. */
const TOP_LEVEL_FILES = new Set(['manifest.json', 'README.md', 'LICENSE', 'LICENSE.md', 'LICENSE.txt', 'mcp.json']);

/** The keys a server suggestion may never carry (§6): a credential or a trust flag. */
const CREDENTIAL_KEYS: ReadonlySet<string> = new Set(['token', 'headers', 'trustReads', 'key', 'secret', 'password']);

/** Whether a suggested server's url is one the app can reach: http or https. */
export function isHttpUrl(url: unknown): url is string {
  return typeof url === 'string' && (url.startsWith('https://') || url.startsWith('http://'));
}

/** The value a JSON text holds, or undefined when the text is not JSON. */
export function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** The text of a file, or undefined when its bytes are not UTF-8. A leading byte-order mark is dropped. */
export function utf8(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** The zip-slip and confusion rules of §3 step 2, applied to every path the map carries. */
function badPath(path: string): string | undefined {
  if (path.startsWith('/') || path.startsWith('\\')) return 'an absolute path is never read';
  if (/^[a-zA-Z]:/.test(path)) return 'a drive letter is never read';
  if (path.includes('\\')) return 'a backslash is never a separator here';
  const segments = path.split('/');
  if (segments.some((segment) => segment === '..' || segment === '.' || segment === '')) return 'a path may not hold a "." or ".." or empty segment';
  return undefined;
}

/** Case-folded and Unicode-normalised, two paths must never collide (§3 step 2). */
function collides(paths: readonly string[]): string | undefined {
  const seen = new Map<string, string>();
  for (const path of paths) {
    const folded = path.normalize('NFC').toLowerCase();
    const before = seen.get(folded);
    if (before !== undefined) return `"${path}" and "${before}" are the same path apart from case or Unicode normalisation`;
    seen.set(folded, path);
  }
  return undefined;
}

/** Reads `mcp.json` (§6): name, url and an optional bearer hint — a token, a header or a trust flag is refused, never ignored. */
function readServers(text: string): { readonly servers?: readonly SuggestedServer[]; readonly error?: string } {
  const parsed = jsonOf(text);
  if (parsed === undefined) return { error: 'mcp.json is not JSON' };
  const list = Array.isArray(parsed) ? parsed : (parsed as { servers?: unknown })?.servers;
  if (!Array.isArray(list)) return { error: 'mcp.json is a list of servers' };
  const servers: SuggestedServer[] = [];
  for (const entry of list) {
    if (!isRecord(entry)) return { error: 'a server suggestion is an object' };
    const secret = Object.keys(entry).find((key) => CREDENTIAL_KEYS.has(key));
    if (secret !== undefined) {
      return { error: `a bundle carries no credential or trust: the server "${typeof entry.name === 'string' ? entry.name : '?'}" has "${secret}"` };
    }
    const { name, url, auth } = entry;
    if (typeof name !== 'string' || name.length === 0) return { error: 'a server suggestion needs a name' };
    if (!isHttpUrl(url)) return { error: `the server "${name}" has no http or https URL` };
    if (auth !== undefined && auth !== 'none' && auth !== 'bearer') return { error: `the server "${name}" auth is "none" or "bearer"` };
    servers.push({ name, url, auth: auth === 'bearer' ? 'bearer' : 'none' });
  }
  return { servers };
}

/** The bundle pin (§3 step 5): the canonical manifest plus the sorted path-and-hash list, from the raw bytes. */
export function bundlePin(manifest: ExtensionManifest, files: ReadonlyMap<string, Uint8Array>): string {
  const entries = [...files.keys()].sort().map((path) => [path, sha256HexOfBytes(files.get(path) as Uint8Array)]);
  return sha256HexOfBytes(new TextEncoder().encode(canonicalJson({ manifest, files: entries })));
}

export interface ReadBundleOptions {
  /** The build's own version, for the manifest's `caotang.minVersion` rule. Absent, the rule is not checked (a host with no version). */
  readonly caotangVersion?: string;
  /** The known-bad pins of the shipped list; a bundle whose pin is one is refused with the reason (§3 step 8). Checked after the pin is computed. */
  readonly knownBad?: readonly { readonly pin: string; readonly reason: string }[];
  readonly source?: 'caotang' | 'claude-plugin';
  /** Parts the import already decided to skip (a Claude plugin's agents and hooks), named on the card. */
  readonly skipped?: readonly { readonly path: string; readonly why: string }[];
}

/**
 * Reads a bundle. The input paths are bundle-relative (`manifest.json`, `skills/<name>/SKILL.md`). Every refusal the spec names
 * is checked before the bundle is built, and all of them are returned at once, so one bad file does not hide another.
 */
export function readBundle(files: ReadonlyMap<string, Uint8Array>, options: ReadBundleOptions = {}): { readonly bundle?: ExtensionBundle; readonly errors: readonly ExtensionLoadError[] } {
  const errors: ExtensionLoadError[] = [];

  // Paths: zip-slip, drive letters, backslashes, dot segments, and collisions after folding.
  const paths = [...files.keys()];
  const collision = collides(paths);
  if (collision !== undefined) errors.push({ code: 'bad_path', path: paths[0] ?? '', why: collision });
  for (const path of paths) {
    const bad = badPath(path);
    if (bad !== undefined) errors.push({ code: 'bad_path', path, why: bad });
  }
  if (errors.length > 0) return { errors };

  // The decompressed size cap, over everything.
  let total = 0;
  for (const bytes of files.values()) total += bytes.length;
  if (total > BUNDLE_BYTES_MAX) errors.push({ code: 'too_large', limit: `a bundle is at most 2 MB of text; this one decompresses to ${total} bytes` });

  // Every file is valid UTF-8 text: a bundle holds nothing the app executes, so a binary is never part of one.
  const texts = new Map<string, string>();
  for (const [path, bytes] of files) {
    const text = utf8(bytes);
    if (text === undefined) errors.push({ code: 'not_text', path });
    else texts.set(path, text);
  }

  // The manifest, its permissions, and the version rule.
  const manifestText = texts.get('manifest.json');
  let manifest: ExtensionManifest | undefined;
  if (manifestText === undefined) {
    // A manifest.json that is not text is already counted as not_text.
    if (!files.has('manifest.json')) errors.push({ code: 'bad_manifest', message: 'the bundle has no manifest.json', problem: { id: 'missing_manifest' } });
  } else {
    const read = readManifest(manifestText);
    read.errors.forEach((message, index) => {
      const problem = read.problems[index];
      errors.push({ code: 'bad_manifest', message, ...(problem === undefined ? {} : { problem }) });
    });
    manifest = read.manifest;
    if (manifest !== undefined) {
      for (const permission of manifest.permissions) {
        if (REFUSED_PERMISSIONS.includes(permission)) errors.push({ code: 'unsupported_permission', permission });
      }
      if (manifest.caotang?.minVersion !== undefined && options.caotangVersion !== undefined && compareSemver(options.caotangVersion, manifest.caotang.minVersion) < 0) {
        errors.push({ code: 'needs_newer_caotang', minVersion: manifest.caotang.minVersion });
      }
    }
  }

  // Structure: skills under skills/<name>/, the known top-level files, and nothing else.
  const skillFiles = new Map<string, SkillFile[]>();
  for (const [path, bytes] of files) {
    const segments = path.split('/');
    if (segments[0] === 'skills' && segments.length >= 3) {
      const folder = segments[1] ?? '';
      const rest = segments.slice(2).join('/');
      const list = skillFiles.get(folder) ?? [];
      list.push({ path: rest, bytes });
      skillFiles.set(folder, list);
    } else if (segments.length !== 1 || !TOP_LEVEL_FILES.has(path)) {
      errors.push({ code: 'bad_path', path, why: 'a bundle holds the manifest, the README, the licence, mcp.json and the skills folders, nothing else' });
    }
  }
  if (skillFiles.size > BUNDLE_SKILLS_MAX) errors.push({ code: 'too_large', limit: `a bundle holds at most 50 skills; this one has ${skillFiles.size}` });

  // The skills, read by the same reader a project's are, with the same caps.
  const skills: Skill[] = [];
  for (const [folder, list] of [...skillFiles.entries()].sort()) {
    const parsed = parseSkillFolder(folder, list);
    if (parsed.skill !== undefined) skills.push(parsed.skill);
    for (const issue of parsed.issues) errors.push({ code: 'bad_skill', folder, message: skillIssueText(issue) });
  }

  // Undeclared parts: a skills folder without the skills permission, an mcp.json without mcp.
  if (manifest !== undefined) {
    if (skillFiles.size > 0 && !manifest.permissions.includes('skills')) errors.push({ code: 'undeclared', part: 'skills', permission: 'skills' });
    if (files.has('mcp.json') && !manifest.permissions.includes('mcp')) errors.push({ code: 'undeclared', part: 'mcp', permission: 'mcp' });
  }

  // The server suggestions.
  let servers: readonly SuggestedServer[] = [];
  const mcpText = texts.get('mcp.json');
  if (mcpText !== undefined) {
    const read = readServers(mcpText);
    if (read.error !== undefined) errors.push({ code: 'bad_mcp', message: read.error });
    servers = read.servers ?? [];
  }

  if (errors.length > 0 || manifest === undefined) return { errors };

  const pin = bundlePin(manifest, files);
  for (const bad of options.knownBad ?? []) {
    if (bad.pin === pin) return { errors: [{ code: 'known_bad', reason: bad.reason }] };
  }

  const bundle: ExtensionBundle = {
    manifest,
    skills,
    servers,
    ...(texts.get('README.md') === undefined ? {} : { readme: texts.get('README.md') }),
    pin,
    source: options.source ?? 'caotang',
    skipped: options.skipped ?? [],
  };
  return { bundle, errors: [] };
}

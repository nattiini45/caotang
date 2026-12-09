/**
 * The Claude Code plugin import of extensions.md §8: the files of a plugin folder become the file map the bundle reader reads —
 * the `skills/` folders unchanged, every command of `commands/` as a user-only skill — and everything else is skipped, each part
 * named on the card with its reason. Nothing here is evaluated, and the import never invents consent: what remains is an ordinary
 * bundle and goes through §3 like any other.
 */

import { FrontMatterError, isSkillName, readFrontMatter } from '@caotang/skills';

import { readBundle, type ReadBundleOptions } from './bundle.js';
import type { ExtensionBundle, ExtensionLoadError, SkippedPart } from './types.js';

/** Claude Code runs the text inside `` !`…` `` as a shell command when the command is used; a skill is never a shell, so a command holding one is skipped whole. */
const SHELL_INJECTION = /!`[^`\n]*`/;

function utf8(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** A scalar written as a double-quoted YAML string, so the synthesised front matter parses back exactly. */
function yamlQuoted(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\t/g, '\\t')}"`;
}

interface ClaudePluginManifest {
  readonly name: string;
  readonly version?: string;
  readonly description?: string;
  readonly author?: string;
}

/** The plugin's own manifest: only what the import carries over. `author` may be a string or Claude's `{ name, url }` object; the url is never carried. */
function readPluginManifest(text: string): { readonly manifest?: ClaudePluginManifest; readonly error?: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { error: '.claude-plugin/plugin.json is not JSON' };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return { error: '.claude-plugin/plugin.json is not an object' };
  const record = parsed as Record<string, unknown>;
  if (typeof record.name !== 'string' || record.name.length === 0) return { error: '.claude-plugin/plugin.json has no name' };
  let author: string | undefined;
  if (typeof record.author === 'string') author = record.author;
  else if (typeof record.author === 'object' && record.author !== null && typeof (record.author as Record<string, unknown>).name === 'string') {
    author = (record.author as Record<string, unknown>).name as string;
  }
  return {
    manifest: {
      name: record.name,
      ...(typeof record.version === 'string' ? { version: record.version } : {}),
      ...(typeof record.description === 'string' ? { description: record.description } : {}),
      ...(author === undefined ? {} : { author }),
    },
  };
}

interface ClaudeMcpEntry {
  readonly name: string;
  readonly url?: string;
  readonly command?: unknown;
}

/** `.mcp.json` as Claude Code writes it: the servers map at the top level or under `mcpServers`. */
function readMcpEntries(text: string): readonly ClaudeMcpEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return [];
  const record = parsed as Record<string, unknown>;
  const table = (typeof record.mcpServers === 'object' && record.mcpServers !== null ? record.mcpServers : record) as Record<string, unknown>;
  const entries: ClaudeMcpEntry[] = [];
  for (const [name, entry] of Object.entries(table)) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue;
    const value = entry as Record<string, unknown>;
    entries.push({
      name,
      ...(typeof value.url === 'string' ? { url: value.url } : {}),
      ...(value.command === undefined ? {} : { command: value.command }),
    });
  }
  return entries;
}

/** One command file as a user-only skill's SKILL.md, or why it cannot be one. Never carried: `allowed-tools` (narrowing, never approval — a bundle declares no tool use), `model`, and any other key the import does not mean. */
function commandToSkillMd(name: string, text: string): { readonly markdown?: string; readonly droppedKeys: readonly string[]; readonly error?: string } {
  let body = text;
  let description: string | undefined;
  let argumentHint: string | undefined;
  const droppedKeys: string[] = [];
  if (text.startsWith('---')) {
    try {
      const front = readFrontMatter(text);
      body = front.body;
      for (const [key, field] of front.fields) {
        if (key === 'description' && field.kind === 'scalar') description = field.value;
        else if (key === 'argument-hint' && field.kind === 'scalar') argumentHint = field.value;
        else droppedKeys.push(key);
      }
    } catch (error) {
      if (error instanceof FrontMatterError) return { droppedKeys, error: `the command "${name}" front matter does not read: ${error.message}` };
      throw error;
    }
  }
  if (description === undefined || description.trim() === '') {
    const firstLine = body.split('\n').map((line) => line.trim()).find((line) => line !== '' && !line.startsWith('#'));
    description = (firstLine ?? name).slice(0, 200);
  }
  const lines = [
    '---',
    `name: ${yamlQuoted(name)}`,
    `description: ${yamlQuoted(description)}`,
    'disable-model-invocation: true',
    'user-invocable: true',
    ...(argumentHint === undefined ? [] : [`argument-hint: ${yamlQuoted(argumentHint)}`]),
    '---',
    '',
  ];
  return { markdown: `${lines.join('\n')}\n${body.replace(/^\n+/, '')}`, droppedKeys };
}

/**
 * Reads a Claude Code plugin folder. The input paths are plugin-relative (`.claude-plugin/plugin.json`, `commands/review.md`).
 * The skills and commands become a Caotang bundle through {@link readBundle}; the agents, the shell hooks, the stdio MCP servers,
 * the LSP servers and everything else the folder holds are listed in the bundle's `skipped`, never dropped silently.
 */
export function readClaudePlugin(
  files: ReadonlyMap<string, Uint8Array>,
  options: Omit<ReadBundleOptions, 'source' | 'skipped'> = {},
): { readonly bundle?: ExtensionBundle; readonly errors: readonly ExtensionLoadError[]; readonly files?: ReadonlyMap<string, Uint8Array> } {
  const errors: ExtensionLoadError[] = [];
  const skipped: SkippedPart[] = [];

  // The plugin's own manifest. Without it the folder is not a plugin at all.
  const manifestBytes = files.get('.claude-plugin/plugin.json');
  if (manifestBytes === undefined) return { errors: [{ code: 'bad_manifest', message: 'the folder has no .claude-plugin/plugin.json' }] };
  const manifestText = utf8(manifestBytes);
  if (manifestText === undefined) return { errors: [{ code: 'not_text', path: '.claude-plugin/plugin.json' }] };
  const plugin = readPluginManifest(manifestText);
  if (plugin.error !== undefined || plugin.manifest === undefined) return { errors: [{ code: 'bad_manifest', message: plugin.error ?? 'the plugin manifest does not read' }] };

  // The synthesised bundle: manifest, skills, the converted commands and the server suggestions, nothing else.
  const synthesised = new Map<string, Uint8Array>();
  const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

  const skillFolderNames = new Set<string>();
  for (const [path, bytes] of files) {
    const segments = path.split('/');
    if (segments[0] === 'skills' && segments.length >= 3) {
      skillFolderNames.add(segments[1] ?? '');
      synthesised.set(path, bytes);
    }
  }

  const suggestions: { readonly name: string; readonly url: string; readonly auth: 'none' }[] = [];

  for (const [path, bytes] of [...files.entries()].sort()) {
    const segments = path.split('/');
    if (segments[0] === 'skills' || path === '.claude-plugin/plugin.json') continue;
    if (segments[0] === 'commands' && segments.length === 2 && segments[1]?.endsWith('.md')) {
      const name = (segments[1] ?? '').slice(0, -3);
      if (!isSkillName(name)) {
        skipped.push({ path, why: `the command's name "${name}" is not a skill name (lower-case letters, digits and hyphens), so it is not imported` });
        continue;
      }
      if (skillFolderNames.has(name)) {
        skipped.push({ path, why: `a skill folder named "${name}" already exists in the plugin, so the command is not imported over it` });
        continue;
      }
      const text = utf8(bytes);
      if (text === undefined) {
        skipped.push({ path, why: 'the file is not UTF-8 text' });
        continue;
      }
      if (SHELL_INJECTION.test(text)) {
        skipped.push({ path, why: 'the command runs a shell command (!`…`), and a skill is never a shell, so it is not imported' });
        continue;
      }
      const converted = commandToSkillMd(name, text);
      if (converted.error !== undefined) {
        skipped.push({ path, why: converted.error });
        continue;
      }
      for (const key of converted.droppedKeys) {
        skipped.push({ path, why: `the command's "${key}" is a Claude Code setting Caotang does not carry; the skill is imported without it` });
      }
      synthesised.set(`skills/${name}/SKILL.md`, encode(converted.markdown as string));
    } else if (segments[0] === 'commands') {
      skipped.push({ path, why: 'a nested command namespace is not imported; move the command to the commands folder root first' });
    } else if (segments[0] === 'agents') {
      skipped.push({ path, why: 'an agent definition is not imported: a bundle carries no sub-agents' });
    } else if (segments[0] === 'hooks' || path === 'hooks.json' || path === '.claude-plugin/hooks.json') {
      skipped.push({ path, why: 'a shell hook needs the desktop app, so it is not imported' });
    } else if (path === '.mcp.json' || path === '.claude-plugin/.mcp.json' || path === '.claude-plugin/mcp.json') {
      const text = utf8(bytes);
      if (text === undefined) {
        skipped.push({ path, why: 'the file is not UTF-8 text' });
        continue;
      }
      for (const entry of readMcpEntries(text)) {
        if (entry.command !== undefined) {
          skipped.push({ path, why: `the server "${entry.name}" is a stdio server, which needs the desktop app, so it is not imported` });
        } else if (entry.url !== undefined && (entry.url.startsWith('https://') || entry.url.startsWith('http://'))) {
          suggestions.push({ name: entry.name, url: entry.url, auth: 'none' });
        } else {
          skipped.push({ path, why: `the server "${entry.name}" has no http or https URL, so it is not imported` });
        }
      }
    } else if (path.endsWith('.lsp.json') || segments[0] === 'lsp') {
      skipped.push({ path, why: 'an LSP server is not imported' });
    } else if (path === 'README.md' || path === 'README') {
      synthesised.set('README.md', bytes);
    } else if (path === 'LICENSE' || path === 'LICENSE.md' || path === 'LICENSE.txt') {
      synthesised.set(path, bytes);
    } else {
      skipped.push({ path, why: 'only the skills and the commands are imported; this part is not' });
    }
  }

  if (suggestions.length > 0) synthesised.set('mcp.json', encode(JSON.stringify(suggestions, null, 2)));
  const manifest = {
    manifestVersion: 1,
    name: plugin.manifest.name,
    version: plugin.manifest.version ?? '0.0.0',
    title: plugin.manifest.name,
    description: plugin.manifest.description ?? '',
    ...(plugin.manifest.author === undefined ? {} : { author: plugin.manifest.author }),
    permissions: suggestions.length > 0 ? ['skills', 'commands', 'mcp'] : ['skills', 'commands'],
  };
  synthesised.set('manifest.json', encode(JSON.stringify(manifest, null, 2)));

  const read = readBundle(synthesised, { ...options, source: 'claude-plugin', skipped });
  errors.push(...read.errors);
  // The synthesised bytes travel with the result: the pin covers them, so they — never the plugin's original files — are
  // what an install stages and stores (extensions.md §8).
  return { bundle: read.bundle, errors, files: synthesised };
}


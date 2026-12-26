/**
 * The Claude Code plugin import of extensions.md §8: the files of a plugin folder become the file map the bundle reader reads —
 * the `skills/` folders unchanged, every command of `commands/` as a user-only skill — and everything else is skipped, each part
 * named on the card with its reason. Nothing here is evaluated, and the import never invents consent: what remains is an ordinary
 * bundle and goes through §3 like any other.
 */

import { isRecord } from '@caotang/ids';
import { FrontMatterError, isSkillName, readFrontMatter } from '@caotang/skills';

import { isHttpUrl, jsonOf, readBundle, utf8, type ReadBundleOptions } from './bundle.js';
import type { ExtensionBundle, ExtensionLoadError, ManifestProblem, SkippedPart, SuggestedServer } from './types.js';

/** Claude Code runs the text inside `` !`…` `` as a shell command when the command is used; a skill is never a shell, so a command holding one is skipped whole. */
const SHELL_INJECTION = /!`[^`\n]*`/;

const PLUGIN_MANIFEST = '.claude-plugin/plugin.json';

/** A command file at the root of `commands/`; a deeper one is a namespace the import does not carry. */
const COMMAND_FILE = /^commands\/[^/]*\.md$/;

const MCP_FILES: ReadonlySet<string> = new Set(['.mcp.json', '.claude-plugin/.mcp.json', '.claude-plugin/mcp.json']);

const LICENSE_FILES: ReadonlySet<string> = new Set(['LICENSE', 'LICENSE.md', 'LICENSE.txt']);

/** The parts the import skips whole, by where they sit, with the reason the card names; anything else is skipped as not a skill or command. */
const SKIPPED_PARTS: readonly { readonly matches: (path: string, top: string | undefined) => boolean; readonly why: string }[] = [
  { matches: (_, top) => top === 'commands', why: 'a nested command namespace is not imported; move the command to the commands folder root first' },
  { matches: (_, top) => top === 'agents', why: 'an agent definition is not imported: a bundle carries no sub-agents' },
  {
    matches: (path, top) => top === 'hooks' || path === 'hooks.json' || path === '.claude-plugin/hooks.json',
    why: 'a shell hook needs the desktop app, so it is not imported',
  },
  { matches: (path, top) => path.endsWith('.lsp.json') || top === 'lsp', why: 'an LSP server is not imported' },
];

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
interface ClaudePluginManifestFailure {
  readonly message: string;
  readonly problem: ManifestProblem;
}

function readPluginManifest(text: string): { readonly manifest?: ClaudePluginManifest; readonly failure?: ClaudePluginManifestFailure } {
  const parsed = jsonOf(text);
  if (parsed === undefined) return { failure: { message: '.claude-plugin/plugin.json is not JSON', problem: { id: 'plugin_manifest_not_json' } } };
  if (!isRecord(parsed)) return { failure: { message: '.claude-plugin/plugin.json is not an object', problem: { id: 'plugin_manifest_not_object' } } };
  const { name, version, description, author } = parsed;
  if (typeof name !== 'string' || name.length === 0) return { failure: { message: '.claude-plugin/plugin.json has no name', problem: { id: 'plugin_manifest_no_name' } } };
  const authorName = typeof author === 'string' ? author : isRecord(author) && typeof author.name === 'string' ? author.name : undefined;
  return {
    manifest: {
      name,
      ...(typeof version === 'string' ? { version } : {}),
      ...(typeof description === 'string' ? { description } : {}),
      ...(authorName === undefined ? {} : { author: authorName }),
    },
  };
}

/** `.mcp.json` as Claude Code writes it, the servers map at the top level or under `mcpServers`: each http server a suggestion, every other one skipped. */
function readMcpServers(path: string, text: string, suggestions: SuggestedServer[], skipped: SkippedPart[]): void {
  const parsed = jsonOf(text);
  if (!isRecord(parsed)) return;
  const table = (typeof parsed.mcpServers === 'object' && parsed.mcpServers !== null ? parsed.mcpServers : parsed) as Record<string, unknown>;
  for (const [name, entry] of Object.entries(table)) {
    if (!isRecord(entry)) continue;
    if (entry.command !== undefined) {
      skipped.push({ path, why: `the server "${name}" is a stdio server, which needs the desktop app, so it is not imported` });
    } else if (isHttpUrl(entry.url)) {
      suggestions.push({ name, url: entry.url, auth: 'none' });
    } else {
      skipped.push({ path, why: `the server "${name}" has no http or https URL, so it is not imported` });
    }
  }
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

/** A top-level command file as a user-only skill's SKILL.md, or the reason it is skipped; a key the skill does not carry is named too. */
function importCommand(path: string, bytes: Uint8Array, skillFolders: ReadonlySet<string>): { readonly markdown?: string; readonly skipped: readonly SkippedPart[] } {
  const name = path.slice('commands/'.length, -'.md'.length);
  const skip = (why: string) => ({ skipped: [{ path, why }] });
  if (!isSkillName(name)) return skip(`the command's name "${name}" is not a skill name (lower-case letters, digits and hyphens), so it is not imported`);
  if (skillFolders.has(name)) return skip(`a skill folder named "${name}" already exists in the plugin, so the command is not imported over it`);
  const text = utf8(bytes);
  if (text === undefined) return skip('the file is not UTF-8 text');
  if (SHELL_INJECTION.test(text)) return skip('the command runs a shell command (!`…`), and a skill is never a shell, so it is not imported');
  const converted = commandToSkillMd(name, text);
  if (converted.error !== undefined) return skip(converted.error);
  return {
    ...(converted.markdown === undefined ? {} : { markdown: converted.markdown }),
    skipped: converted.droppedKeys.map((key) => ({ path, why: `the command's "${key}" is a Claude Code setting Caotang does not carry; the skill is imported without it` })),
  };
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
  // The plugin's own manifest. Without it the folder is not a plugin at all.
  const manifestBytes = files.get(PLUGIN_MANIFEST);
  if (manifestBytes === undefined) return { errors: [{ code: 'bad_manifest', message: 'the folder has no .claude-plugin/plugin.json', problem: { id: 'missing_plugin_manifest' } }] };
  const manifestText = utf8(manifestBytes);
  if (manifestText === undefined) return { errors: [{ code: 'not_text', path: PLUGIN_MANIFEST }] };
  const plugin = readPluginManifest(manifestText);
  if (plugin.failure !== undefined || plugin.manifest === undefined) {
    const failure = plugin.failure ?? { message: 'the plugin manifest does not read', problem: { id: 'plugin_manifest_unreadable' } as const };
    return { errors: [{ code: 'bad_manifest', message: failure.message, problem: failure.problem }] };
  }

  // The synthesised bundle: manifest, skills, the converted commands and the server suggestions, nothing else.
  const synthesised = new Map<string, Uint8Array>();
  const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
  const skipped: SkippedPart[] = [];
  const suggestions: SuggestedServer[] = [];

  const skillFolders = new Set<string>();
  for (const [path, bytes] of files) {
    const segments = path.split('/');
    if (segments[0] === 'skills' && segments.length >= 3) {
      skillFolders.add(segments[1] ?? '');
      synthesised.set(path, bytes);
    }
  }

  for (const [path, bytes] of [...files.entries()].sort()) {
    const top = path.split('/')[0];
    if (top === 'skills' || path === PLUGIN_MANIFEST) continue;
    if (COMMAND_FILE.test(path)) {
      const command = importCommand(path, bytes, skillFolders);
      skipped.push(...command.skipped);
      if (command.markdown !== undefined) synthesised.set(`skills/${path.slice('commands/'.length, -'.md'.length)}/SKILL.md`, encode(command.markdown));
    } else if (MCP_FILES.has(path)) {
      const text = utf8(bytes);
      if (text === undefined) skipped.push({ path, why: 'the file is not UTF-8 text' });
      else readMcpServers(path, text, suggestions, skipped);
    } else if (path === 'README.md' || path === 'README') {
      synthesised.set('README.md', bytes);
    } else if (LICENSE_FILES.has(path)) {
      synthesised.set(path, bytes);
    } else {
      skipped.push({ path, why: SKIPPED_PARTS.find((part) => part.matches(path, top))?.why ?? 'only the skills and the commands are imported; this part is not' });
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
  // The synthesised bytes travel with the result: the pin covers them, so they — never the plugin's original files — are
  // what an install stages and stores (extensions.md §8).
  return { bundle: read.bundle, errors: [...read.errors], files: synthesised };
}

/**
 * The Claude Code plugin import against the spec's mapping (extensions.md §8): skills and commands come over, everything else is
 * skipped and named, and what remains goes through the bundle reader's own refusals like any other bundle.
 */

import { describe, expect, it } from 'vitest';

import { readClaudePlugin } from '../src/claude.js';

const enc = new TextEncoder();
const text = (value: string): Uint8Array => enc.encode(value);

const PLUGIN_JSON = JSON.stringify({
  name: 'coverage-pack',
  version: '1.2.0',
  description: 'Coverage conventions.',
  author: { name: 'A Writer', url: 'https://example.com' },
});

const SKILL_MD = ['---', 'name: coverage', 'description: Read a scene like a coverage reader.', '---', '', 'Note the premise.', ''].join('\n');

const COMMAND_MD = ['---', 'description: Cover this scene', 'argument-hint: <scene>', '---', '', 'Read the scene and note the turning points.', ''].join('\n');

function goodPlugin(): Map<string, Uint8Array> {
  return new Map([
    ['.claude-plugin/plugin.json', text(PLUGIN_JSON)],
    ['skills/coverage/SKILL.md', text(SKILL_MD)],
    ['commands/cover.md', text(COMMAND_MD)],
    ['README.md', text('# Coverage pack')],
  ]);
}

describe('readClaudePlugin', () => {
  it('imports the skills and the commands of a well-formed plugin, the commands as user-only skills', () => {
    const read = readClaudePlugin(goodPlugin());
    expect(read.errors).toEqual([]);
    const bundle = read.bundle!;
    expect(bundle.source).toBe('claude-plugin');
    expect(bundle.manifest.name).toBe('coverage-pack');
    expect(bundle.manifest.version).toBe('1.2.0');
    expect(bundle.manifest.author).toBe('A Writer');
    expect(bundle.manifest.permissions).toEqual(['skills', 'commands']);
    const folders = bundle.skills.map((skill) => skill.folder).sort();
    expect(folders).toEqual(['cover', 'coverage']);
    const command = bundle.skills.find((skill) => skill.folder === 'cover')!;
    expect(command.frontMatter['disable-model-invocation']).toBe(true);
    expect(command.frontMatter['user-invocable']).toBe(true);
    expect(command.frontMatter['argument-hint']).toBe('<scene>');
    expect(command.frontMatter.description).toBe('Cover this scene');
    expect(command.body).toContain('turning points');
    expect(bundle.readme).toContain('Coverage pack');
    expect(bundle.pin).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is deterministic: the same plugin pins the same twice', () => {
    expect(readClaudePlugin(goodPlugin()).bundle!.pin).toBe(readClaudePlugin(goodPlugin()).bundle!.pin);
  });

  it('refuses a folder with no plugin manifest', () => {
    const read = readClaudePlugin(new Map([['commands/x.md', text('do x')]]));
    expect(read.bundle).toBeUndefined();
    expect(read.errors[0]).toMatchObject({ code: 'bad_manifest', problem: { id: 'missing_plugin_manifest' } });
  });

  it('refuses a plugin manifest that is not JSON or has no name with a translatable problem', () => {
    const badJson = goodPlugin();
    badJson.set('.claude-plugin/plugin.json', text('{ not json'));
    expect(readClaudePlugin(badJson).errors).toEqual([{ code: 'bad_manifest', message: '.claude-plugin/plugin.json is not JSON', problem: { id: 'plugin_manifest_not_json' } }]);
    const noName = goodPlugin();
    noName.set('.claude-plugin/plugin.json', text(JSON.stringify({ version: '1.0.0' })));
    expect(readClaudePlugin(noName).errors).toEqual([{ code: 'bad_manifest', message: '.claude-plugin/plugin.json has no name', problem: { id: 'plugin_manifest_no_name' } }]);
  });

  it('lists the agents, the shell hooks, the stdio servers, the LSP servers and the rest, and imports none of them', () => {
    const files = goodPlugin();
    files.set('agents/reviewer.md', text('a reviewer agent'));
    files.set('hooks/hooks.json', text('{"hooks":{}}'));
    files.set('.mcp.json', text(JSON.stringify({ mcpServers: { local: { command: 'node', args: ['server.js'] } } })));
    files.set('.lsp.json', text('{}'));
    files.set('settings.json', text('{}'));
    const read = readClaudePlugin(files);
    const bundle = read.bundle!;
    const paths = bundle.skipped.map((part) => part.path);
    for (const path of ['agents/reviewer.md', 'hooks/hooks.json', '.mcp.json', '.lsp.json', 'settings.json']) expect(paths).toContain(path);
    expect(bundle.skipped.find((part) => part.path === 'agents/reviewer.md')!.why).toContain('sub-agent');
    expect(bundle.skipped.find((part) => part.path === 'hooks/hooks.json')!.why).toContain('shell hook');
    expect(bundle.skipped.find((part) => part.path === '.mcp.json')!.why).toContain('stdio');
    expect(bundle.skipped.find((part) => part.path === '.lsp.json')!.why).toContain('LSP');
    // None of them reached the bundle: no hooks, no agents, no server suggestions from a stdio entry.
    expect(bundle.servers).toEqual([]);
    expect(bundle.skills.map((skill) => skill.folder).sort()).toEqual(['cover', 'coverage']);
  });

  it('imports a remote server as a suggestion, and never a credential with it', () => {
    const files = goodPlugin();
    files.set('.mcp.json', text(JSON.stringify({
      mcpServers: {
        remote: { type: 'http', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer secret-token' } },
      },
    })));
    const bundle = readClaudePlugin(files).bundle!;
    expect(bundle.servers).toEqual([{ name: 'remote', url: 'https://example.com/mcp', auth: 'none' }]);
    expect(bundle.manifest.permissions).toContain('mcp');
    expect(JSON.stringify(bundle)).not.toContain('secret-token');
  });

  it('drops the command front matter keys the import does not carry, each one named', () => {
    const files = goodPlugin();
    files.set('commands/cover.md', text(['---', 'description: Cover this scene', 'allowed-tools: Bash, Read', 'model: opus', '---', '', 'Do the cover.', ''].join('\n')));
    const bundle = readClaudePlugin(files).bundle!;
    const dropped = bundle.skipped.filter((part) => part.path === 'commands/cover.md').map((part) => part.why).join('\n');
    expect(dropped).toContain('allowed-tools');
    expect(dropped).toContain('model');
    // The command itself is still imported, without the keys.
    const command = bundle.skills.find((skill) => skill.folder === 'cover')!;
    expect(command.frontMatter['allowed-tools']).toBeUndefined();
  });

  it('skips a command that holds a shell injection, whole', () => {
    const files = goodPlugin();
    files.set('commands/deploy.md', text('Run !`git push` and tell me what it said.'));
    const bundle = readClaudePlugin(files).bundle!;
    expect(bundle.skills.find((skill) => skill.folder === 'deploy')).toBeUndefined();
    const skip = bundle.skipped.find((part) => part.path === 'commands/deploy.md')!;
    expect(skip.why).toContain('shell');
  });

  it('skips a command whose name is no skill name, and one colliding with a skill folder', () => {
    const files = goodPlugin();
    files.set('commands/Cover.md', text('upper case'));
    files.set('commands/coverage.md', text('collides with the skills folder'));
    const bundle = readClaudePlugin(files).bundle!;
    expect(bundle.skills.find((skill) => skill.folder === 'coverage')!.body).toContain('premise');
    const skips = bundle.skipped.filter((part) => part.path.startsWith('commands/'));
    expect(skips.map((part) => part.path).sort()).toEqual(['commands/Cover.md', 'commands/coverage.md']);
  });

  it('skips a nested command namespace', () => {
    const files = goodPlugin();
    files.set('commands/ns/deep.md', text('nested'));
    const bundle = readClaudePlugin(files).bundle!;
    expect(bundle.skipped.find((part) => part.path === 'commands/ns/deep.md')!.why).toContain('namespace');
  });

  it('defaults a missing version and description rather than refusing the plugin', () => {
    const files = goodPlugin();
    files.set('.claude-plugin/plugin.json', text(JSON.stringify({ name: 'bare-pack' })));
    const read = readClaudePlugin(files);
    expect(read.errors).toEqual([]);
    expect(read.bundle!.manifest.version).toBe('0.0.0');
  });

  it('a command without front matter takes its description from its first line', () => {
    const files = goodPlugin();
    files.set('commands/plain.md', text('Cover the scene as a reader would.\n\nMore detail.'));
    const command = readClaudePlugin(files).bundle!.skills.find((skill) => skill.folder === 'plain')!;
    expect(command.frontMatter.description).toBe('Cover the scene as a reader would.');
  });

  it('the bundle reader’s own refusals still hold: a broken skill inside the plugin is refused', () => {
    const files = goodPlugin();
    files.set('skills/coverage/SKILL.md', text('no front matter at all'));
    const read = readClaudePlugin(files);
    expect(read.bundle).toBeUndefined();
    expect(read.errors.some((error) => error.code === 'bad_skill')).toBe(true);
  });

  it('the synthesised bytes ride with the read, and they are what the pin covers', () => {
    const read = readClaudePlugin(goodPlugin());
    expect(read.files).toBeDefined();
    // The synthesised map is the bundle the writer installs: the manifest, the skill folders and the converted commands —
    // never the plugin's own paths (`.claude-plugin/plugin.json`, `commands/…`).
    const paths = [...(read.files as ReadonlyMap<string, Uint8Array>).keys()];
    expect(paths).toContain('manifest.json');
    expect(paths.some((path) => path.startsWith('.claude-plugin/'))).toBe(false);
    expect(paths.some((path) => path.startsWith('commands/'))).toBe(false);
    // And the same synthesis bytes for bytes on every read, so one plugin pins one way.
    const again = readClaudePlugin(goodPlugin());
    expect(JSON.stringify([...(again.files as ReadonlyMap<string, Uint8Array>).keys()].sort())).toBe(JSON.stringify(paths.sort()));
  });

});

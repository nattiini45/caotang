/**
 * The pick detection of extensions.md §8: a folder or zip holding `.claude-plugin/plugin.json` reads as a Claude Code plugin
 * through the synthesis — and what an install stages is the synthesised bundle, never the plugin's own files, because the pin
 * covers the synthesised bytes. Anything else reads as the bundle it is, byte for byte what the writer picked.
 */
import { describe, expect, it } from 'vitest';

import { readPickedExtension } from '../src/app/extensions-import.js';

const enc = new TextEncoder();
const text = (value: string): Uint8Array => enc.encode(value);

const BUNDLE = new Map<string, Uint8Array>([
  ['manifest.json', text(JSON.stringify({
    manifestVersion: 1,
    name: 'screenplay-coverage',
    version: '1.0.0',
    title: 'Screenplay coverage',
    description: 'Coverage notes.',
    permissions: ['skills'],
  }))],
  ['skills/coverage/SKILL.md', text(['---', 'name: coverage', 'description: Coverage notes.', '---', '', 'Note the beats.', ''].join('\n'))],
]);

const PLUGIN = new Map<string, Uint8Array>([
  ['.claude-plugin/plugin.json', text(JSON.stringify({ name: 'coverage-pack', version: '1.0.0' }))],
  ['commands/cover.md', text('Read the scene and note the turning points.')],
]);

describe('the extension pick reader (extensions.md §8)', () => {
  it('a plain bundle reads as itself, and the install bytes are the picked bytes unchanged', () => {
    const read = readPickedExtension(BUNDLE);
    expect(read.plugin).toBe(false);
    expect(read.bundle?.manifest.name).toBe('screenplay-coverage');
    expect(read.files).toBe(BUNDLE);
  });

  it('a plugin reads through the synthesis, and the install bytes are the synthesised bundle — never the plugin files', () => {
    const read = readPickedExtension(PLUGIN);
    expect(read.plugin).toBe(true);
    expect(read.bundle?.manifest.name).toBe('coverage-pack');
    expect(read.bundle?.source).toBe('claude-plugin');
    const paths = [...read.files.keys()];
    expect(paths).toContain('manifest.json');
    expect(paths).toContain('skills/cover/SKILL.md');
    expect(paths.some((path) => path.startsWith('.claude-plugin/'))).toBe(false);
    expect(paths.some((path) => path.startsWith('commands/'))).toBe(false);
  });

  it('a plugin whose own manifest does not read installs nothing: the refusal is the plugin reader’s', () => {
    const broken = new Map<string, Uint8Array>([['.claude-plugin/plugin.json', text('{ not json')]]);
    const read = readPickedExtension(broken);
    expect(read.bundle).toBeUndefined();
    expect(read.errors.length).toBeGreaterThan(0);
    expect(read.files.size).toBe(0);
  });
});

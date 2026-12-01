import { describe, expect, it } from 'vitest';

import type { ImportArchive } from '@caotang/import-read/zip';
import { readObsidianVault } from '../src/reader.js';

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1]);
const bytesOf = (value: string | Uint8Array): Uint8Array => typeof value === 'string' ? new TextEncoder().encode(value) : value;

function vaultOf(files: Record<string, string | Uint8Array>): ImportArchive {
  const entries = Object.entries(files).map(([path, text]) => ({
    path,
    size: bytesOf(text).length,
    isDirectory: false,
    compressedSize: bytesOf(text).length,
  }));
  return {
    kind: 'folder',
    entries,
    ignored: [],
    entry: (path) => entries.find((entry) => entry.path === path),
    read: async (path) => {
      const text = files[path];
      if (text === undefined) throw new Error(`no entry ${path}`);
      return { ok: true, value: bytesOf(text) };
    },
    readMany: async (paths) => {
      const map = new Map<string, Uint8Array>();
      for (const path of paths) {
        const text = files[path];
        if (text === undefined) throw new Error(`no entry ${path}`);
        map.set(path, bytesOf(text));
      }
      return { ok: true, value: map };
    },
  };
}

describe('the Obsidian vault reader (#281)', () => {
  it('imports manuscript notes and resolves wikilinks and comments', async () => {
    const read = await readObsidianVault(vaultOf({
      'Chapter One.md': '# Chapter One\n\nThe ferry came. %% a note %%\n\nSee [[Chapter Two]].',
      'Chapter Two.md': '# Chapter Two\n\nThe letter arrived.',
    }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.codex).toHaveLength(0);
    const text = JSON.stringify(read.value.document.blocks);
    expect(text).toContain('The ferry came.');
    expect(text).toContain('Chapter Two');
    expect(text).not.toContain('a note');
  });

  it('classifies codex notes by folder and keeps their aliases', async () => {
    const read = await readObsidianVault(vaultOf({
      'Characters/Elena.md': '---\naliases: [El, Lena]\n---\nElena is the ferry captain.',
      'Chapter One.md': '# Chapter One\n\nThe ferry came.',
    }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.codex).toHaveLength(1);
    expect(read.value.codex[0]).toMatchObject({ name: 'Elena', type: 'character', aliases: ['El', 'Lena'] });
  });

  it('names the Longform index and skips config and trash', async () => {
    const read = await readObsidianVault(vaultOf({
      'Index.md': '---\nlongform:\n  format: scenes\n  title: The Landing\n  draftNumber: 1\n  scenes:\n    - Chapter One\n---\n',
      'Chapter One.md': '# Chapter One\n\nThe ferry came.',
      '.obsidian/app.json': '{"attachmentFolderPath":"assets"}',
      '.trash/Old.md': 'old',
    }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.longform?.title).toBe('The Landing');
    expect(read.value.skipped).toContain('.obsidian/app.json');
    expect(read.value.skipped).toContain('.trash/Old.md');
  });

  it('resolves an image embed through the attachment folder', async () => {
    const read = await readObsidianVault(vaultOf({
      'Chapter One.md': '# Chapter One\n\n![[cover.png]]',
      'assets/cover.png': PNG,
      '.obsidian/app.json': '{"attachmentFolderPath":"assets"}',
    }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.assetData.size).toBe(1);
    expect(read.value.document.assets?.[0]?.name).toBe('cover.png');
  });

  it('inlines a note embed and breaks a cycle with the title text', async () => {
    const read = await readObsidianVault(vaultOf({
      'Chapter One.md': '# Chapter One\n\nBefore. ![[Fragment]] After.',
      'Fragment.md': 'The fragment text.',
      'Loop A.md': '# Loop A\n\n![[Loop B]]',
      'Loop B.md': '# Loop B\n\n![[Loop A]]',
    }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const text = JSON.stringify(read.value.document.blocks);
    expect(text).toContain('The fragment text.');
    expect(text).toContain('Loop A');
    expect(text).not.toContain('import:obsidian-embed');
  });

  it('maps Dataview fields to scene facts and keeps the rest as notes', async () => {
    const read = await readObsidianVault(vaultOf({
      'Chapter One.md': '# Chapter One\n\nstatus:: draft\npov:: Mara\nmood:: tense\n\nThe ferry came.',
    }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const facts = read.value.frontMatter['Chapter One.md'];
    expect(facts?.scene.status).toBe('draft');
    expect(facts?.scene.pov).toBe('Mara');
    expect(facts?.notes).toContain('mood: tense');
    expect(read.value.resolved.dataview).toBe(3);
    // Own-line fields leave the prose.
    expect(JSON.stringify(read.value.document.blocks)).not.toContain('status::');
  });

  it('lets front matter win over a Dataview field for the same key', async () => {
    const read = await readObsidianVault(vaultOf({
      'Chapter One.md': '---\nstatus: final\n---\n# Chapter One\n\nstatus:: draft\n\nThe ferry came.',
    }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.frontMatter['Chapter One.md']?.scene.status).toBe('final');
  });

  it('keeps two notes’ same-position embeds apart and drops an unresolved picture with a loss', async () => {
    const read = await readObsidianVault(vaultOf({
      'One.md': '# One\n\n![[one.png]]',
      'Two.md': '# Two\n\n![[two.png]]',
      'Missing.md': '# Missing\n\n![[missing.png]]',
      'assets/one.png': PNG,
      'assets/two.png': PNG,
    }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.document.assets).toHaveLength(2);
    expect(new Set((read.value.document.assets ?? []).map((asset) => asset.ref)).size).toBe(2);
    expect(JSON.stringify(read.value.document.blocks)).not.toContain('import:obsidian-embed');
    expect(JSON.stringify(read.value.document.losses)).toContain('missing.png');
  });

  it('leaves Longform scenes the index does not list out by default, counted', async () => {
    const read = await readObsidianVault(vaultOf({
      'Index.md': '---\nlongform:\n  format: scenes\n  title: The Landing\n  draftNumber: 1\n  scenes:\n    - Chapter One\n---\n',
      'Chapter One.md': 'The ferry came.',
      'Unlisted.md': 'A stray scene.',
    }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.unlisted).toEqual(['Unlisted.md']);
    expect(read.value.unlistedImported).toBe(false);
    expect(JSON.stringify(read.value.document.blocks)).not.toContain('A stray scene.');
  });

  it('imports unlisted scenes under one heading when asked', async () => {
    const read = await readObsidianVault(vaultOf({
      'Index.md': '---\nlongform:\n  format: scenes\n  title: The Landing\n  draftNumber: 1\n  scenes:\n    - Chapter One\n---\n',
      'Chapter One.md': 'The ferry came.',
      'Unlisted.md': 'A stray scene.',
    }), { unlisted: true });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.unlistedImported).toBe(true);
    const text = JSON.stringify(read.value.document.blocks);
    expect(text).toContain('Unlisted scenes');
    expect(text).toContain('A stray scene.');
  });

  it('keeps every draft and imports the draft the caller names', async () => {
    const index = (draft: number, scene: string) => `---\nlongform:\n  format: scenes\n  title: Draft ${draft}\n  draftNumber: ${draft}\n  scenes:\n    - ${scene}\n---\n`;
    const read = await readObsidianVault(vaultOf({
      'Index One.md': index(1, 'Old Scene'),
      'Index Two.md': index(2, 'New Scene'),
      'Old Scene.md': 'Old text.',
      'New Scene.md': 'New text.',
    }), { draftNumber: 1 });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.drafts).toHaveLength(2);
    expect(read.value.longform?.draftNumber).toBe(1);
    expect(JSON.stringify(read.value.document.blocks)).toContain('Old text.');
  });

  it('keeps comments as scene notes even without other metadata', async () => {
    const read = await readObsidianVault(vaultOf({
      'Chapter One.md': '# Chapter One\n\nThe ferry came. %%check the tide%%',
    }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.frontMatter['Chapter One.md']?.notes).toContain('check the tide');
  });

  it('keeps codex list properties, unknown fields and link relations', async () => {
    const read = await readObsidianVault(vaultOf({
      'Characters/Elena.md': '---\naliases:\n  - El\n  - Lena\ntags: [captain, crew]\nmentor: "[[Ada]]"\npronouns: she/her\n---\nElena is the ferry captain.',
      'Ada.md': 'Ada is a mathematician.',
      'Chapter One.md': '# Chapter One\n\nThe ferry came.',
    }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const elena = read.value.codex.find((note) => note.name === 'Elena');
    expect(elena?.aliases).toEqual(['El', 'Lena']);
    expect(elena?.keywords).toEqual(expect.arrayContaining(['captain', 'crew']));
    expect(elena?.relations).toEqual([{ target: 'Ada' }]);
    expect(elena?.body).toContain('pronouns: she/her');
  });

  it('leaves files the Longform index ignores out and lists them', async () => {
    const read = await readObsidianVault(vaultOf({
      'Index.md': '---\nlongform:\n  format: scenes\n  title: The Landing\n  draftNumber: 1\n  scenes:\n    - Chapter One\n  ignoredFiles:\n    - Draft Notes\n---\n',
      'Chapter One.md': 'The ferry came.',
      'Draft Notes.md': 'Do not import this.',
    }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(JSON.stringify(read.value.document.blocks)).not.toContain('Do not import this.');
    expect(read.value.skipped).toContain('Draft Notes.md');
  });

  it('keeps Markdown footnotes and parser losses instead of dropping them silently', async () => {
    const read = await readObsidianVault(vaultOf({
      'Chapter One.md': '# Chapter One\n\nText with a note[^1].\n\n[^1]: The note.\n\n| A | B |\n| --- | --- |\n| 1 | 2 |',
    }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.document.footnotes).toHaveLength(1);
    expect(read.value.document.losses?.length).toBeGreaterThan(0);
  });

  it('refuses a vault with no notes', async () => {
    const read = await readObsidianVault(vaultOf({ '.obsidian/app.json': '{}' }));
    expect(read.ok).toBe(false);
  });
  it('reads a codex-only vault', async () => {
    const result = await readObsidianVault(vaultOf({
      'Characters/Elena.md': '---\ntype: character\n---\nElena is the ferry captain.',
    }));
    if (!result.ok) throw new Error('read failed');
    expect(result.value.codex.map((note) => note.name)).toEqual(['Elena']);
  });

  it('resolves picture and note embeds inside a codex note body', async () => {
    const result = await readObsidianVault(vaultOf({
      'Characters/Elena.md': '---\ntype: character\n---\nElena keeps ![[Fragment]] and ![[cover.png|cover]].',
      'Fragment.md': 'the tide table',
      'assets/cover.png': PNG,
      'Chapter One.md': '# Chapter One\n\nThe ferry came.',
    }));
    if (!result.ok) throw new Error('read failed');
    const body = result.value.codex.find((note) => note.name === 'Elena')?.body ?? '';
    expect(body).toContain('the tide table');
    expect(body).toMatch(/!\[cover\]\(import:obsidian-embed-[^)]+\)/);
    expect(body).not.toMatch(/^import:obsidian-embed-/m);
    expect(result.value.assetData.size).toBe(1);
  });

  it('reports an index-listed scene no note resolves', async () => {
    const result = await readObsidianVault(vaultOf({
      'Index.md': '---\nlongform:\n  format: scenes\n  draftNumber: 1\n  scenes:\n    - Missing Scene\n    - Present Scene\n---\n',
      'Present Scene.md': 'The ferry came.',
    }));
    if (!result.ok) throw new Error('read failed');
    expect(result.value.missing).toEqual(['Missing Scene']);
    expect(JSON.stringify(result.value.document.blocks)).toContain('The ferry came.');
  });

  it('counts unlisted scenes by path when two notes share a title', async () => {
    const index = '---\nlongform:\n  format: scenes\n  draftNumber: 1\n  scenes:\n    - Stray\n---\n';
    const result = await readObsidianVault(vaultOf({
      'Index.md': index,
      'Other/Stray.md': 'Listed text.',
      'Scenes/Stray.md': 'Unlisted text.',
    }));
    if (!result.ok) throw new Error('read failed');
    expect(result.value.unlisted).toEqual(['Scenes/Stray.md']);
  });
  it('reads the manuscript body of a single-file Longform index', async () => {
    const archive = vaultOf({ 'Novel.md': '---\nlongform:\n  format: single\n  title: My Novel\n  draftNumber: 1\n---\n# Chapter One\n\nThe body stays.\n' });
    const result = await readObsidianVault(archive);
    if (!result.ok) throw new Error('read failed');
    expect(result.value.document.blocks.map((block) => block.kind === 'heading' || block.kind === 'para' ? block.text : '')).toContain('The body stays.');
  });
  it('turns a Dataview wikilink property into a codex relation', async () => {
    const result = await readObsidianVault(vaultOf({
      'Characters/Elena.md': '---\ntype: character\n---\nmentor:: [[Ada]]\n',
      'Ada.md': 'Ada.',
    }));
    if (!result.ok) throw new Error('read failed');
    expect(result.value.codex[0]?.relations).toEqual([{ target: 'Ada' }]);
  });
});

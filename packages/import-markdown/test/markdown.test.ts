/**
 * The Markdown reader (#280, epic #263): the body parser, the front-matter
 * mapping, and the single-file / folder / zip reads. Synthetic fixtures only.
 */

import { describe, expect, it } from 'vitest';
import {
  parseMarkdownBody,
  splitFrontMatter,
  mapFrontMatter,
  readMarkdownFile,
  readMarkdownArchive,
  naturalCompare,
} from '../src/index.js';
import { openZip } from '@caotang/import-read/zip';
import { rawZip, textZip } from '../../import-read/test/zip-fixtures.js';

const encoder = new TextEncoder();
const bytes = (text: string): Uint8Array => encoder.encode(text);
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));

describe('Markdown body parser', () => {
  it('reads ATX headings with their level and keeps an empty heading empty', () => {
    const { blocks } = parseMarkdownBody('# Chapter\n\n## Scene\n\n#\n\nText.');
    expect(blocks[0]).toMatchObject({ kind: 'heading', level: 1, text: 'Chapter' });
    expect(blocks[1]).toMatchObject({ kind: 'heading', level: 2, text: 'Scene' });
    expect(blocks[2]).toMatchObject({ kind: 'heading', level: 1, text: '' });
    expect(blocks[3]).toMatchObject({ kind: 'para', text: 'Text.' });
  });

  it('reads a setext underline as a heading, not a thematic break', () => {
    const { blocks } = parseMarkdownBody('The Landing\n---\n\nText.');
    expect(blocks[0]).toMatchObject({ kind: 'heading', level: 2, text: 'The Landing' });
    expect(blocks[1]).toMatchObject({ kind: 'para', text: 'Text.' });
  });

  it('reads === setext as a level-1 heading', () => {
    const { blocks } = parseMarkdownBody('Part One\n===');
    expect(blocks[0]).toMatchObject({ kind: 'heading', level: 1, text: 'Part One' });
  });

  it('reads thematic breaks as break blocks with their marker', () => {
    const { blocks } = parseMarkdownBody('One.\n\n***\n\nTwo.\n\n* * *\n\nThree.');
    expect(blocks.filter((b) => b.kind === 'break')).toHaveLength(2);
    expect(blocks[1]).toMatchObject({ kind: 'break', marker: '***' });
  });

  it('keeps footnote references inline and collects definitions', () => {
    const { blocks, footnotes } = parseMarkdownBody('A claim[^1].\n\n[^1]: The note.');
    expect(blocks[0]).toMatchObject({ kind: 'para' });
    expect((blocks[0] as { text: string }).text).toContain('[^1]');
    expect(footnotes).toHaveLength(1);
    expect(footnotes[0]).toMatchObject({ label: '1', md: 'The note.' });
  });

  it('degrades a table to prose with a table loss', () => {
    const { blocks, losses } = parseMarkdownBody('| a | b |\n| --- | --- |\n| 1 | 2 |');
    expect(blocks[0]).toMatchObject({ kind: 'other', loss: 'table' });
    expect(losses.some((l) => l.code === 'table')).toBe(true);
  });

  it('degrades a task list to prose with a formatting loss', () => {
    const { blocks, losses } = parseMarkdownBody('- [ ] todo\n- [x] done');
    expect(blocks).toHaveLength(2);
    expect((blocks[0] as { text: string }).text).toContain('[todo]');
    expect((blocks[1] as { text: string }).text).toContain('[done]');
    expect(losses.some((l) => l.code === 'formatting')).toBe(true);
  });

  it('reads a standalone image as an image block with an import token', () => {
    const { blocks, imageRefs, imageTargets } = parseMarkdownBody('![A pier](assets/pier.png)');
    expect(blocks[0]).toMatchObject({ kind: 'image', assetRef: 'import:markdown-image-1', alt: 'A pier' });
    expect(imageRefs).toEqual(['import:markdown-image-1']);
    expect(imageTargets.get('import:markdown-image-1')).toBe('assets/pier.png');
  });

  it('rewrites an inline image to its token without breaking the paragraph', () => {
    const { blocks, imageRefs } = parseMarkdownBody('See ![pier](assets/pier.png) here.');
    expect(blocks[0]).toMatchObject({ kind: 'para' });
    expect((blocks[0] as { md: string }).md).toContain('](import:markdown-image-1)');
    expect(imageRefs).toEqual(['import:markdown-image-1']);
  });

  it('keeps a fenced code block whole as one block', () => {
    const { blocks } = parseMarkdownBody('```\ncode\n```\n\nAfter.');
    expect(blocks[0]).toMatchObject({ kind: 'para' });
    expect((blocks[0] as { md: string }).md).toContain('code');
    expect(blocks[1]).toMatchObject({ kind: 'para', text: 'After.' });
  });

  it('tags every block with its source unit', () => {
    const { blocks } = parseMarkdownBody('# Chapter', '01/chapter.md');
    expect(blocks[0]).toMatchObject({ src: { sourceUnit: '01/chapter.md' } });
  });
});

describe('front matter split and mapping', () => {
  it('splits a YAML fence from the body', () => {
    const { front, format, body } = splitFrontMatter('---\ntitle: The Landing\n---\n\nText.');
    expect(format).toBe('yaml');
    expect(front).toBe('title: The Landing');
    expect(body).toBe('Text.');
  });

  it('splits a TOML fence from the body', () => {
    const { front, format, body } = splitFrontMatter('+++\ntitle = "The Landing"\n+++\n\nText.');
    expect(format).toBe('toml');
    expect(front).toBe('title = "The Landing"');
    expect(body).toBe('Text.');
  });

  it('leaves text without a fence untouched', () => {
    const { front, body } = splitFrontMatter('Just text.');
    expect(front).toBeNull();
    expect(body).toBe('Just text.');
  });

  it('does not treat an unclosed opener as front matter', () => {
    const { front, body } = splitFrontMatter('---\ntitle: X\n\nNo closer.');
    expect(front).toBeNull();
    expect(body).toContain('---');
  });

  it('maps the known keys and keeps every other key as notes', () => {
    const front = [
      'title: The Landing',
      'synopsis: Elena returns.',
      'tags:',
      '  - sea',
      '  - grief',
      'pov: Elena',
      'day: 3',
      'prologue: true',
      'custom: keep me',
    ].join('\n');
    const mapped = mapFrontMatter(front, 'yaml');
    expect(mapped.metadata.title).toBe('The Landing');
    expect(mapped.scene.synopsis).toBe('Elena returns.');
    expect(mapped.scene.keywords).toEqual(['sea', 'grief']);
    expect(mapped.scene.pov).toBe('Elena');
    expect(mapped.scene.dayOffset).toBe(3);
    expect(mapped.scene.storyPart).toBe('prologue');
    expect(mapped.notes).toContain('custom: keep me');
    expect(mapped.notes).not.toContain('title:');
  });

  it('maps summary and keywords aliases, storyDay, and uppercase POV', () => {
    const mapped = mapFrontMatter('summary: A short one.\nkeywords: [a, b]\nstoryDay: 7\nPOV: Elena', 'yaml');
    expect(mapped.scene.synopsis).toBe('A short one.');
    expect(mapped.scene.keywords).toEqual(['a', 'b']);
    expect(mapped.scene.dayOffset).toBe(7);
    expect(mapped.scene.pov).toBe('Elena');
    expect(mapped.notes).not.toContain('POV');
  });

  it('keeps a valid dotted YAML key in notes instead of refusing the file', () => {
    const mapped = mapFrontMatter('title: The Landing\ncustom.field: keep', 'yaml');
    expect(mapped.metadata.title).toBe('The Landing');
    expect(mapped.notes).toContain('custom.field: keep');
  });

  it('reads TOML title and tags', () => {
    const mapped = mapFrontMatter('title = "The Landing"\ntags = ["sea", "grief"]', 'toml');
    expect(mapped.metadata.title).toBe('The Landing');
    expect(mapped.scene.keywords).toEqual(['sea', 'grief']);
  });

  it('decodes TOML basic-string escapes while preserving literal strings', () => {
    const mapped = mapFrontMatter(`title = "The \\"Landing\\""\ncustom = "line\\nnext"\nliteral = 'line\\nnext'`, 'toml');
    expect(mapped.metadata.title).toBe('The "Landing"');
    expect(mapped.notes).toContain('custom: line\nnext');
    expect(mapped.notes).toContain('literal: line\\nnext');
  });

  it('keeps an out-of-range TOML unicode escape literal instead of throwing', () => {
    const mapped = mapFrontMatter('custom = "bad\\U00110000"', 'toml');
    expect(mapped.notes).toContain('custom: bad\\U00110000');
  });

  it('reads TOML quoted commas and strips quoted trailing comments', () => {
    const mapped = mapFrontMatter('title = "The Landing" # working title\ntags = ["salt, pepper", "sea"]', 'toml');
    expect(mapped.metadata.title).toBe('The Landing');
    expect(mapped.scene.keywords).toEqual(['salt, pepper', 'sea']);
  });

  it('reads an indentless YAML sequence', () => {
    const mapped = mapFrontMatter('tags:\n- sea\n- grief\ntitle: The Landing', 'yaml');
    expect(mapped.scene.keywords).toEqual(['sea', 'grief']);
    expect(mapped.metadata.title).toBe('The Landing');
  });

  it('keeps an invalid day in notes instead of passing it to commit validation', () => {
    const mapped = mapFrontMatter('day: 1.5', 'yaml');
    expect(mapped.scene.dayOffset).toBeUndefined();
    expect(mapped.notes).toContain('day: 1.5');
  });

  it('does not end YAML front matter at an indented fence inside a scalar', () => {
    const split = splitFrontMatter('---\ncustom: |\n  ---\n  keep this\n---\n\nText.');
    expect(split.front).toBe('custom: |\n  ---\n  keep this');
    expect(split.body).toBe('Text.');
  });
});

describe('single-file read', () => {
  it('reads a file with front matter into blocks and facts', () => {
    const result = readMarkdownFile(bytes('---\ntitle: The Landing\npov: Elena\n---\n\n# Chapter\n\nText.'), 'novel.md');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.title).toBe('The Landing');
    expect(result.value.document.blocks[0]).toMatchObject({ kind: 'heading', text: 'Chapter' });
    expect(result.value.frontMatter['novel.md']?.scene.pov).toBe('Elena');
  });

  it('falls back to the file name for the title', () => {
    const result = readMarkdownFile(bytes('# Chapter'), '01-the-landing.md');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.title).toBe('the-landing');
  });

  it('drops a local picture a lone file cannot carry when asked, without dropping it for a container reader', () => {
    const input = bytes('Before ![pier](assets/pier.png) after.');
    const kept = readMarkdownFile(input, 'scene.md');
    expect(kept.ok).toBe(true);
    if (kept.ok) expect((kept.value.document.blocks[0] as { md: string }).md).toContain('import:markdown-image-1');
    const dropped = readMarkdownFile(input, 'scene.md', { dropUnresolved: true });
    expect(dropped.ok).toBe(true);
    if (!dropped.ok) return;
    expect(dropped.value.document.blocks[0]).toMatchObject({ kind: 'para', md: 'Before pier after.', text: 'Before pier after.' });
    expect(dropped.value.document.assets ?? []).toEqual([]);
    expect(dropped.value.document.losses?.some((loss) => loss.code === 'image-unreadable')).toBe(true);
  });
});

describe('natural sort', () => {
  it('orders numeric prefixes numerically, not lexicographically', () => {
    const sorted = ['10.md', '2.md', '1.md'].sort(naturalCompare);
    expect(sorted).toEqual(['1.md', '2.md', '10.md']);
  });
});

describe('archive read', () => {
  it('reads a zip of chapters and scenes in natural order with source units', async () => {
    const zip = textZip({
      '01-start/02-scene.md': 'Second scene.',
      '01-start/01-scene.md': '---\npov: Elena\n---\n\nFirst scene.',
      '02-end/01-scene.md': 'Last scene.',
    });
    const opened = await openZip(zip);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const result = await readMarkdownArchive(opened.value);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const units = result.value.document.blocks.map((b) => (b.kind === 'para' ? b.src?.sourceUnit : undefined));
    expect(units).toEqual(['01-start/01-scene.md', '01-start/02-scene.md', '02-end/01-scene.md']);
    expect(result.value.frontMatter['01-start/01-scene.md']?.scene.pov).toBe('Elena');
  });

  it('refuses an archive with no Markdown', async () => {
    const opened = await openZip(textZip({ 'notes.txt': 'hello' }));
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const result = await readMarkdownArchive(opened.value);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe('no-markdown');
  });

  it('resolves a relative image against the archive', async () => {
    const zip = rawZip([
      { name: 'chapter/scene.md', data: bytes('![pier](assets/pier.png)') },
      { name: 'chapter/assets/pier.png', data: PNG },
    ]);
    const opened = await openZip(zip);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const result = await readMarkdownArchive(opened.value);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const asset = result.value.document.assets?.find((a) => a.ref === 'import:markdown-image-0-1');
    expect(asset?.bytes).toBe(PNG.length);
    expect(result.value.assetData.get('import:markdown-image-0-1')).toEqual(PNG);
  });

  it('keeps two files’ pictures apart: each keeps its own bytes', async () => {
    const zip = rawZip([
      { name: 'one.md', data: bytes('![first](assets/one.png)') },
      { name: 'two.md', data: bytes('![second](assets/two.png)') },
      { name: 'assets/one.png', data: PNG },
      { name: 'assets/two.png', data: Uint8Array.from([...PNG, 1, 2, 3]) },
    ]);
    const opened = await openZip(zip);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const result = await readMarkdownArchive(opened.value);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const assets = result.value.document.assets ?? [];
    expect(assets).toHaveLength(2);
    expect(assets.map((asset) => asset.ref)).toEqual(['import:markdown-image-0-1', 'import:markdown-image-1-1']);
    expect(result.value.assetData.get('import:markdown-image-0-1')).toEqual(PNG);
    expect(result.value.assetData.get('import:markdown-image-1-1')).toEqual(Uint8Array.from([...PNG, 1, 2, 3]));
  });

  it('resolves ../ from the referencing file’s folder before the archive root', async () => {
    const zip = rawZip([
      { name: 'part/chapter/scene.md', data: bytes('![pier](../assets/pier.png)') },
      { name: 'part/chapter/assets/pier.png', data: PNG },
      { name: 'part/assets/pier.png', data: Uint8Array.from([...PNG, 9]) },
    ]);
    const opened = await openZip(zip);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const result = await readMarkdownArchive(opened.value);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.assetData.get('import:markdown-image-0-1')).toEqual(Uint8Array.from([...PNG, 9]));
  });

  it('drops an unresolved picture to its alt text and names it as a loss', async () => {
    const zip = textZip({ 'scene.md': 'Before ![pier](assets/missing.png) after.' });
    const opened = await openZip(zip);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const result = await readMarkdownArchive(opened.value);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.document.blocks[0]).toMatchObject({ kind: 'para', md: 'Before pier after.', text: 'Before pier after.' });
    expect(result.value.document.assets ?? []).toEqual([]);
    const loss = result.value.document.losses?.find((row) => row.code === 'image-unreadable' && row.message?.includes('assets/missing.png'));
    expect(loss).toMatchObject({ detail: { kind: 'picture-targets', reason: 'missing', names: ['assets/missing.png'], total: 1 } });
  });

  it('drops an unresolved picture whose alt holds a bracket, as written in the source file', async () => {
    const opened = await openZip(textZip({ 'scene.md': 'Before ![a[b](assets/missing.png) after.' }));
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const result = await readMarkdownArchive(opened.value);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.document.blocks[0]).toMatchObject({ kind: 'para', text: 'Before a[b after.' });
    expect(result.value.document.losses?.some((row) => row.code === 'image-unreadable' && row.message?.includes('assets/missing.png'))).toBe(true);
  });

  it('does not offer a picture the store would refuse, and keeps the rest of the import', async () => {
    const zip = rawZip([
      { name: 'scene.md', data: bytes('![moving](assets/moving.gif)\n\nText.') },
      { name: 'assets/moving.gif', data: bytes('GIF89a-not-a-png') },
    ]);
    const opened = await openZip(zip);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const result = await readMarkdownArchive(opened.value);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.document.blocks.some((block) => block.kind === 'para' && block.text === 'Text.')).toBe(true);
    expect(result.value.document.assets ?? []).toEqual([]);
    expect(result.value.document.losses?.some((loss) => loss.message?.includes('not a PNG, JPEG or WebP'))).toBe(true);
  });

  it('namespaces repeated footnote labels by file so their notes stay with their own scenes', async () => {
    const zip = textZip({
      'one.md': 'First claim[^1].\n\n[^1]: First note.',
      'two.md': 'Second claim[^1].\n\n[^1]: Second note.',
    });
    const opened = await openZip(zip);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const result = await readMarkdownArchive(opened.value);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect((result.value.document.blocks[0] as { md: string }).md).toContain('[^1-1]');
    expect((result.value.document.blocks[1] as { md: string }).md).toContain('[^2-1]');
    expect(result.value.document.footnotes?.map((fn) => [fn.label, fn.blockIndex, fn.md])).toEqual([
      ['1-1', 1, 'First note.'],
      ['2-1', 2, 'Second note.'],
    ]);
  });

  it('does not namespace literal footnote syntax inside inline or fenced code', async () => {
    const zip = textZip({
      'one.md': 'Inline `[^1]` code.\n\n```\nconst marker = "[^1]";\n```\n\nA claim[^1].\n\n[^1]: The note.',
    });
    const opened = await openZip(zip);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const result = await readMarkdownArchive(opened.value);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const md = result.value.document.blocks.map((block) => ('md' in block ? block.md : '')).join('\n');
    expect(md).toContain('Inline `[^1]` code.');
    expect(md).toContain('const marker = "[^1]";');
    expect(md).toContain('A claim[^1-1].');
  });

  it('does not namespace literal footnote syntax inside multiline inline code', async () => {
    const zip = textZip({ 'one.md': 'Inline `example\n[^1]\ntext` code. A claim[^1].\n\n[^1]: The note.' });
    const opened = await openZip(zip);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const result = await readMarkdownArchive(opened.value);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const md = result.value.document.blocks.map((block) => ('md' in block ? block.md : '')).join('\n');
    expect(md).toContain('Inline `example\n[^1]\ntext` code.');
    expect(md).toContain('A claim[^1-1].');
  });

  it('does not namespace literal footnote syntax inside indented code', async () => {
    const zip = textZip({ 'one.md': `Before.

    const marker = "[^1]";
    const other = "[^1]";

A claim[^1].

[^1]: The note.` });
    const opened = await openZip(zip);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const result = await readMarkdownArchive(opened.value);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const md = result.value.document.blocks.map((block) => ('md' in block ? block.md : '')).join('\n');
    expect(md).toContain('const marker = "[^1]";');
    expect(md).toContain('const other = "[^1]";');
    expect(md).not.toContain('const marker = "[^1-1]";');
    expect(md).toContain('A claim[^1-1].');
  });

  it('still namespaces a footnote after an unmatched backtick', async () => {
    const zip = textZip({ 'one.md': 'An unmatched ` backtick before a claim[^1].\n\n[^1]: The note.' });
    const opened = await openZip(zip);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const result = await readMarkdownArchive(opened.value);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect((result.value.document.blocks[0] as { md: string }).md).toContain('claim[^1-1].');
  });

  it('does not namespace an escaped footnote reference or one inside a still-open fence', async () => {
    const zip = textZip({ 'one.md': 'Escaped \\[^1\\] stays literal.\n\n```txt info\n```not-a-close\n[^1] inside the fence.\n```\n\nA claim[^1].\n\n[^1]: The note.' });
    const opened = await openZip(zip);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const result = await readMarkdownArchive(opened.value);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const md = result.value.document.blocks.map((block) => ('md' in block ? block.md : '')).join('\n');
    expect(md).toContain('\\[^1\\] stays literal');
    expect(md).toContain('[^1] inside the fence');
    expect(md).toContain('A claim[^1-1].');
  });

  it('drops an unresolved footnote picture to its alt text instead of leaving an import token', async () => {
    const zip = textZip({ 'scene.md': 'A claim[^1].\n\n[^1]: See ![pier](assets/missing.png).' });
    const opened = await openZip(zip);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const result = await readMarkdownArchive(opened.value);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.document.footnotes?.[0]?.md).toBe('See pier.');
    expect(result.value.document.losses?.some((loss) => loss.code === 'image-unreadable')).toBe(true);
  });

  it('keeps a dropped leading picture in its source unit', async () => {
    const zip = textZip({ 'chapter/scene.md': '![far](https://example.com/far.png)\n\nText.' });
    const opened = await openZip(zip);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const result = await readMarkdownArchive(opened.value);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.document.blocks[0]).toMatchObject({ kind: 'para', text: 'far', src: { sourceUnit: 'chapter/scene.md' } });
  });

  it('returns internet pictures and files left out instead of skipping them silently', async () => {
    const zip = textZip({
      'scene.md': '![far](https://example.com/far.png)\n\nText.',
      'notes.txt': 'not markdown',
      'assets/unused.png': 'picture bytes',
    });
    const opened = await openZip(zip);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const result = await readMarkdownArchive(opened.value);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.remoteImages).toEqual(['https://example.com/far.png']);
    expect(result.value.leftOut).toEqual(['notes.txt']);
    expect(result.value.document.assets ?? []).toEqual([]);
    expect(result.value.document.blocks[0]).toMatchObject({ kind: 'para', text: 'far' });
    expect(result.value.document.losses?.some((loss) => loss.message?.includes('not downloaded'))).toBe(true);
  });

  it('keeps author and language from archive front matter in document metadata', async () => {
    const zip = textZip({
      'one.md': '---\ntitle: Archive Title\nauthor: A Writer\nlanguage: en\n---\n\nWords.',
      'two.md': 'More words.',
    });
    const opened = await openZip(zip);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const result = await readMarkdownArchive(opened.value);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.document.metadata).toEqual({ title: 'Archive Title', author: 'A Writer', language: 'en' });
  });

  it('resolves percent-encoded relative picture names', async () => {
    const zip = rawZip([
      { name: 'scene.md', data: bytes('![map](assets/my%20map.png)') },
      { name: 'assets/my map.png', data: PNG },
    ]);
    const opened = await openZip(zip);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const result = await readMarkdownArchive(opened.value);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.assetData.get('import:markdown-image-0-1')).toEqual(PNG);
  });

  it('reads multiline TOML arrays as keywords', () => {
    const result = mapFrontMatter('tags = [\n  "sea",\n  "grief",\n]', 'toml');
    expect(result.scene.keywords).toEqual(['sea', 'grief']);
  });

  it('keeps nested YAML tags in notes instead of truncating them as one keyword', () => {
    const result = mapFrontMatter('tags:\n  - name: genre\n    value: fantasy', 'yaml');
    expect(result.scene.keywords).toBeUndefined();
    expect(result.notes).toContain('tags: |');
    expect(result.notes).toContain('  - name: genre');
  });

  it('quotes unknown flow-sequence items in notes so commas keep their meaning', () => {
    const result = mapFrontMatter('custom: ["salt, pepper"]', 'yaml');
    expect(result.notes).toBe('custom: ["salt, pepper"]');
  });

  it('keeps nested tags in notes when the keywords alias is the mapped list', () => {
    const result = mapFrontMatter('tags:\n  - name: genre\n    value: fantasy\nkeywords: [sea]', 'yaml');
    expect(result.scene.keywords).toEqual(['sea']);
    expect(result.notes).toContain('tags: |');
  });

  it('rewrites unresolved footnote pictures in a single-file cleanup read', async () => {
    const result = readMarkdownFile(bytes('A claim[^1].\n\n[^1]: See ![pier](assets/missing.png).'), 'scene.md', { dropUnresolved: true });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.document.footnotes?.[0]?.md).toBe('See pier.');
    expect(result.value.document.losses?.some((loss) => loss.code === 'image-unreadable')).toBe(true);
  });
});

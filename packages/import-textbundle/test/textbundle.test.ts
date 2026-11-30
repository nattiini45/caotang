/**
 * The TextBundle / TextPack reader (#282, epic #263): app detection, the Ulysses / Bear / iA Writer mappings, and the bundle read.
 * Synthetic fixtures only.
 */

import { describe, expect, it } from 'vitest';
import { appOf, ulyssesComments, bearTags, iaAuthorship, inspectTextBundle, readTextBundle } from '../src/index.js';
import { contentBlockRefs, csvParagraphs, expandContentBlocks } from '../src/ia.js';
import { openZip } from '@caotang/import-read/zip';
import { rawZip, textZip } from '../../import-read/test/zip-fixtures.js';

describe('app detection', () => {
  it('names Ulysses, Bear and iA Writer from creatorIdentifier', () => {
    expect(appOf({ creatorIdentifier: 'com.ulyssesapp.mac' })).toBe('ulysses');
    expect(appOf({ creatorIdentifier: 'net.shinyfrog.bear' })).toBe('bear');
    expect(appOf({ creatorIdentifier: 'pro.writer.mac' })).toBe('ia-writer');
    expect(appOf({})).toBe('generic');
  });
});

describe('Ulysses comments', () => {
  it('moves %% paragraphs and ++inline++ comments to notes', () => {
    const { body, notes } = ulyssesComments('Text %%a note\nMore ++inline++ here.');
    expect(body).not.toContain('%%');
    expect(body).not.toContain('++');
    expect(notes).toContain('a note');
    expect(notes).toContain('inline');
  });
});

describe('Bear tags', () => {
  it('collects open, nested and closed tags as keywords', () => {
    const { keywords } = bearTags('Text #sea #nested/tag and #multi word tag# here.', '');
    expect(keywords).toContain('sea');
    expect(keywords).toContain('nested/tag');
    expect(keywords).toContain('multi word tag');
  });

  it('strips a leading H1 equal to the title', () => {
    const { body } = bearTags('# The Landing\n\nText.', 'The Landing');
    expect(body).not.toContain('# The Landing');
    expect(body).toContain('Text.');
  });
});

describe('iA Writer CSV Content Blocks', () => {
  it('keeps a TSV comma cell inside its row', () => {
    expect(csvParagraphs('Name\tPlace\nAda\tThe Rock, Maine', '\t')).toEqual(['Name, Place', 'Ada, The Rock, Maine']);
  });

  it('keeps a quoted newline inside one CSV row', () => {
    expect(csvParagraphs('Name,Place\n"Ada\nLovelace",The Rock')).toEqual(['Name, Place', 'Ada\nLovelace, The Rock']);
  });
});

describe('Content Block image paths', () => {
  it('percent-encodes a space so Markdown still parses the image', () => {
    const expanded = expandContentBlocks('/images/my image.png "A pier"', new Map());
    expect(expanded.body).toBe('![A pier](images/my%20image.png)');
    expect(expanded.images).toEqual([{ path: 'images/my image.png', caption: 'A pier' }]);
  });
});

describe('Content Block fences', () => {
  it('does not close a backtick fence at a tilde fence', () => {
    expect(contentBlockRefs('```\n~~~\n/chapter.md\n```')).toEqual([]);
  });
});

describe('iA Writer Authorship', () => {
  it('strips the trailing Authorship block', () => {
    const { body, stripped } = iaAuthorship('Text.\n---\nauthor: Jane\n...');
    expect(stripped).toBe(true);
    expect(body).toBe('Text.');
  });

  it('leaves text without an Authorship block untouched', () => {
    const { body, stripped } = iaAuthorship('Just text.');
    expect(stripped).toBe(false);
    expect(body).toBe('Just text.');
  });
});

describe('readTextBundle', () => {
  it('reads a TextPack with info.json, text and an asset', async () => {
    const enc = new TextEncoder();
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
    const zip = rawZip([
      { name: 'info.json', data: enc.encode(JSON.stringify({ version: 2, type: 'net.daringfireball.markdown', creatorIdentifier: 'com.ulyssesapp.mac', title: 'The Landing' })) },
      { name: 'text.md', data: enc.encode('# Chapter\n\nThe ferry came. %%a note\n\n![pier](assets/pier.png)') },
      { name: 'assets/pier.png', data: png },
    ]);
    const opened = await openZip(zip);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const result = await readTextBundle(opened.value);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.app).toBe('ulysses');
    expect(result.value.title).toBe('The Landing');
    expect(result.value.assetData.size).toBe(1);
  });

  it('refuses a bundle with no text', async () => {
    const opened = await openZip(textZip({ 'info.json': '{}' }));
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const result = await readTextBundle(opened.value);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe('no-text');
  });

  it('does not route a Markdown bundle away only because it also carries a text.fountain member', async () => {
    const opened = await openZip(textZip({ 'info.json': '{}', 'text.md': '# Chapter', 'text.fountain': 'INT. HOUSE - DAY' }));
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    await expect(inspectTextBundle(opened.value)).resolves.toEqual({ kind: 'markdown' });
    const result = await readTextBundle(opened.value);
    expect(result.ok).toBe(true);
  });

  it('routes a bundle whose info.json type is Fountain, even when its body is named text.md', async () => {
    const opened = await openZip(textZip({ 'info.json': JSON.stringify({ type: 'net.pointlesslyinsane.fountain' }), 'text.md': 'INT. HOUSE - DAY' }));
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const result = await readTextBundle(opened.value);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toEqual({ kind: 'fountain', text: 'INT. HOUSE - DAY' });
  });

  it('routes a Fountain bundle to the Fountain importer', async () => {
    const opened = await openZip(textZip({ 'info.json': '{}', 'text.fountain': 'INT. HOUSE - DAY' }));
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const result = await readTextBundle(opened.value);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toEqual({ kind: 'fountain', text: 'INT. HOUSE - DAY' });
  });

  it('treats null info.json metadata as absent rather than throwing', async () => {
    const opened = await openZip(textZip({ 'info.json': 'null', 'text.md': 'Text.' }));
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const result = await readTextBundle(opened.value);
    expect(result.ok).toBe(true);
  });

  it('collects non-ASCII Bear tags whole', () => {
    expect(bearTags('Text #seè/nacht, #überfall and #cafe\u0301.', 'Text').keywords).toEqual(['seè/nacht', 'überfall', 'cafe\u0301']);
  });

  it('does not expand Content Block syntax outside an iA Writer bundle', async () => {
    const opened = await openZip(textZip({ 'info.json': '{}', 'text.md': '/missing.md' }));
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const result = await readTextBundle(opened.value);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.notices.some((notice) => notice.kind === 'ia-block-missing')).toBe(false);
    expect(JSON.stringify(result.value.document.blocks)).toContain('/missing.md');
  });

  it('keeps Markdown notes beside a Fountain bundle in a mixed container', async () => {
    const opened = await openZip(textZip({
      'Group/AAA.textbundle/info.json': JSON.stringify({ title: 'First note' }),
      'Group/AAA.textbundle/text.md': 'The first note.',
      'Group/Script.textbundle/info.json': JSON.stringify({ type: 'net.pointlesslyinsane.fountain', title: 'The Script' }),
      'Group/Script.textbundle/text.fountain': 'INT. HOUSE - DAY\n\nAlice waves.',
      'Group/ZZZ.textbundle/info.json': JSON.stringify({ title: 'Last note' }),
      'Group/ZZZ.textbundle/text.md': 'The last note.',
    }));
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    await expect(inspectTextBundle(opened.value)).resolves.toEqual({ kind: 'markdown' });
    const result = await readTextBundle(opened.value);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.bundles.map((bundle) => [bundle.title, bundle.kind])).toEqual([
      ['First note', 'markdown'],
      ['The Script', 'fountain'],
      ['Last note', 'markdown'],
    ]);
    const text = JSON.stringify(result.value.document.blocks);
    expect(text).toContain('The first note.');
    expect(text).toContain('INT. HOUSE - DAY');
    expect(text).toContain('The last note.');
    expect(result.value.notices).toContainEqual({ kind: 'fountain-bundles', count: 1 });
  });
});

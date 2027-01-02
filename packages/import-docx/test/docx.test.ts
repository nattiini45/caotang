/**
 * The Word reader (#279, epic #263): synthetic `.docx` zips written to WordprocessingML's own shape — heading styles
 * and a `basedOn` chain, a Shunn manuscript, German style names, a TOC field, tracked changes, notes, comments,
 * lists, a table, a text box and pictures. No real manuscript is copied.
 */

import { describe, expect, it } from 'vitest';

import { splitImport } from '@caotang/import-core';
import { rawZip } from '../../import-read/test/zip-fixtures.js';

import { parseStyles, resolveStyle } from '../src/parts.js';
import { readDocx, readDocxZip } from '../src/reader.js';

const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));

const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';

const wrap = (name: string, body: string): string => `<?xml version="1.0" encoding="UTF-8"?><w:${name} ${W_NS}>${body}</w:${name}>`;

interface Parts {
  body: string;
  styles?: string;
  numbering?: string;
  rels?: string;
  footnotes?: string;
  endnotes?: string;
  comments?: string;
  core?: string;
  media?: Record<string, Uint8Array>;
}

function docx(parts: Parts): Uint8Array {
  const files: { name: string; data: Uint8Array }[] = [
    { name: '[Content_Types].xml', data: enc('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>') },
    { name: 'word/document.xml', data: enc(wrap('document', `<w:body>${parts.body}</w:body>`)) },
  ];
  if (parts.styles !== undefined) files.push({ name: 'word/styles.xml', data: enc(wrap('styles', parts.styles)) });
  if (parts.numbering !== undefined) files.push({ name: 'word/numbering.xml', data: enc(wrap('numbering', parts.numbering)) });
  if (parts.rels !== undefined) files.push({ name: 'word/_rels/document.xml.rels', data: enc(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${parts.rels}</Relationships>`) });
  if (parts.footnotes !== undefined) files.push({ name: 'word/footnotes.xml', data: enc(wrap('footnotes', parts.footnotes)) });
  if (parts.endnotes !== undefined) files.push({ name: 'word/endnotes.xml', data: enc(wrap('endnotes', parts.endnotes)) });
  if (parts.comments !== undefined) files.push({ name: 'word/comments.xml', data: enc(wrap('comments', parts.comments)) });
  if (parts.core !== undefined) files.push({ name: 'docProps/core.xml', data: enc(`<?xml version="1.0"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">${parts.core}</cp:coreProperties>`) });
  for (const [name, data] of Object.entries(parts.media ?? {})) files.push({ name: `word/media/${name}`, data });
  return rawZip(files);
}

const srcOf = (block: { kind: string } | undefined): Record<string, unknown> | undefined => (block !== undefined && 'src' in block ? (block.src as Record<string, unknown> | undefined) : undefined);

const p = (text: string, style?: string, extra = ''): string =>
  `<w:p><w:pPr>${style === undefined ? '' : `<w:pStyle w:val="${style}"/>`}${extra}</w:pPr><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

const STYLES =
  '<w:style w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
  '<w:style w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>' +
  '<w:style w:styleId="ChapterTitle"><w:name w:val="Chapter Title"/><w:basedOn w:val="Heading1"/></w:style>' +
  '<w:style w:styleId="Ueberschrift2"><w:name w:val="Überschrift 2"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style>' +
  '<w:style w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/></w:style>' +
  '<w:style w:styleId="Loop"><w:name w:val="Loop"/><w:basedOn w:val="Loop"/></w:style>';

describe('styles (#279)', () => {
  it('resolves a basedOn chain and stops at a cycle', () => {
    const styles = parseStyles(wrap('styles', STYLES));
    const chapter = resolveStyle(styles, 'ChapterTitle');
    expect(chapter?.name).toBe('Chapter Title');
    expect(chapter?.outlineLevel).toBe(1);
    expect(chapter?.bold).toBe(true);
    expect(chapter?.size).toBe(32);
    expect(resolveStyle(styles, 'Loop')?.name).toBe('Loop');
    expect(resolveStyle(styles, 'Missing')).toBeNull();
  });
});

describe('the body (#279)', () => {
  it('reads heading styles, keeps the style name, and splits into chapters', async () => {
    const read = await readDocx(docx({ styles: STYLES, body: p('The Ninth Wave', 'ChapterTitle') + p('The ferry came at noon.') + p('Salt', 'Heading1') + p('The letter arrived.') }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const blocks = read.value.document.blocks;
    expect(blocks.map((block) => block.kind)).toEqual(['heading', 'para', 'heading', 'para']);
    expect(blocks[0]?.kind === 'heading' ? blocks[0].level : 0).toBe(1);
    expect(srcOf(blocks[0])?.['styleName']).toBe('Chapter Title');
    const split = splitImport(read.value.document);
    expect(split.tree.map((node) => node.title)).toEqual(['The Ninth Wave', 'Salt']);
  });

  it('reads a localised heading name and a Shunn manuscript’s centred chapter line', async () => {
    const read = await readDocx(docx({ styles: STYLES, body: p('Kapitel 1', 'Ueberschrift2') + p('Chapter One', undefined, '<w:jc w:val="center"/>') + p('#') + p('The ferry came.') }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const blocks = read.value.document.blocks;
    expect(blocks[0]?.kind === 'heading' ? blocks[0].level : 0).toBe(2);
    expect(srcOf(blocks[1])?.['align']).toBe('center');
    expect(blocks[2]?.kind === 'para' && blocks[2].md).toBe('#');
    const split = splitImport(read.value.document);
    expect(split.tree.length).toBeGreaterThan(0);
  });

  it('never lets a table of contents become chapters', async () => {
    const toc = '<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="TOC"/></w:docPartObj></w:sdtPr><w:sdtContent>' + p('Chapter One .... 3', 'Heading1') + p('Chapter Two .... 9', 'Heading1') + '</w:sdtContent></w:sdt>';
    const read = await readDocx(docx({ styles: STYLES, body: toc + p('Chapter One', 'Heading1') + p('The ferry came.') + p('Chapter Two', 'Heading1') + p('The letter arrived.') }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.dropped.toc).toBe(2);
    expect(read.value.document.blocks.filter((block) => srcOf(block)?.['toc'] === true)).toHaveLength(2);
    const split = splitImport(read.value.document);
    expect(split.tree.map((node) => node.title)).toEqual(['Chapter One', 'Chapter Two']);
  });

  it('reads lists, quotes, tables and text boxes, and counts what it approximates', async () => {
    const numbering = '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>';
    const list = p('First', undefined, '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>');
    const nested = p('Second', undefined, '<w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr>');
    const table = '<w:tbl><w:tr><w:tc>' + p('Elena') + '</w:tc><w:tc>' + p('Mara') + '</w:tc></w:tr></w:tbl>';
    const textBox = '<w:p><w:r><w:txbxContent>' + p('A note in a box') + '</w:txbxContent></w:r></w:p>';
    const read = await readDocx(docx({ styles: STYLES, numbering, body: list + nested + p('Something said', 'Quote') + table + textBox }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const md = read.value.document.blocks.map((block) => (block.kind === 'para' ? block.md : ''));
    expect(md).toContain('- First');
    expect(md).toContain('  1. Second');
    expect(md).toContain('> Something said');
    expect(md).toContain('Elena — Mara');
    expect(md).toContain('A note in a box');
    expect(read.value.document.losses?.some((loss) => loss.code === 'table')).toBe(true);
    expect(read.value.dropped.textBoxes).toBe(1);
  });

  it('keeps literal Markdown punctuation as prose beside real formatting, links and notes', async () => {
    const literal = '<w:p><w:r><w:t xml:space="preserve"># Chapter *door* `code` [name](target)</w:t></w:r></w:p>';
    const formatted =
      '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>bold</w:t></w:r>' +
      '<w:hyperlink r:id="rId1"><w:r><w:t>good</w:t></w:r></w:hyperlink>' +
      '<w:r><w:footnoteReference w:id="1"/></w:r></w:p>';
    const footnotes = '<w:footnote w:id="1">' + p('The *note*.') + '</w:footnote>';
    const rels = '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/" TargetMode="External"/>';
    const read = await readDocx(docx({ body: literal + formatted, rels, footnotes }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const paras = read.value.document.blocks.filter((block) => block.kind === 'para');
    expect(paras[0]?.kind === 'para' ? paras[0].md : '').toBe('\\# Chapter \\*door\\* \\`code\\` \\[name\\](target)');
    expect(paras[0]?.kind === 'para' ? paras[0].text : '').toBe('# Chapter *door* `code` [name](target)');
    expect(paras[1]?.kind === 'para' ? paras[1].md : '').toBe('**bold**[good](https://example.com/)[^1]');
    expect(read.value.document.footnotes?.map((note) => [note.label, note.md])).toEqual([['1', 'The \\*note\\*.']]);
  });

  it('flattens text boxes nested in a Word drawing and in VML', async () => {
    const drawingBox =
      '<w:p><w:r><w:drawing><wp:inline><a:graphic><a:graphicData>' +
      '<wps:txbx xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><w:txbxContent><w:p><w:r><w:t>Drawing box</w:t></w:r></w:p></w:txbxContent></wps:txbx>' +
      '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
    const vmlBox =
      '<w:p><w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml"><v:textbox><w:txbxContent><w:p><w:r><w:t>VML box</w:t></w:r></w:p></w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>';
    const read = await readDocx(docx({ body: drawingBox + vmlBox }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const md = read.value.document.blocks.map((block) => (block.kind === 'para' ? block.md : ''));
    expect(md).toEqual(['Drawing box', 'VML box']);
    expect(read.value.dropped.textBoxes).toBe(2);
    expect(read.value.document.losses?.filter((loss) => loss.code === 'text-box')).toHaveLength(2);
  });
});

describe('tracked changes (#279)', () => {
  const body = '<w:p><w:r><w:t xml:space="preserve">The ferry </w:t></w:r><w:ins w:id="1" w:author="A"><w:r><w:t xml:space="preserve">came at noon</w:t></w:r></w:ins><w:del w:id="2" w:author="A"><w:r><w:delText xml:space="preserve">left at dawn</w:delText></w:r></w:del><w:r><w:t xml:space="preserve">.</w:t></w:r></w:p>';

  it('accepts, rejects or keeps, and counts both kinds', async () => {
    const accept = await readDocx(docx({ body }));
    const reject = await readDocx(docx({ body }), { tracked: 'reject' });
    const keep = await readDocx(docx({ body }), { tracked: 'keep' });
    for (const read of [accept, reject, keep]) {
      expect(read.ok).toBe(true);
      if (!read.ok) continue;
      expect(read.value.changes).toMatchObject({ insertions: 1, deletions: 1 });
    }
    expect(accept.ok && accept.value.document.blocks[0]?.kind === 'para' ? accept.value.document.blocks[0].md : '').toBe('The ferry came at noon.');
    expect(reject.ok && reject.value.document.blocks[0]?.kind === 'para' ? reject.value.document.blocks[0].md : '').toBe('The ferry left at dawn.');
    expect(keep.ok && keep.value.document.blocks[0]?.kind === 'para' ? keep.value.document.blocks[0].md : '').toBe('The ferry came at noon.');
    expect(keep.ok ? keep.value.deletions : []).toEqual([{ blockIndex: 0, text: 'left at dawn' }]);
    // The mode's own promise: the deleted text reaches the document's comments, which become the scene's notes.
    expect(keep.ok ? keep.value.document.comments : []).toEqual([{ blockIndex: 0, md: 'left at dawn' }]);
    expect(accept.ok ? accept.value.document.comments : []).toEqual([]);
    expect(reject.ok ? reject.value.document.comments : []).toEqual([]);
  });
});

describe('notes, comments and pictures (#279)', () => {
  it('writes footnotes and endnotes inline with their definitions', async () => {
    const body = '<w:p><w:r><w:t xml:space="preserve">The ferry came</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r><w:r><w:endnoteReference w:id="1"/></w:r></w:p>';
    const footnotes = '<w:footnote w:id="-1"><w:p><w:r><w:t>sep</w:t></w:r></w:p></w:footnote><w:footnote w:id="1">' + p('At noon exactly.') + '</w:footnote>';
    const endnotes = '<w:endnote w:id="1">' + p('See the harbour log.') + '</w:endnote>';
    const read = await readDocx(docx({ body, footnotes, endnotes }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const block = read.value.document.blocks[0];
    expect(block?.kind === 'para' ? block.md : '').toBe('The ferry came[^1][^2]');
    expect(read.value.document.footnotes?.map((note) => [note.label, note.md, note.blockIndex])).toEqual([
      ['1', 'At noon exactly.', 0],
      ['2', 'See the harbour log.', 0],
    ]);
  });

  it('turns a comment into a note with its anchored text, author and date', async () => {
    const body = '<w:p><w:commentRangeStart w:id="1"/><w:r><w:t xml:space="preserve">The ferry came</w:t></w:r><w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r></w:p>';
    const comments = '<w:comment w:id="1" w:author="Mara Vale" w:date="2026-11-01T10:00:00Z">' + p('Check the time.') + '</w:comment>';
    const read = await readDocx(docx({ body, comments }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const note = read.value.document.comments?.[0];
    expect(note?.blockIndex).toBe(0);
    expect(note?.md).toContain('> “The ferry came”');
    expect(note?.md).toContain('Check the time.');
    expect(note?.md).toContain('— Mara Vale, 2026-11-01');
    const off = await readDocx(docx({ body, comments }), { comments: false });
    expect(off.ok && off.value.document.comments).toEqual([]);
  });

  it('brings a PNG in, lists an EMF, refuses an SVG and keeps a safe link only', async () => {
    const drawing = (id: string, alt: string): string => `<w:p><w:r><w:drawing><wp:inline><wp:docPr id="1" descr="${alt}"/><a:graphic><a:graphicData><a:blip r:embed="${id}"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
    const rels =
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/pic.png"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/old.emf"/>' +
      '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/vector.svg"/>' +
      '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="javascript:alert(1)" TargetMode="External"/>' +
      '<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/" TargetMode="External"/>';
    const links = '<w:p><w:hyperlink r:id="rId4"><w:r><w:t>bad</w:t></w:r></w:hyperlink><w:hyperlink r:id="rId5"><w:r><w:t>good</w:t></w:r></w:hyperlink></w:p>';
    const read = await readDocx(docx({ body: drawing('rId1', 'The harbour') + drawing('rId2', 'Old') + drawing('rId3', 'Vector') + links, rels, media: { 'pic.png': PNG } }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const images = read.value.document.blocks.filter((block) => block.kind === 'image');
    expect(images).toHaveLength(1);
    expect(images[0]?.kind === 'image' ? images[0].alt : '').toBe('The harbour');
    expect(read.value.assetData.size).toBe(1);
    expect(read.value.dropped.emf).toBe(1);
    expect(read.value.dropped.svg).toBe(1);
    expect(read.value.dropped.unsafeLinks).toBe(1);
    const last = read.value.document.blocks[read.value.document.blocks.length - 1];
    expect(last?.kind === 'para' ? last.md : '').toBe('bad[good](https://example.com/)');
  });

  it('keeps both pictures of a picture-only paragraph in order with their own alt text', async () => {
    const imageRun = (id: string, alt: string): string =>
      `<w:r><w:drawing><wp:inline><wp:docPr id="${id}" descr="${alt}"/><a:graphic><a:graphicData><a:blip r:embed="rId${id}"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
    const rels =
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/first.png"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/second.png"/>';
    const body = `<w:p>${imageRun('1', 'First picture')}${imageRun('2', 'Second picture')}</w:p>`;
    const read = await readDocx(docx({ body, rels, media: { 'first.png': PNG, 'second.png': PNG } }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const images = read.value.document.blocks.filter((block) => block.kind === 'image');
    expect(images.map((block) => (block.kind === 'image' ? block.alt : ''))).toEqual(['First picture', 'Second picture']);
    const refs = images.map((block) => (block.kind === 'image' ? block.assetRef : ''));
    expect(refs[0]).not.toBe('');
    expect(refs[1]).not.toBe('');
    expect(refs[0]).not.toBe(refs[1]);
    expect(read.value.document.assets?.map((asset) => asset.name)).toEqual(['first.png', 'second.png']);
  });

  it('keeps a grouped drawing’s text boxes and picture placements in document order', async () => {
    const pic = (id: string, alt: string): string =>
      `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${id}" descr="${alt}"/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId${id}"/></pic:blipFill></pic:pic>`;
    const boxed = '<wps:wsp xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:txbx><w:txbxContent><w:p><w:r><w:t>Grouped box</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp>';
    const group = `<wpg:wgp xmlns:wpg="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup"><wpg:cNvGrpSpPr/><wpg:grpSpPr/>${pic('1', 'First grouped')}${boxed}${pic('2', 'Second grouped')}</wpg:wgp>`;
    const body = `<w:p><w:r><w:drawing><wp:inline><a:graphic><a:graphicData>${group}</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
    const rels =
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/first.png"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/second.png"/>';
    const read = await readDocx(docx({ body, rels, media: { 'first.png': PNG, 'second.png': PNG } }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const para = read.value.document.blocks[0];
    expect(para?.kind === 'para' ? para.md : '').toBe('![First grouped](import:docx-image-1)Grouped box![Second grouped](import:docx-image-2)');
  });

  it('keeps every picture shape inside a grouped picture-only drawing', async () => {
    const pic = (id: string, alt: string): string =>
      `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${id}" descr="${alt}"/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId${id}"/></pic:blipFill></pic:pic>`;
    const group = `<wpg:wgp xmlns:wpg="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup"><wpg:cNvGrpSpPr/><wpg:grpSpPr/>${pic('1', 'First grouped')}${pic('2', 'Second grouped')}</wpg:wgp>`;
    const body = `<w:p><w:r><w:drawing><wp:inline><a:graphic><a:graphicData>${group}</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
    const rels =
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/first.png"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/second.png"/>';
    const read = await readDocx(docx({ body, rels, media: { 'first.png': PNG, 'second.png': PNG } }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const images = read.value.document.blocks.filter((block) => block.kind === 'image');
    expect(images.map((block) => (block.kind === 'image' ? block.alt : ''))).toEqual(['First grouped', 'Second grouped']);
    expect(read.value.document.assets?.map((asset) => asset.name)).toEqual(['first.png', 'second.png']);
  });

  it('treats a bracketed picture alt text as a picture-only placement', async () => {
    const body = '<w:p><w:r><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="1" descr="Map [east]"/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
    const rels = '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/map.png"/>';
    const read = await readDocx(docx({ body, rels, media: { 'map.png': PNG } }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.document.blocks.map((block) => block.kind)).toEqual(['image']);
    expect(read.value.document.blocks[0]?.kind === 'image' ? read.value.document.blocks[0].alt : '').toBe('Map [east]');
  });

  it('does not emit a tracked-deleted picture as a live image block in keep mode', async () => {
    const drawing = (id: string, alt: string): string =>
      `<w:r><w:drawing><wp:inline><wp:docPr id="${id}" descr="${alt}"/><a:graphic><a:graphicData><a:blip r:embed="rId${id}"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
    const body = `<w:p><w:del>${drawing('1', 'Deleted picture')}</w:del>${drawing('2', 'Live picture')}</w:p>`;
    const rels =
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/deleted.png"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/live.png"/>';
    const read = await readDocx(docx({ body, rels, media: { 'deleted.png': PNG, 'live.png': PNG } }), { tracked: 'keep' });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const images = read.value.document.blocks.filter((block) => block.kind === 'image');
    expect(images.map((block) => (block.kind === 'image' ? block.alt : ''))).toEqual(['Live picture']);
    expect(read.value.document.comments?.some((note) => note.md.includes('Deleted picture'))).toBe(true);
  });

  it('keeps literal punctuation plain in a heading title and escaped only in its Markdown', async () => {
    const read = await readDocx(docx({ styles: STYLES, body: p('*door* [name](target)', 'Heading1') }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const heading = read.value.document.blocks[0];
    expect(heading?.kind === 'heading' ? heading.text : '').toBe('*door* [name](target)');
    expect(heading?.kind === 'heading' ? heading.md : '').toBe('# \\*door\\* \\[name\\](target)');
  });

  it('keeps a backslash before a generated hyperlink out of the link markup in plain text', async () => {
    const body = '<w:p><w:r><w:t>\\</w:t></w:r><w:hyperlink r:id="rId1"><w:r><w:t>label</w:t></w:r></w:hyperlink></w:p>';
    const rels = '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/" TargetMode="External"/>';
    const read = await readDocx(docx({ body, rels }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const para = read.value.document.blocks[0];
    expect(para?.kind === 'para' ? para.md : '').toBe('\\\\[label](https://example.com/)');
    expect(para?.kind === 'para' ? para.text : '').toBe('\\label');
  });

  it('keeps a balanced parenthesis inside a safe link target out of plain text', async () => {
    const body = '<w:p><w:hyperlink r:id="rId1"><w:r><w:t>label</w:t></w:r></w:hyperlink></w:p>';
    const rels = '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/a(b)" TargetMode="External"/>';
    const read = await readDocx(docx({ body, rels }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const para = read.value.document.blocks[0];
    expect(para?.kind === 'para' ? para.md : '').toBe('[label](https://example.com/a(b))');
    expect(para?.kind === 'para' ? para.text : '').toBe('label');
  });

  it('keeps entity-looking source text literal across Word text fragments', async () => {
    const fragmented = '<w:p><w:r><w:t>&amp;amp</w:t><w:t>;</w:t></w:r></w:p>';
    const read = await readDocx(docx({ body: fragmented }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const para = read.value.document.blocks[0];
    expect(para?.kind === 'para' ? para.md : '').toBe('\\&amp;');
    expect(para?.kind === 'para' ? para.text : '').toBe('&amp;');
  });

  it('keeps strike-looking source text literal across Word text fragments', async () => {
    const fragmented = '<w:p><w:r><w:t>~</w:t><w:t>~deleted~</w:t><w:t>~</w:t></w:r></w:p>';
    const read = await readDocx(docx({ body: fragmented }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const para = read.value.document.blocks[0];
    expect(para?.kind === 'para' ? para.md : '').toBe('\\~\\~deleted\\~\\~');
    expect(para?.kind === 'para' ? para.text : '').toBe('~~deleted~~');
  });

  it('keeps the boundary between paragraphs flattened out of one text box', async () => {
    const textBox = `<w:p><w:r><w:txbxContent>${p('First.')}${p('Second.')}</w:txbxContent></w:r></w:p>`;
    const read = await readDocx(docx({ body: textBox }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const para = read.value.document.blocks[0];
    expect(para?.kind === 'para' ? para.md : '').toBe('First.\n\nSecond.');
  });

  it('flattens grouped text boxes in document order', async () => {
    const box = (text: string): string => `<w:txbxContent>${p(text)}</w:txbxContent>`;
    const drawing = `<w:p><w:r><w:drawing><wp:inline><a:graphic><a:graphicData>${box('First box')}${box('Second box')}</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
    const read = await readDocx(docx({ body: drawing }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const para = read.value.document.blocks.find((block) => block.kind === 'para');
    expect(para?.kind === 'para' ? para.text : '').toBe('First box\n\nSecond box');
  });

  it('flattens a text box nested inside another text box once', async () => {
    const innerBox = `<w:txbxContent>${p('Inner box')}</w:txbxContent>`;
    const outerBox = `<w:txbxContent>${p('Outer box')}<w:p><w:r>${innerBox}</w:r></w:p></w:txbxContent>`;
    const drawing = `<w:p><w:r><w:drawing><wp:inline><a:graphic><a:graphicData>${outerBox}</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
    const read = await readDocx(docx({ body: drawing }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const para = read.value.document.blocks.find((block) => block.kind === 'para');
    expect(para?.kind === 'para' ? para.text : '').toBe('Outer box\n\nInner box');
    expect(read.value.dropped.textBoxes).toBe(2);
  });

  it('imports a picture inside a nested text box once', async () => {
    const inner = '<w:r><w:drawing><wp:inline><wp:docPr id="1" descr="Boxed picture"/><a:graphic><a:graphicData><a:blip r:embed="rId1"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
    const outer = `<w:p><w:r><w:drawing><wp:inline><a:graphic><a:graphicData><w:txbxContent><w:p>${inner}</w:p></w:txbxContent></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
    const rels = '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/boxed.png"/>';
    const read = await readDocx(docx({ body: outer, rels, media: { 'boxed.png': PNG } }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.document.blocks.filter((block) => block.kind === 'image')).toHaveLength(1);
    expect(read.value.document.assets).toHaveLength(1);
  });

  it('reads the core properties, a page break and underline as italics', async () => {
    const body = '<w:p><w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t>underlined</w:t></w:r></w:p>' + p('After the break', undefined, '<w:pageBreakBefore/>');
    const read = await readDocx(docx({ body, core: '<dc:title>The Ninth Wave</dc:title><dc:creator>Mara Vale</dc:creator><dc:language>en</dc:language>' }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.title).toBe('The Ninth Wave');
    expect(read.value.author).toBe('Mara Vale');
    expect(read.value.document.metadata?.language).toBe('en');
    expect(read.value.document.blocks.map((block) => block.kind)).toEqual(['para', 'pagebreak', 'para']);
    expect(read.value.document.blocks[0]?.kind === 'para' ? read.value.document.blocks[0].md : '').toBe('*underlined*');
    expect(read.value.dropped.underline).toBe(1);
    const off = await readDocx(docx({ body }), { underlineAs: 'none' });
    expect(off.ok && off.value.document.blocks[0]?.kind === 'para' ? off.value.document.blocks[0].md : '').toBe('underlined');
  });
});

describe('refusals and batches (#279)', () => {
  it('refuses a zip that is not a Word file, and an empty body', async () => {
    const notWord = await readDocx(rawZip([{ name: 'notes.txt', data: enc('a letter') }]));
    expect(notWord.ok).toBe(false);
    if (notWord.ok) return;
    expect(notWord.error.kind).toBe('not-docx');
    const empty = await readDocx(docx({ body: '' }));
    expect(empty.ok).toBe(false);
    if (empty.ok) return;
    expect(empty.error.kind).toBe('empty');
  });

  it('reads a zip of Word files as one unit per file, with its own picture refs', async () => {
    const one = docx({ styles: STYLES, body: p('One', 'Heading1') + p('The ferry came.') });
    const two = docx({ styles: STYLES, body: p('Two', 'Heading1') + p('The letter arrived.') });
    const batch = await readDocxZip(rawZip([{ name: 'a.docx', data: one }, { name: 'b.docx', data: two }]));
    expect(batch.ok).toBe(true);
    if (!batch.ok) return;
    const units = new Set(batch.value.document.blocks.map((block) => srcOf(block)?.['sourceUnit']));
    expect([...units]).toEqual(['a.docx', 'b.docx']);
    const split = splitImport(batch.value.document);
    expect(split.tree.map((node) => node.title)).toEqual(['One', 'Two']);
  });

  it('names every unreadable member of a batch zip and keeps the readable files', async () => {
    const good = docx({ styles: STYLES, body: p('Kept', 'Heading1') + p('The ferry came.') });
    const notWord = rawZip([{ name: 'notes.txt', data: enc('not a Word file') }]);
    const batch = await readDocxZip(rawZip([
      { name: 'good.docx', data: good },
      { name: 'broken.docx', data: enc('these bytes are not a zip') },
      { name: 'not-word.docx', data: notWord },
    ]));
    expect(batch.ok).toBe(true);
    if (!batch.ok) return;
    expect(batch.value.document.blocks.some((block) => block.kind === 'heading')).toBe(true);
    const skipped = batch.value.document.losses?.filter((loss) => loss.code === 'unsupported').map((loss) => loss.message ?? '') ?? [];
    expect(skipped.some((message) => message.includes('broken.docx'))).toBe(true);
    expect(skipped.some((message) => message.includes('not-word.docx'))).toBe(true);
  });

  it('names a valid empty member as having no importable text', async () => {
    const batch = await readDocxZip(rawZip([
      { name: 'empty.docx', data: docx({ body: '' }) },
      { name: 'filled.docx', data: docx({ body: p('The ferry came.') }) },
    ]));
    expect(batch.ok).toBe(true);
    if (!batch.ok) return;
    expect(batch.value.document.blocks).toHaveLength(1);
    const skipped = batch.value.document.losses?.filter((loss) => loss.code === 'unsupported').map((loss) => loss.message ?? '') ?? [];
    expect(skipped.some((message) => message.includes('empty.docx') && message.includes('no importable text'))).toBe(true);
    expect(skipped.some((message) => message.includes('empty.docx') && message.includes('could not be read'))).toBe(false);
  });

  it('says no batch member contained importable text when every valid member is empty', async () => {
    const batch = await readDocxZip(rawZip([{ name: 'empty.docx', data: docx({ body: '' }) }]));
    expect(batch.ok).toBe(false);
    if (batch.ok) return;
    const message = batch.error.kind === 'empty' ? batch.error.message ?? '' : '';
    expect(message).toContain('contained importable text');
    expect(message).toContain('empty.docx');
    expect(message).not.toContain('could not be read');
  });

  it('names every member when no file in a batch zip can be read', async () => {
    const notWord = rawZip([{ name: 'notes.txt', data: enc('not a Word file') }]);
    const batch = await readDocxZip(rawZip([
      { name: 'broken.docx', data: enc('these bytes are not a zip') },
      { name: 'not-word.docx', data: notWord },
    ]));
    expect(batch.ok).toBe(false);
    if (batch.ok) return;
    expect(batch.error.kind).toBe('empty');
    expect(batch.error.kind === 'empty' ? batch.error.message ?? '' : '').toContain('broken.docx');
    expect(batch.error.kind === 'empty' ? batch.error.message ?? '' : '').toContain('not-word.docx');
  });
});

/** Whether any value in a reader result is a function, which a document name must never turn into. */
function hasFunction(value: unknown): boolean {
  if (typeof value === 'function') return true;
  if (value === null || typeof value !== 'object') return false;
  return Object.values(value).some(hasFunction);
}

describe('document names that match Object.prototype members (#279)', () => {
  const HOSTILE = ['constructor', 'hasOwnProperty', 'valueOf', 'toString', '__proto__'];

  it('leaves an alignment named like a prototype member left-aligned and a style alignment unset', async () => {
    for (const name of HOSTILE) {
      const body = `<w:p><w:pPr><w:jc w:val="${name}"/></w:pPr><w:r><w:t>Aligned</w:t></w:r></w:p>`;
      const read = await readDocx(docx({ body }));
      expect(read.ok).toBe(true);
      if (!read.ok) continue;
      expect(read.value.document.blocks[0]?.kind === 'para' ? read.value.document.blocks[0].src?.align : undefined).toBe('left');
      expect(hasFunction(read.value.document.blocks)).toBe(false);

      const styles = `<w:style w:styleId="Odd"><w:name w:val="Odd"/><w:pPr><w:jc w:val="${name}"/></w:pPr></w:style>`;
      const styled = await readDocx(docx({ styles, body: p('Styled', 'Odd') }));
      expect(styled.ok).toBe(true);
      if (!styled.ok) continue;
      expect(srcOf(styled.value.document.blocks[0])?.['align']).toBeUndefined();
      expect(hasFunction(styled.value.document.blocks)).toBe(false);
    }
  });

  it('ignores a run child named like a prototype member', async () => {
    for (const name of HOSTILE) {
      const body = `<w:p><w:r><w:t>Before </w:t><w:${name}>ignored</w:${name}><w:t>after.</w:t></w:r></w:p>`;
      const read = await readDocx(docx({ body }));
      expect(read.ok).toBe(true);
      if (!read.ok) continue;
      expect(read.value.document.blocks[0]?.kind === 'para' ? read.value.document.blocks[0].text : '').toBe('Before after.');
      expect(hasFunction(read.value.document.blocks)).toBe(false);
    }
  });
});

describe('review mode (#439)', () => {
  const ins = (id: string, author: string, date: string, inner: string): string => `<w:ins w:id="${id}" w:author="${author}" w:date="${date}">${inner}</w:ins>`;
  const del = (id: string, author: string, date: string, inner: string): string => `<w:del w:id="${id}" w:author="${author}" w:date="${date}">${inner}</w:del>`;
  const run = (text: string): string => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const delRun = (text: string): string => `<w:r><w:delText xml:space="preserve">${text}</w:delText></w:r>`;
  const mdOf = (blocks: readonly { kind: string; md?: string }[], index: number): string => {
    const block = blocks[index];
    return block !== undefined && block.kind === 'para' ? (block.md ?? '') : '';
  };
  const redline =
    '<w:p>' + run('The ferry ') + ins('1', 'Mara Vale', '2026-11-01T10:00:00Z', run('came at noon')) + del('2', 'Mara Vale', '2026-11-02T09:00:00Z', delRun('left at dawn')) + run('.') + '</w:p>';

  it('reads the accepted text as the document and hands the rejected text back beside it', async () => {
    const read = await readDocx(docx({ body: redline }), { tracked: 'review' });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(mdOf(read.value.document.blocks, 0)).toBe('The ferry came at noon.');
    const review = read.value.review;
    expect(review).toBeDefined();
    if (review === undefined) return;
    expect(mdOf(review.rejected.blocks, 0)).toBe('The ferry left at dawn.');
    expect(review.changes).toEqual([
      { blockIndex: 0, change: { kind: 'insert', text: 'came at noon', author: 'Mara Vale', date: '2026-11-01T10:00:00Z' } },
      { blockIndex: 0, change: { kind: 'delete', text: 'left at dawn', author: 'Mara Vale', date: '2026-11-02T09:00:00Z' } },
    ]);
    expect(read.value.changes).toMatchObject({ insertions: 1, deletions: 1 });
    // The document itself stays the accepted text: nothing of the review is written into it as a note or a deletion list.
    expect(read.value.deletions).toEqual([]);
    expect(read.value.document.comments).toEqual([]);
  });

  it('hands a review back only in review mode', async () => {
    for (const tracked of ['accept', 'reject', 'keep'] as const) {
      const read = await readDocx(docx({ body: redline }), { tracked });
      expect(read.ok).toBe(true);
      expect(read.ok ? read.value.review : 'refused').toBeUndefined();
    }
  });

  it('keeps a comment as a note and remembers it as a review comment on its passage', async () => {
    const body = '<w:p><w:commentRangeStart w:id="1"/>' + run('The ferry came') + '<w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r></w:p>';
    const comments = '<w:comment w:id="1" w:author="Mara Vale" w:date="2026-11-01T10:00:00Z">' + p('Check the time.') + '</w:comment>';
    const read = await readDocx(docx({ body, comments }), { tracked: 'review' });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.review?.comments).toEqual([
      { blockIndex: 0, comment: { text: 'Check the time.', anchor: 'The ferry came', author: 'Mara Vale', date: '2026-11-01T10:00:00Z' } },
    ]);
    // The note the other modes write is still written, so the writer reads the comment in the scene's notes as well.
    expect(read.value.document.comments?.[0]?.md).toContain('Check the time.');
    expect(read.value.document.comments?.[0]?.md).toContain('The ferry came');
  });

  it('leaves a picture inside a tracked change out of both walks, so the two texts differ in words only', async () => {
    const drawing = (id: string, alt: string): string =>
      `<w:r><w:drawing><wp:inline><wp:docPr id="${id}" descr="${alt}"/><a:graphic><a:graphicData><a:blip r:embed="rId${id}"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
    const body = '<w:p>' + ins('1', 'A', '2026-11-01T10:00:00Z', drawing('1', 'Inserted picture')) + del('2', 'A', '2026-11-01T10:00:00Z', drawing('2', 'Deleted picture')) + drawing('3', 'Kept picture') + '</w:p>';
    const rels =
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/inserted.png"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/deleted.png"/>' +
      '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/kept.png"/>';
    const read = await readDocx(docx({ body, rels, media: { 'inserted.png': PNG, 'deleted.png': PNG, 'kept.png': PNG } }), { tracked: 'review' });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const review = read.value.review;
    expect(review).toBeDefined();
    if (review === undefined) return;
    const pictures = (blocks: readonly { kind: string; assetRef?: string; alt?: string }[]): [string, string][] =>
      blocks.filter((block) => block.kind === 'image').map((block) => [block.assetRef ?? '', block.alt ?? '']);
    // Both walks hold the same picture under the same ref, so the pair a review is derived from differs in words only.
    expect(pictures(read.value.document.blocks)).toEqual(pictures(review.rejected.blocks));
    expect(pictures(read.value.document.blocks).map(([, alt]) => alt)).toEqual(['Kept picture']);
    // A change with no words in it is not a suggestion, and the walk the import stores says what it left out, once each.
    expect(review.changes).toEqual([]);
    expect(read.value.document.losses?.filter((loss) => loss.code === 'tracked-change')).toHaveLength(2);
  });

  it('numbers the notes of both walks alike when a change carries a note reference', async () => {
    const body =
      '<w:p>' + run('The ferry ') + ins('1', 'A', '2026-11-01T10:00:00Z', run('came') + '<w:r><w:footnoteReference w:id="1"/></w:r>') + '</w:p>' +
      '<w:p>' + run('Later') + '<w:r><w:footnoteReference w:id="2"/></w:r></w:p>';
    const footnotes =
      '<w:footnote w:id="-1"><w:p><w:r><w:t>sep</w:t></w:r></w:p></w:footnote><w:footnote w:id="1">' + p('At noon exactly.') + '</w:footnote><w:footnote w:id="2">' + p('The harbour log.') + '</w:footnote>';
    const read = await readDocx(docx({ body, footnotes }), { tracked: 'review' });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const review = read.value.review;
    expect(review).toBeDefined();
    if (review === undefined) return;
    expect(mdOf(read.value.document.blocks, 0)).toBe('The ferry came[^1]');
    expect(mdOf(read.value.document.blocks, 1)).toBe('Later[^2]');
    // The rejected text holds neither the inserted words nor their note, and the note after them keeps its number.
    expect(mdOf(review.rejected.blocks, 0)).toBe('The ferry');
    expect(mdOf(review.rejected.blocks, 1)).toBe('Later[^2]');
    expect(read.value.document.footnotes?.map((note) => note.label)).toEqual(['1', '2']);
    expect(review.rejected.footnotes?.map((note) => note.label)).toEqual(['2']);
    expect(review.changes.map((entry) => entry.change)).toEqual([{ kind: 'insert', text: 'came[^1]', author: 'A', date: '2026-11-01T10:00:00Z' }]);
  });

  it('reads a batch zip in review mode, keying the changes to the merged document', async () => {
    const one = docx({ body: redline });
    const read = await readDocxZip(rawZip([{ name: 'one.docx', data: one }, { name: 'two.docx', data: one }]), { tracked: 'review' });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const review = read.value.review;
    expect(review).toBeDefined();
    if (review === undefined) return;
    expect(read.value.document.blocks).toHaveLength(2);
    expect(review.rejected.blocks).toHaveLength(2);
    expect(review.changes.map((entry) => [entry.blockIndex, entry.change.kind])).toEqual([
      [0, 'insert'],
      [0, 'delete'],
      [1, 'insert'],
      [1, 'delete'],
    ]);
    expect(mdOf(review.rejected.blocks, 1)).toBe('The ferry left at dawn.');
  });

  it('lines the two walks up block by block, and keys a deleted paragraph to the block only the rejected walk holds', async () => {
    const body =
      p('Chapter One', 'Heading1') + p('Alpha.') +
      '<w:p>' + del('1', 'Mara Vale', '2026-11-01T10:00:00Z', delRun('Beta.')) + '</w:p>' +
      '<w:p>' + ins('2', 'Mara Vale', '2026-11-01T10:00:00Z', run('Gamma.')) + '</w:p>' +
      p('Chapter Two', 'Heading1') + '<w:p>' + run('Delta ') + ins('3', 'Mara Vale', '2026-11-01T10:00:00Z', run('arrived')) + run('.') + '</w:p>';
    const bytes = docx({ styles: STYLES, body });
    const read = await readDocx(bytes, { tracked: 'review' });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const review = read.value.review;
    expect(review).toBeDefined();
    if (review === undefined) return;
    const mds = (blocks: readonly { kind: string; md?: string }[]): string[] => blocks.map((block) => block.md ?? '');
    // The paragraph the reviewer deleted stands in the rejected text only; the one they inserted stands in the accepted text only.
    expect(mds(read.value.document.blocks)).toEqual(['# Chapter One', 'Alpha.', 'Gamma.', '# Chapter Two', 'Delta arrived.']);
    expect(mds(review.rejected.blocks)).toEqual(['# Chapter One', 'Alpha.', 'Beta.', '# Chapter Two', 'Delta .']);
    expect(review.alignment).toEqual({ acceptedOfRejected: [0, 1, -1, 3, 4], rejectedOfAccepted: [0, 1, -1, 3, 4] });
    expect(review.changes).toEqual([
      { rejectedBlockIndex: 2, change: { kind: 'delete', text: 'Beta.', author: 'Mara Vale', date: '2026-11-01T10:00:00Z' } },
      { blockIndex: 2, change: { kind: 'insert', text: 'Gamma.', author: 'Mara Vale', date: '2026-11-01T10:00:00Z' } },
      { blockIndex: 4, change: { kind: 'insert', text: 'arrived', author: 'Mara Vale', date: '2026-11-01T10:00:00Z' } },
    ]);
    // Review mode stores what accept mode stores.
    const accept = await readDocx(bytes, { tracked: 'accept' });
    expect(read.value.document).toEqual(accept.ok ? accept.value.document : undefined);
  });

  it('remembers the passage a comment was anchored to as it stands in the block’s Markdown', async () => {
    const bold = '<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">ferry</w:t></w:r>';
    const body = p('The harbour was quiet.') + '<w:p><w:commentRangeStart w:id="1"/>' + run('The ') + bold + run(' came at noon.') + '<w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r></w:p>';
    const comments = '<w:comment w:id="1" w:author="Mara Vale" w:date="2026-11-01T10:00:00Z">' + p('Check the time.') + '</w:comment>';
    const bytes = docx({ body, comments });
    const read = await readDocx(bytes, { tracked: 'review' });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(mdOf(read.value.document.blocks, 1)).toBe('The **ferry** came at noon.');
    // The anchor is the passage as the body holds it, so the review can place the comment on it.
    expect(read.value.review?.comments).toEqual([
      { blockIndex: 1, comment: { text: 'Check the time.', anchor: 'The **ferry** came at noon.', author: 'Mara Vale', date: '2026-11-01T10:00:00Z' } },
    ]);
    // The note the import stores is the same in review mode as in accept mode.
    const accept = await readDocx(bytes, { tracked: 'accept' });
    expect(read.value.document.comments).toEqual(accept.ok ? accept.value.document.comments : undefined);
  });

  it('offsets a batch zip’s rejected notes to the rejected document, and lines its two walks up across the files', async () => {
    const one = docx({ body: p('Alpha.') + '<w:p>' + del('1', 'A', '2026-11-01T10:00:00Z', delRun('Beta.')) + '</w:p>' + p('Gamma.') + p('Delta.') });
    const two = docx({
      body: p('One') + '<w:p>' + run('Two ') + ins('2', 'A', '2026-11-01T10:00:00Z', run('and a half ')) + run('later') + '</w:p>' + '<w:p>' + run('Note here') + '<w:r><w:footnoteReference w:id="1"/></w:r></w:p>',
      footnotes: '<w:footnote w:id="-1"><w:p><w:r><w:t>sep</w:t></w:r></w:p></w:footnote><w:footnote w:id="1">' + p('The harbour log.') + '</w:footnote>',
    });
    const read = await readDocxZip(rawZip([{ name: 'one.docx', data: one }, { name: 'two.docx', data: two }]), { tracked: 'review' });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const review = read.value.review;
    expect(review).toBeDefined();
    if (review === undefined) return;
    // The first file's deleted paragraph makes the rejected document one block longer than the accepted one, so the second file's note sits one block further on.
    expect(read.value.document.blocks).toHaveLength(6);
    expect(review.rejected.blocks).toHaveLength(7);
    expect(read.value.document.footnotes?.map((note) => note.blockIndex)).toEqual([5]);
    expect(review.rejected.footnotes?.map((note) => note.blockIndex)).toEqual([6]);
    expect(mdOf(review.rejected.blocks, 6)).toBe('Note here[^1]');
    expect(review.alignment).toEqual({ acceptedOfRejected: [0, -1, 1, 2, 3, 4, 5], rejectedOfAccepted: [0, 2, 3, 4, 5, 6] });
    expect(review.changes.map((entry) => [entry.blockIndex, entry.rejectedBlockIndex, entry.change.kind])).toEqual([
      [undefined, 1, 'delete'],
      [4, undefined, 'insert'],
    ]);
  });

  it('keeps a discarded run out of the anchor and the note of a comment that spans it', async () => {
    const body =
      '<w:p><w:commentRangeStart w:id="1"/>' + run('The ferry ') +
      del('1', 'Mara Vale', '2026-11-01T10:00:00Z', delRun('left at dawn ')) +
      run('came at noon.') + '<w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r></w:p>' +
      '<w:p><w:commentRangeStart w:id="2"/>' + run('The letter ') +
      ins('2', 'Mara Vale', '2026-11-02T09:00:00Z', run('never ')) +
      run('arrived.') + '<w:commentRangeEnd w:id="2"/><w:r><w:commentReference w:id="2"/></w:r></w:p>';
    const comments =
      '<w:comment w:id="1" w:author="Mara Vale" w:date="2026-11-01T10:00:00Z">' + p('Check the time.') + '</w:comment>' +
      '<w:comment w:id="2" w:author="Mara Vale" w:date="2026-11-02T09:00:00Z">' + p('Which day?') + '</w:comment>';
    const bytes = docx({ body, comments });
    const read = await readDocx(bytes, { tracked: 'review' });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    // The accepted text never held the deleted words, so neither the review comment's anchor nor the scene's note may.
    expect(mdOf(read.value.document.blocks, 0)).toBe('The ferry came at noon.');
    expect(read.value.review?.comments[0]).toEqual({
      blockIndex: 0, comment: { text: 'Check the time.', anchor: 'The ferry came at noon.', author: 'Mara Vale', date: '2026-11-01T10:00:00Z' },
    });
    expect(read.value.document.comments?.[0]?.md).toContain('> “The ferry came at noon.”');
    expect(read.value.document.comments?.[0]?.md).not.toContain('left at dawn');
    // The anchor is a passage of the accepted block, so the export finds the comment again.
    expect(mdOf(read.value.document.blocks, 0)).toContain(read.value.review?.comments[0]?.comment.anchor ?? 'no anchor');
    // The rejected walk holds the deleted words as live text, so its own note quotes them.
    expect(read.value.review?.rejected.comments?.[0]?.md).toContain('> “The ferry left at dawn came at noon.”');
    // The rejected text never held the inserted words, so the note the rejected walk writes does not quote them either.
    expect(mdOf(read.value.review?.rejected.blocks ?? [], 1)).toBe('The letter arrived.');
    expect(read.value.review?.comments[1]).toEqual({
      blockIndex: 1, comment: { text: 'Which day?', anchor: 'The letter never arrived.', author: 'Mara Vale', date: '2026-11-02T09:00:00Z' },
    });
    expect(read.value.review?.rejected.comments?.[1]?.md).toContain('> “The letter arrived.”');
    expect(read.value.review?.rejected.comments?.[1]?.md).not.toContain('never');
    // Review mode stores what accept mode stores.
    const accept = await readDocx(bytes, { tracked: 'accept' });
    expect(read.value.document.comments).toEqual(accept.ok ? accept.value.document.comments : undefined);
  });

  it('keeps a deleted page break out of the accepted document, so it cannot split the manuscript', async () => {
    const body =
      p('The ferry came at noon.') +
      '<w:p>' + run('The letter ') + del('1', 'Mara Vale', '2026-11-01T10:00:00Z', delRun('never ') + '<w:r><w:br w:type="page"/></w:r>') + run('arrived.') + '</w:p>';
    const bytes = docx({ body });
    const read = await readDocx(bytes, { tracked: 'review' });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    // The deleted break never stood in the accepted text, so it must not split the imported manuscript.
    expect(read.value.document.blocks.map((block) => block.kind)).toEqual(['para', 'para']);
    // Review mode stores what accept mode stores.
    const accept = await readDocx(bytes, { tracked: 'accept' });
    expect(read.value.document).toEqual(accept.ok ? accept.value.document : undefined);
    // The rejected walk holds the break the reviewer deleted, so it stands there and the change is still recorded.
    expect(read.value.review?.rejected.blocks.map((block) => block.kind)).toEqual(['para', 'pagebreak', 'para']);
    expect(read.value.review?.changes.map((entry) => entry.change)).toEqual([
      { kind: 'delete', text: 'never ', author: 'Mara Vale', date: '2026-11-01T10:00:00Z' },
    ]);
  });

  it('keeps the size of a deleted run out of the relative size of the paragraph that held it', async () => {
    const sized = (text: string): string => `<w:r><w:rPr><w:sz w:val="24"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
    const body =
      '<w:p>' + sized('The ferry came at noon.') + '</w:p>' +
      '<w:p>' + sized('The letter ') + del('1', 'Mara Vale', '2026-11-01T10:00:00Z', '<w:r><w:rPr><w:sz w:val="96"/></w:rPr><w:delText xml:space="preserve">never </w:delText></w:r>') + run('arrived.') + '</w:p>';
    const bytes = docx({ body });
    const read = await readDocx(bytes, { tracked: 'review' });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    // The deleted run is not the paragraph's own text, so its size is not the paragraph's own size.
    expect(srcOf(read.value.document.blocks[1])?.['fontSizeRel']).toBeUndefined();
    // Review mode stores what accept mode stores.
    const accept = await readDocx(bytes, { tracked: 'accept' });
    expect(read.value.document).toEqual(accept.ok ? accept.value.document : undefined);
    // The rejected walk holds the big run as live text, so the paragraph's relative size stands there.
    expect(srcOf(read.value.review?.rejected.blocks[1])?.['fontSizeRel']).toBe(4);
  });

  it('keeps a whitespace-only change, so the two texts still differ by it', async () => {
    const body =
      '<w:p>' + run('ice') + ins('1', 'Mara Vale', '2026-11-01T10:00:00Z', run(' ')) + run('cream') + '</w:p>' +
      '<w:p>' + run('salt') + del('2', 'Mara Vale', '2026-11-02T09:00:00Z', delRun(' ')) + run('water') + '</w:p>';
    const read = await readDocx(docx({ body }), { tracked: 'review' });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const review = read.value.review;
    expect(review).toBeDefined();
    if (review === undefined) return;
    expect(mdOf(read.value.document.blocks, 0)).toBe('ice cream');
    expect(mdOf(review.rejected.blocks, 0)).toBe('icecream');
    expect(mdOf(read.value.document.blocks, 1)).toBe('saltwater');
    expect(mdOf(review.rejected.blocks, 1)).toBe('salt water');
    // A space is a fragment the two texts differ by, so it is a change a reader can put back or take out.
    expect(review.changes).toEqual([
      { blockIndex: 0, change: { kind: 'insert', text: ' ', author: 'Mara Vale', date: '2026-11-01T10:00:00Z' } },
      { blockIndex: 1, change: { kind: 'delete', text: ' ', author: 'Mara Vale', date: '2026-11-02T09:00:00Z' } },
    ]);
    expect(review.alignment).toEqual({ acceptedOfRejected: [0, 1], rejectedOfAccepted: [0, 1] });
  });
});

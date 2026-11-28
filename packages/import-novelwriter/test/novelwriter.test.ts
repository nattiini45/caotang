import { describe, expect, it } from 'vitest';

import { openFolder } from '@caotang/import-read/zip';

import { readNovelWriter, type NovelWriterResult } from '../src/index.js';

const textBytes = (text: string): Uint8Array => new TextEncoder().encode(text);

function archiveOf(files: Record<string, string>) {
  const opened = openFolder(Object.entries(files).map(([path, text]) => ({ path, size: textBytes(text).length, read: async () => textBytes(text) })));
  if (!opened.ok) throw new Error(opened.error.message);
  return opened.value;
}

const PROJECT = `<?xml version="1.0" encoding="utf-8"?>
<novelWriterXML fileVersion="1.5">
<project id="p"><name>Sample Project</name><author>Jane Smith</author></project>
<settings><status><entry key="s000001">Draft</entry></status><importance><entry key="i000001">Major</entry></importance></settings>
<content>
<item handle="rNovel" parent="None" root="rNovel" order="0" type="ROOT" class="NOVEL"><meta/><name>Novel</name></item>
<item handle="dChapter" parent="rNovel" root="rNovel" order="1" type="FILE" class="NOVEL" layout="DOCUMENT"><meta heading="H2"/><name status="s000001" import="i000001">Chapter One File</name></item>
<item handle="rChars" parent="None" root="rChars" order="2" type="ROOT" class="CHARACTER"><meta/><name>Characters</name></item>
<item handle="dMara" parent="rChars" root="rChars" order="3" type="FILE" class="CHARACTER" layout="NOTE"><meta heading="H1"/><name>Mara note</name></item>
<item handle="rWorld" parent="None" root="rWorld" order="4" type="ROOT" class="WORLD"><meta/><name>Locations</name></item>
<item handle="dHarbour" parent="rWorld" root="rWorld" order="5" type="FILE" class="WORLD" layout="NOTE"><meta heading="H1"/><name>Harbour note</name></item>
<item handle="rPlot" parent="None" root="rPlot" order="6" type="ROOT" class="PLOT"><meta/><name>Plots</name></item>
<item handle="dPlot" parent="rPlot" root="rPlot" order="7" type="FILE" class="PLOT" layout="NOTE"><meta heading="H1"/><name>Main plot</name></item>
<item handle="rTrash" parent="None" root="rTrash" order="8" type="ROOT" class="TRASH"><meta/><name>Trash</name></item>
<item handle="dTrash" parent="rTrash" root="rTrash" order="9" type="FILE" class="TRASH" layout="NOTE"><meta heading="H1"/><name>Old note</name></item>
</content>
</novelWriterXML>`;

const CHAPTER = `%%~ class: NOVEL
## Chapter One

%Synopsis: The opening chapter.

### Arrival

@pov: Mara
@char: Mara, Missing
@location: Harbour

% Remember the tide.

Mara arrives. [b]Bold[/b] and [i]italic[/i] and [u]underlined[/u].

#### A section

More text.
`;

const MARA = `%%~ class: CHARACTER
# Character: Mara Vale

@tag: Mara | Mara Vale

%Short: A careful smuggler.

Mara's full notes.
`;

const HARBOUR = `# Location: Old Harbour

@tag: Harbour

Foggy stone.
`;

const PLOT = `# Plot: Main

@tag: Main

The plot notes.
`;

async function read(files: Record<string, string>): Promise<NovelWriterResult> {
  return readNovelWriter(archiveOf(files));
}

const fixture = (): Record<string, string> => ({
  'nwProject.nwx': PROJECT,
  'content/dChapter.nwd': CHAPTER,
  'content/dMara.nwd': MARA,
  'content/dHarbour.nwd': HARBOUR,
  'content/dPlot.nwd': PLOT,
  'content/dTrash.nwd': '# Old\n\n@tag: Old\n\nOld text.',
});

describe('readNovelWriter', () => {
  it('reads structure, synopses, scene references and note tags', async () => {
    const result = await read(fixture());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const scene = result.value.parts[0]?.chapters[0]?.scenes[0];
    expect(result.value.project).toMatchObject({ name: 'Sample Project', author: 'Jane Smith' });
    expect(result.value.parts[0]?.chapters[0]).toMatchObject({ title: 'Chapter One', synopsis: 'The opening chapter.' });
    expect(scene).toMatchObject({
      title: 'Arrival',
      status: 'Draft',
      label: 'Major',
      pov: 'Mara Vale',
      locations: ['Harbour'],
    });
    expect(scene?.expectedPresent).toEqual(['Mara Vale']);
    expect(scene?.notes.join('\n')).toContain('Remember the tide');
    expect(scene?.body).toContain('**Bold**');
    expect(scene?.body).toContain('_italic_');
    expect(scene?.body).toContain('underlined');
    expect(scene?.body).toContain('#### A section');
    expect(result.value.losses.some((loss) => loss.subject === 'unresolved-reference' && loss.value === 'Missing')).toBe(true);
    expect(result.value.losses.some((loss) => loss.subject === 'shortcode' && loss.value === 'u')).toBe(true);

    const mara = result.value.codex.find((row) => row.name === 'Mara Vale');
    expect(mara).toMatchObject({ type: 'character', aliases: ['Mara'], description: 'A careful smuggler.' });
    expect(mara?.page.body).toContain("Mara's full notes.");
    expect(result.value.codex.find((row) => row.name === 'Harbour')?.type).toBe('location');
    expect(result.value.research.some((doc) => doc.title === 'Main plot')).toBe(true);
    expect(result.value.skipped.some((doc) => doc.title === 'Old note' && doc.reason === 'trash')).toBe(true);
    expect(result.value.skipped[0]?.body).toContain('Old text.');
  });


  it('reads alternative headings, footnotes and formatting aids without silent drops', async () => {
    const project = PROJECT.replace('## Chapter One', '##! Chapter One');
    const chapter = CHAPTER.replace('### Arrival', '###! Arrival').replace('Mara arrives. [b]Bold[/b] and [i]italic[/i] and [u]underlined[/u].', '>> Centred <<\nA note[br] with a break[footnote:fn1].\n\n%Footnote.fn1: The footnote text.\n\n%~ Ignored completely.\n\n@plot: Main\n\n[vspace:2]');
    const result = await read({ ...fixture(), 'nwProject.nwx': project, 'content/dChapter.nwd': chapter });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const scene = result.value.parts[0]?.chapters[0]?.scenes[0];
    expect(scene?.title).toBe('Arrival');
    expect(scene?.body).toContain('Centred\nA note  \n with a break[^fn1].');
    expect(scene?.body).toContain('[^fn1]: The footnote text.');
    expect(scene?.body).not.toContain('Ignored completely');
    expect(scene?.notes.join('\n')).toContain('plot: Main');
    expect(result.value.losses.some((loss) => loss.subject === 'alignment')).toBe(true);
    expect(result.value.losses.some((loss) => loss.subject === 'ignored-text')).toBe(true);
    expect(result.value.losses.some((loss) => loss.subject === 'reference-notes' && loss.value === 'plot')).toBe(true);
    expect(result.value.losses.some((loss) => loss.subject === 'shortcode' && loss.value === 'layout')).toBe(true);
  });

  it('inherits a missing item class from its root and keeps novel notes out of the manuscript', async () => {
    const inherited = PROJECT.replace('type="FILE" class="NOVEL" layout="DOCUMENT"', 'type="FILE" layout="DOCUMENT"');
    const inheritedResult = await read({ ...fixture(), 'nwProject.nwx': inherited });
    expect(inheritedResult.ok).toBe(true);
    if (inheritedResult.ok) expect(inheritedResult.value.parts[0]?.chapters[0]?.scenes[0]?.title).toBe('Arrival');

    const noteLayout = PROJECT.replace('type="FILE" class="NOVEL" layout="DOCUMENT"', 'type="FILE" class="NOVEL" layout="NOTE"');
    const noteResult = await read({ ...fixture(), 'nwProject.nwx': noteLayout });
    expect(noteResult.ok).toBe(true);
    if (!noteResult.ok) return;
    expect(noteResult.value.parts.every((part) => part.chapters.every((chapter) => chapter.scenes.length === 0))).toBe(true);
    expect(noteResult.value.research.some((doc) => doc.title === 'Chapter One File')).toBe(true);
  });

  it('keeps extra point-of-view references and story tags in notes with losses', async () => {
    const chapter = CHAPTER.replace('@pov: Mara', '@pov: Mara, Mara\n@tag: Arrival');
    const result = await read({ ...fixture(), 'content/dChapter.nwd': chapter });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const scene = result.value.parts[0]?.chapters[0]?.scenes[0];
    expect(scene?.pov).toBe('Mara Vale');
    expect(scene?.notes.join('\n')).toContain('pov: Mara');
    expect(scene?.notes.join('\n')).toContain('tag: Arrival');
    expect(result.value.losses.some((loss) => loss.subject === 'reference-notes' && loss.value === 'pov')).toBe(true);
    expect(result.value.losses.some((loss) => loss.subject === 'reference-notes' && loss.value === 'tag')).toBe(true);
  });

  it('reads more than one tagged note in one document', async () => {
    const both = '# Character: Mara Vale\n\n@tag: Mara | Mara Vale\n\nMara.\n\n# Character: Io\n\n@tag: Io\n\n%Short: A pilot.\n\nIo.';
    const result = await read({ ...fixture(), 'content/dMara.nwd': both });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.codex.map((row) => row.name)).toEqual(expect.arrayContaining(['Mara Vale', 'Io']));
    expect(result.value.codex.find((row) => row.name === 'Io')).toMatchObject({ description: 'A pilot.', type: 'character' });
  });

  it('reads a project inside one top-level zip folder and an md-era document', async () => {
    const files = Object.fromEntries(Object.entries(fixture()).map(([path, text]) => [`wrapped/${path.replace('content/dChapter.nwd', 'content/dChapter.md')}`, text]));
    const result = await read(files);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.parts[0]?.chapters[0]?.scenes[0]?.title).toBe('Arrival');
  });

  it('uses the first status and importance labels when a document omits both keys', async () => {
    const project = PROJECT.replace(' status="s000001" import="i000001"', '');
    const result = await read({ ...fixture(), 'nwProject.nwx': project });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.parts[0]?.chapters[0]?.scenes[0]).toMatchObject({ status: 'Draft', label: 'Major' });
  });

  it('refuses a project file whose format version is not novelWriter 1.x', async () => {
    const result = await read({ ...fixture(), 'nwProject.nwx': PROJECT.replace('fileVersion="1.5"', 'fileVersion="2.0"') });
    expect(result).toMatchObject({ ok: false, error: { kind: 'bad-xml' } });
  });

  it('refuses a folder without a novelWriter project file', async () => {
    const result = await read({ 'content/a.nwd': 'text' });
    expect(result).toMatchObject({ ok: false, error: { kind: 'not-novelwriter' } });
  });
});

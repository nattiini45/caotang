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
<item handle="0000000000001" parent="None" root="0000000000001" order="0" type="ROOT" class="NOVEL"><meta/><name>Novel</name></item>
<item handle="0000000000002" parent="0000000000001" root="0000000000001" order="1" type="FILE" class="NOVEL" layout="DOCUMENT"><meta heading="H2"/><name status="s000001" import="i000001">Chapter One File</name></item>
<item handle="0000000000003" parent="None" root="0000000000003" order="2" type="ROOT" class="CHARACTER"><meta/><name>Characters</name></item>
<item handle="0000000000004" parent="0000000000003" root="0000000000003" order="3" type="FILE" class="CHARACTER" layout="NOTE"><meta heading="H1"/><name>Mara note</name></item>
<item handle="0000000000005" parent="None" root="0000000000005" order="4" type="ROOT" class="WORLD"><meta/><name>Locations</name></item>
<item handle="0000000000006" parent="0000000000005" root="0000000000005" order="5" type="FILE" class="WORLD" layout="NOTE"><meta heading="H1"/><name>Harbour note</name></item>
<item handle="0000000000007" parent="None" root="0000000000007" order="6" type="ROOT" class="PLOT"><meta/><name>Plots</name></item>
<item handle="0000000000008" parent="0000000000007" root="0000000000007" order="7" type="FILE" class="PLOT" layout="NOTE"><meta heading="H1"/><name>Main plot</name></item>
<item handle="0000000000009" parent="None" root="0000000000009" order="8" type="ROOT" class="TRASH"><meta/><name>Trash</name></item>
<item handle="000000000000a" parent="0000000000009" root="0000000000009" order="9" type="FILE" class="TRASH" layout="NOTE"><meta heading="H1"/><name>Old note</name></item>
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
  'content/0000000000002.nwd': CHAPTER,
  'content/0000000000004.nwd': MARA,
  'content/0000000000006.nwd': HARBOUR,
  'content/0000000000008.nwd': PLOT,
  'content/000000000000a.nwd': '# Old\n\n@tag: Old\n\nOld text.',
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


  it('starts a headingless manuscript file in its own chapter', async () => {
    const project = PROJECT.replace('<item handle="0000000000003"', '<item handle="000000000000b" parent="0000000000001" root="0000000000001" order="9" type="FILE" class="NOVEL" layout="DOCUMENT"><name>Second file</name></item>\n<item handle="0000000000003"');
    const result = await read({ ...fixture(), 'nwProject.nwx': project, 'content/000000000000b.nwd': 'Unheaded prose.' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const chapters = result.value.parts[0]?.chapters ?? [];
    expect(chapters.find((chapter) => chapter.title === 'Second file')?.scenes[0]?.body).toContain('Unheaded prose.');
    expect(chapters.find((chapter) => chapter.title === 'Chapter One')?.scenes.some((scene) => scene.body.includes('Unheaded prose.'))).toBe(false);
  });

  it('keeps a chapter open when its scenes are split into following documents', async () => {
    const project = PROJECT.replace('<item handle="0000000000003"', '<item handle="000000000000b" parent="0000000000001" root="0000000000001" order="9" type="FILE" class="NOVEL" layout="DOCUMENT"><name>Arrival scene</name></item>\n<item handle="0000000000003"');
    const result = await read({
      ...fixture(),
      'nwProject.nwx': project,
      'content/0000000000002.nwd': '## Chapter One\n\n%Synopsis: The opening chapter.',
      'content/000000000000b.nwd': '### Arrival\n\nMara arrives.',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const chapters = result.value.parts[0]?.chapters ?? [];
    expect(chapters).toHaveLength(1);
    expect(chapters[0]).toMatchObject({ title: 'Chapter One', synopsis: 'The opening chapter.' });
    expect(chapters[0]?.scenes).toHaveLength(1);
    expect(chapters[0]?.scenes[0]).toMatchObject({ title: 'Arrival' });
    expect(chapters[0]?.scenes[0]?.body).toContain('Mara arrives.');
  });

  it('keeps chapter heading comments in the approximation scene', async () => {
    const chapter = CHAPTER.replace('%Synopsis: The opening chapter.', '%Synopsis: The opening chapter.\n% A chapter-only comment.');
    const result = await read({ ...fixture(), 'content/0000000000002.nwd': chapter });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const scenes = result.value.parts[0]?.chapters[0]?.scenes ?? [];
    expect(scenes.find((scene) => scene.title === 'Chapter One text')?.notes.join('\n')).toContain('A chapter-only comment');
  });

  it('reports footnote expansion that truncates a scene and warns for inactive notes', async () => {
    const longBody = `${'x'.repeat(999_990)}[footnote:fn]\n\n%Footnote.fn: ${'y'.repeat(200)}`;
    const chapter = CHAPTER.replace('Mara arrives. [b]Bold[/b] and [i]italic[/i] and [u]underlined[/u].', longBody);
    const inactive = PROJECT.replace('<name>Mara note</name>', '<name active="false">Mara note</name>');
    const result = await read({ ...fixture(), 'nwProject.nwx': inactive, 'content/0000000000002.nwd': chapter });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.losses.some((loss) => loss.subject === 'truncated' && loss.detail === 'body')).toBe(true);
    expect(result.value.losses.some((loss) => loss.subject === 'inactive' && loss.title === 'Mara note')).toBe(true);
  });


  it('converts supported synopsis shortcodes and reports unsupported ones in scene, chapter and codex descriptions', async () => {
    const chapter = CHAPTER.replace('%Synopsis: The opening chapter.', '%Synopsis: [b]Bold chapter[/b] [u]under[/u]').replace('### Arrival', '### Arrival\n\n%Synopsis: [i]Scene summary[/i] [u]under[/u]');
    const mara = MARA.replace('%Short: A careful smuggler.', '%Short: A [b]careful[/b] [u]smuggler[/u].');
    const result = await read({ ...fixture(), 'content/0000000000002.nwd': chapter, 'content/0000000000004.nwd': mara });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const chapterRow = result.value.parts[0]?.chapters[0];
    expect(chapterRow?.synopsis).toBe('**Bold chapter** under');
    expect(chapterRow?.scenes[0]?.synopsis).toBe('_Scene summary_ under');
    expect(result.value.codex.find((row) => row.name === 'Mara Vale')?.description).toBe('A **careful** smuggler.');
    expect(result.value.losses.some((loss) => loss.subject === 'shortcode' && loss.value === 'u')).toBe(true);
  });


  it('counts an unsupported codex synopsis shortcode once when the summary is not repeated in the page', async () => {
    const mara = MARA.replace('%Short: A careful smuggler.', '%Short: A [u]careful[/u] smuggler.');
    const result = await read({ ...fixture(), 'content/0000000000002.nwd': '## Chapter One\n\nText.', 'content/0000000000004.nwd': mara });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.losses.find((loss) => loss.subject === 'shortcode' && loss.value === 'u')?.count).toBe(1);
  });

  it('warns once for an inactive manuscript document even when a synopsis-only chapter makes no scene', async () => {
    const inactive = PROJECT.replace('<name status="s000001" import="i000001">Chapter One File</name>', '<name status="s000001" import="i000001" active="false">Chapter One File</name>');
    const result = await read({ ...fixture(), 'nwProject.nwx': inactive, 'content/0000000000002.nwd': '## Chapter One\n\n%Synopsis: Only a summary.' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const warnings = result.value.losses.filter((loss) => loss.subject === 'inactive' && loss.title === 'Chapter One File');
    expect(warnings).toHaveLength(1);
  });

  it('does not duplicate the inactive warning for a manuscript document with several scenes', async () => {
    const inactive = PROJECT.replace('<name status="s000001" import="i000001">Chapter One File</name>', '<name status="s000001" import="i000001" active="false">Chapter One File</name>');
    const result = await read({ ...fixture(), 'nwProject.nwx': inactive, 'content/0000000000002.nwd': '### One\n\nA.\n\n### Two\n\nB.' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.losses.filter((loss) => loss.subject === 'inactive' && loss.title === 'Chapter One File')).toHaveLength(1);
  });

  it('pairs nested same-tag shortcodes with their matching closing tags', async () => {
    const chapter = CHAPTER.replace('Mara arrives. [b]Bold[/b] and [i]italic[/i] and [u]underlined[/u].', '[b]outer [b]inner[/b] end[/b] and [i]outer [i]inner[/i] end[/i]');
    const result = await read({ ...fixture(), 'content/0000000000002.nwd': chapter });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.parts[0]?.chapters[0]?.scenes[0]?.body).toContain('**outer inner end**');
    expect(result.value.parts[0]?.chapters[0]?.scenes[0]?.body).toContain('_outer inner end_');
  });

  it('keeps a line-break shortcode inside enclosing formatting', async () => {
    const chapter = CHAPTER.replace('Mara arrives. [b]Bold[/b] and [i]italic[/i] and [u]underlined[/u].', '[b]A[br]B[/b]');
    const result = await read({ ...fixture(), 'content/0000000000002.nwd': chapter });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.parts[0]?.chapters[0]?.scenes[0]?.body).toContain('**A  \nB**');
  });

  it('reads alternative headings, footnotes and formatting aids without silent drops', async () => {
    const project = PROJECT.replace('## Chapter One', '##! Chapter One');
    const chapter = CHAPTER.replace('### Arrival', '###! Arrival').replace('Mara arrives. [b]Bold[/b] and [i]italic[/i] and [u]underlined[/u].', '>> Centred <<\nA note[br] with a break[footnote:fn1].\n\n%Footnote.fn1: The footnote text.\n\n%~ Ignored completely.\n\n@plot: Main\n\n[vspace:2]');
    const result = await read({ ...fixture(), 'nwProject.nwx': project, 'content/0000000000002.nwd': chapter });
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
    const result = await read({ ...fixture(), 'content/0000000000002.nwd': chapter });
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
    const result = await read({ ...fixture(), 'content/0000000000004.nwd': both });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.codex.map((row) => row.name)).toEqual(expect.arrayContaining(['Mara Vale', 'Io']));
    expect(result.value.codex.find((row) => row.name === 'Io')).toMatchObject({ description: 'A pilot.', type: 'character' });
  });

  it('reads a project inside one top-level zip folder and an md-era document', async () => {
    const files = Object.fromEntries(Object.entries(fixture()).map(([path, text]) => [`wrapped/${path.replace('content/0000000000002.nwd', 'content/0000000000002.md')}`, text]));
    const result = await read(files);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.parts[0]?.chapters[0]?.scenes[0]?.title).toBe('Arrival');
  });

  it('lets the later synopsis or short-description comment win', async () => {
    const chapter = CHAPTER.replace('%Synopsis: The opening chapter.', '%Synopsis: First summary.\n%Short: Later summary.');
    const result = await read({ ...fixture(), 'content/0000000000002.nwd': chapter });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.parts[0]?.chapters[0]?.synopsis).toBe('Later summary.');
  });

  it('resolves each reference keyword only in its required root class', async () => {
    const chapter = CHAPTER.replace('@pov: Mara', '@pov: Harbour');
    const result = await read({ ...fixture(), 'content/0000000000002.nwd': chapter });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.parts[0]?.chapters[0]?.scenes[0]?.pov).toBeUndefined();
    expect(result.value.losses.some((loss) => loss.subject === 'unresolved-reference' && loss.value === 'Harbour')).toBe(true);
  });

  it('reads a tagged custom note as lore and resolves custom references', async () => {
    const customRoot = '<item handle="000000000000b" parent="None" root="000000000000b" order="10" type="ROOT" class="CUSTOM"><name>Custom</name></item><item handle="000000000000c" parent="000000000000b" root="000000000000b" order="11" type="FILE" class="CUSTOM" layout="NOTE"><name>Clue note</name></item>';
    const project = PROJECT.replace('</content>', `${customRoot}</content>`);
    const chapter = CHAPTER.replace('@char: Mara, Missing', '@char: Mara, Missing\n@custom: Clue');
    const result = await read({ ...fixture(), 'nwProject.nwx': project, 'content/0000000000002.nwd': chapter, 'content/000000000000c.nwd': '# Clue\n\n@tag: Clue\n\nA hidden clue.' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.codex.find((row) => row.name === 'Clue')?.type).toBe('lore');
    expect(result.value.parts[0]?.chapters[0]?.scenes[0]?.expectedPresent).toContain('Clue');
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

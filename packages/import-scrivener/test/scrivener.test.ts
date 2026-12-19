import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { openFolder, type FolderFile, type ImportArchive } from '@caotang/import-read/zip';

import { readScrivener, type ScrivenerImport, type ScrivenerNode } from '../src/index.js';

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

function diskFiles(root: string, rootPrefix = ''): FolderFile[] {
  const files: FolderFile[] = [];
  const walk = (dir: string, prefix: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const rel = prefix === '' ? name : `${prefix}/${name}`;
      if (statSync(path).isDirectory()) walk(path, rel);
      else files.push({ path: rootPrefix === '' ? rel : `${rootPrefix}/${rel}`, size: statSync(path).size, read: async () => new Uint8Array(readFileSync(path)) });
    }
  };
  walk(root, '');
  return files;
}

function archiveOf(files: readonly FolderFile[]): ImportArchive {
  const opened = openFolder(files);
  if (!opened.ok) throw opened.error;
  return opened.value;
}

const diskArchive = (root: string): ImportArchive => archiveOf(diskFiles(root));

/** An archive of in-memory members, by path. */
const memoryArchive = (members: Record<string, string>): ImportArchive =>
  archiveOf(Object.entries(members).map(([path, text]) => ({ path, size: encode(text).length, read: async () => encode(text) })));

/** The project read, failing the case when it is refused. */
async function readOk(archive: ImportArchive, chosenProject?: string): Promise<ScrivenerImport> {
  const result = await readScrivener(archive, chosenProject);
  if (!result.ok) throw new Error(`refused: ${JSON.stringify(result.error)}`);
  return result.value;
}

function flatten(nodes: readonly ScrivenerNode[]): ScrivenerNode[] {
  return nodes.flatMap((node) => [node, ...flatten(node.children)]);
}

/** A Draft folder holding one text item, `A` ("Scene"). */
const ONE_SCENE = '<ScrivenerProject Version="2.0"><Binder><BinderItem UUID="D" Type="DraftFolder"><Title>Draft</Title><Children><BinderItem UUID="A" Type="Text"><Title>Scene</Title></BinderItem></Children></BinderItem></Binder></ScrivenerProject>';

/** The one-scene project with `rtf` as the scene's text and `comments` as its linked comments. */
const oneScene = (rtf: string, comments?: string): ImportArchive =>
  memoryArchive({ 'Book.scrivx': ONE_SCENE, 'Files/Data/A/content.rtf': rtf, ...(comments === undefined ? {} : { 'Files/Data/A/content.comments': comments }) });

/** A `content.comments` file holding the one comment `CID`. */
const comment = (footnote: 'Yes' | 'No', rtf: string): string => `<Comments Version="1.0"><Comment ID="CID" Footnote="${footnote}"><![CDATA[${rtf}]]></Comment></Comments>`;

/** A scene's text whose field result (`shown`, after `\fldrslt`) links to comment `CID`. */
const linked = (shown = ' anchor words'): string => String.raw`{\rtf1\ansi Before {\field{\*\fldinst HYPERLINK "scrivcmt://CID"}{\fldrslt${shown}}} after\par}`;

const fixture = fileURLToPath(new URL('./fixtures/ScrivenerTesting.scriv', import.meta.url));

describe('readScrivener', () => {
  it('reads a Scrivener 3 binder with nested folders, text, metadata and losses', async () => {
    const project = await readOk(diskArchive(fixture));
    expect(project.version).toBe('2.0');
    expect(project.manuscript[0]?.title).toBe('Volume 1');
    const all = flatten(project.manuscript);
    const opening = all.find((node) => node.id === 'A9C97B44-46C8-4CA8-8F28-B8C0606A58EF');
    expect(opening?.type).toBe('text');
    expect(opening?.body).toContain('Ullamco laboris nisi ut aliquid');
    expect(opening?.synopsis).toContain('Nec dubitamus');
    const bodyWords = (opening?.body ?? '').split(/\s+/).filter((word) => word !== '').length;
    expect(opening?.words).toBe(bodyWords);
    expect(opening?.label).toBe('Red');
    expect(opening?.status).toBe('First Draft');
    expect(opening?.keywords).toContain('POV: Alice');
    const excluded = all.find((node) => node.title === "Scene that's excluded");
    expect(excluded?.includeInCompile).toBe(false);
    const extra = all.find((node) => node.title === 'Extra subfolder');
    expect(extra?.children[0]?.title).toBe('Extra something');
    expect(project.research.some((node) => node.title === 'Research')).toBe(true);
    expect(project.templateSheets).toBe(2);
    expect(project.trash).toBe(1);
    expect(project.losses.some((loss) => loss.subject === 'media' && loss.title === 'Standard Manuscript')).toBe(true);
    expect(project.writingHistory).toBe(true);
    expect(flatten(project.research).find((node) => node.title === 'Characters')?.templateKind).toBe('character');
    expect(flatten(project.research).find((node) => node.title === 'Places')?.templateKind).toBe('place');
    expect(opening?.snapshots).toHaveLength(3);
    expect(opening?.snapshots.map((snapshot) => snapshot.title)).toEqual(['Workshop draft', 'Before agent edits', 'Third snapshot']);
    expect(opening?.snapshots[0]?.date).toBe('2026-05-08 16:04:16 -0700');
    expect(opening?.snapshots[0]?.body).toContain('Ullamco laboris nisi ut aliquid');
    expect(opening?.snapshots[0]?.body).not.toContain('Changes after a snapshot');
    expect(opening?.snapshots[1]?.body).toContain('Changes after a snapshot');
    expect(opening?.snapshots[2]?.body).toContain('More changes after a second snapshot');
    const allSnapshots = [...flatten(project.manuscript), ...flatten(project.research)].flatMap((node) => node.snapshots);
    expect(allSnapshots).toHaveLength(8);
    expect(allSnapshots.every((snapshot) => snapshot.title !== '' && snapshot.date !== '' && snapshot.body !== '')).toBe(true);
  });

  it('reads snapshots from the versioned v3 and v2 member layouts', async () => {
    const xml = '<ScrivenerProject Version="2.0"><Binder><BinderItem UUID="D" Type="DraftFolder"><Title>Draft</Title><Children><BinderItem UUID="A" ID="42" Type="Text"><Title>Scene</Title></BinderItem></Children></BinderItem></Binder></ScrivenerProject>';
    const index = '<Snapshots Version="1.0"><Snapshot><Title>Second</Title><Date>2026-01-03 03:04:05 +0000</Date></Snapshot><Snapshot><Title>First</Title><Date>2026-01-02 03:04:05 +0000</Date></Snapshot></Snapshots>';
    const rtf = (text: string): string => `{\\rtf1\\ansi ${text}\\par}`;
    const v3 = await readOk(memoryArchive({
      'Book.scriv/Book.scrivx': xml,
      'Book.scriv/Files/Data/A/snapshots/index.xml': index,
      'Book.scriv/Files/Data/A/snapshots/2026-01-02-03-04-05+0000.rtf': rtf('v3 first words'),
      'Book.scriv/Files/Data/A/snapshots/2026-01-03-03-04-05+0000.rtf': rtf('v3 second words'),
    }));
    expect(v3.manuscript[0]?.snapshots.map((snapshot) => snapshot.body)).toEqual(['v3 first words', 'v3 second words']);

    const v2 = await readOk(memoryArchive({
      'Book.scriv/Book.scrivx': xml,
      'Book.scriv/Snapshots/42/index.xml': index,
      'Book.scriv/Snapshots/42/2026-01-02-03-04-05+0000.rtf': rtf('v2 first words'),
      'Book.scriv/Snapshots/42/2026-01-03-03-04-05+0000.rtf': rtf('v2 second words'),
    }));
    expect(v2.manuscript[0]?.snapshots.map((snapshot) => snapshot.body)).toEqual(['v2 first words', 'v2 second words']);
  });

  it('falls back to the plain snapshot index text when an RTF member is missing', async () => {
    const project = await readOk(memoryArchive({
      'Book.scriv/Book.scrivx': ONE_SCENE,
      'Book.scriv/Snapshots/A.snapshots/index.xml': '<Snapshots Version="1.0"><Snapshot><Title>Indexed</Title><Date>2026-01-02 03:04:05 +0000</Date></Snapshot></Snapshots>',
      'Book.scriv/Snapshots/A.snapshots/snapshot.indexes': '<SnapshotIndexes Version="1.0"><Snapshot Date="2026-01-02 03:04:05 +0000"><Title>Indexed</Title><Text>plain indexed words</Text></Snapshot></SnapshotIndexes>',
    }));
    expect(project.manuscript[0]?.snapshots[0]?.body).toBe('plain indexed words');
    expect(project.losses.some((loss) => loss.code === 'snapshot-index' && loss.title === 'Scene / Indexed')).toBe(true);
  });

  it('names an untitled snapshot without losing its date or text', async () => {
    const project = await readOk(memoryArchive({
      'Book.scriv/Book.scrivx': ONE_SCENE,
      'Book.scriv/Files/Data/A/snapshots/index.xml': '<Snapshots Version="1.0"><Snapshot><Title></Title><Date>2026-01-02 03:04:05 +0000</Date></Snapshot></Snapshots>',
      'Book.scriv/Files/Data/A/snapshots/2026-01-02-03-04-05+0000.rtf': '{\\rtf1\\ansi untitled snapshot words\\par}',
    }));
    expect(project.manuscript[0]?.snapshots[0]).toMatchObject({ title: 'Untitled snapshot', date: '2026-01-02 03:04:05 +0000', body: 'untitled snapshot words' });
  });

  it('reads compile-inclusion omission rules without dropping ambiguous items', async () => {
    const scrivxPath = 'ScrivenerTesting.scrivx';
    const original = new TextDecoder().decode(await diskArchive(fixture).read(scrivxPath).then((read) => {
      if (!read.ok) throw read.error;
      return read.value;
    }));
    const openingUuid = 'A9C97B44-46C8-4CA8-8F28-B8C0606A58EF';
    const withoutYes = original.replace(new RegExp(`(UUID="${openingUuid}"[\\s\\S]*?)<IncludeInCompile>Yes</IncludeInCompile>`), '$1');
    const ambiguousEmpty = withoutYes.replace(/(UUID="29C9D389-1CBD-495F-B53E-D318FE1FD2E7"[\s\S]*?)<MetaData><IncludeInCompile>No<\/IncludeInCompile><\/MetaData>/, '$1<MetaData/>');
    expect(ambiguousEmpty).not.toBe(withoutYes);
    const files = diskFiles(fixture).map((file) => file.path !== scrivxPath ? file : { ...file, read: async () => encode(ambiguousEmpty) });
    const all = flatten((await readOk(archiveOf(files))).manuscript);
    expect(all.find((node) => node.id === openingUuid)?.includeInCompile).toBe(false);
    expect(all.find((node) => node.title === "Scene that's excluded")?.includeInCompile).toBe(true);
  });

  it('names a text document whose content file is missing', async () => {
    const missing = 'Files/Data/A9C97B44-46C8-4CA8-8F28-B8C0606A58EF/content.rtf';
    const project = await readOk(archiveOf(diskFiles(fixture).filter((file) => file.path !== missing)));
    expect(project.losses.some((loss) => loss.code === 'missing-document' && loss.title === '01 - Opening')).toBe(true);
  });

  it('never reads external media bytes while reading the binder', async () => {
    const base = diskArchive(fixture);
    const reads: string[] = [];
    const tracked: ImportArchive = {
      ...base,
      entry: (path) => base.entry(path),
      read: async (path) => {
        reads.push(path);
        return base.read(path);
      },
      readMany: async (paths) => {
        reads.push(...paths);
        return base.readMany(paths);
      },
    };
    await readOk(tracked);
    expect(reads.some((path) => /\.(pdf|png|jpe?g|webp|webarchive|mp3|mp4)$/i.test(path))).toBe(false);
  });

  it('reports several projects and reads the one the writer chooses', async () => {
    const archive = archiveOf([...diskFiles(fixture, 'One/One.scriv'), ...diskFiles(fixture, 'Two/Two.scriv')]);
    const ambiguous = await readScrivener(archive);
    expect(ambiguous.ok).toBe(false);
    if (ambiguous.ok) return;
    expect(ambiguous.error).toMatchObject({ kind: 'ambiguous-project' });
    const chosen = await readOk(archive, 'Two/Two.scriv/ScrivenerTesting.scrivx');
    expect(chosen.manuscript[0]?.title).toBe('Volume 1');
  });

  it('keeps an excluded Draft folder exclusion on its descendants', async () => {
    const xml = '<ScrivenerProject Version="2.0"><Binder><BinderItem UUID="D" Type="DraftFolder"><Title>Draft</Title><MetaData><IncludeInCompile>No</IncludeInCompile></MetaData><Children><BinderItem UUID="F" Type="Folder"><Title>Chapter</Title><MetaData><IncludeInCompile>Yes</IncludeInCompile></MetaData><Children><BinderItem UUID="T" ID="77" Type="Text"><Title>Scene</Title><MetaData><IncludeInCompile>Yes</IncludeInCompile></MetaData></BinderItem></Children></BinderItem></Children></BinderItem></Binder></ScrivenerProject>';
    const project = await readOk(memoryArchive({ 'Book.scrivx': xml }));
    expect(flatten(project.manuscript).every((node) => !node.includeInCompile)).toBe(true);
  });

  it('counts Trash documents rather than their folders', async () => {
    const xml = '<ScrivenerProject Version="2.0"><Binder><BinderItem UUID="D" Type="DraftFolder"><Title>Draft</Title><Children><BinderItem UUID="T" ID="77" Type="Text"><Title>Scene</Title></BinderItem></Children></BinderItem><BinderItem UUID="R" Type="TrashFolder"><Title>Trash</Title><Children><BinderItem UUID="F" Type="Folder"><Title>Trashed folder</Title><Children><BinderItem UUID="X" Type="Text"><Title>Trashed scene</Title></BinderItem></Children></BinderItem></Children></BinderItem></Binder></ScrivenerProject>';
    expect((await readOk(memoryArchive({ 'Book.scrivx': xml }))).trash).toBe(1);
  });

  it('reads custom metadata, icons, references, collections and project targets', async () => {
    const xml = `<ScrivenerProject Version="2.0"><Binder><BinderItem UUID="D" Type="DraftFolder"><Title>Draft</Title><Children><BinderItem UUID="T" ID="77" Type="Text"><Title>Scene</Title><MetaData><IconFileName>Characters (Character Sheet)</IconFileName><CustomMetaData><MetaDataItem><FieldID>pov</FieldID><Value>Alice</Value></MetaDataItem><MetaDataItem><FieldID>mode</FieldID><Value>2</Value></MetaDataItem><MetaDataItem><FieldID>when</FieldID><Value>2026-05-07 10:00:00 +0000</Value></MetaDataItem></CustomMetaData></MetaData><References><Reference BinderID="X">Alice notes</Reference><Reference Destination="https://example.com/map">Map</Reference></References></BinderItem></Children></BinderItem></Binder><Collections><Collection Type="Arbitrary" ID="C"><Title>To Do</Title><BinderIDs><BinderID>77</BinderID></BinderIDs></Collection><Collection Type="RecentSearch" ID="S"><Title>Search Results</Title></Collection></Collections><CustomMetaDataSettings><MetaDataField Type="Text" ID="pov"><Title>POV</Title></MetaDataField><MetaDataField Type="List" ID="mode"><Title>POV mode</Title><ListOptions><Option ID="1">First</Option><Option ID="2">Third limited</Option></ListOptions></MetaDataField><MetaDataField Type="Date" ID="when"><Title>Scene date</Title></MetaDataField></CustomMetaDataSettings><ProjectBookmarks><Bookmark BinderUUID="T"/></ProjectBookmarks><ProjectTargets><DraftTarget Type="Words" Deadline="2026-05-05 00:00:00 +0000" IgnoreDeadline="No">50000</DraftTarget><SessionTarget Type="Words">800</SessionTarget></ProjectTargets></ScrivenerProject>`;
    const project = await readOk(memoryArchive({ 'Book.scrivx': xml }));
    const scene = flatten(project.manuscript).find((node) => node.id === 'T');
    expect(scene?.icon).toBe('Characters (Character Sheet)');
    expect(scene?.customMetadata).toEqual([
      expect.objectContaining({ id: 'pov', title: 'POV', value: 'Alice' }),
      expect.objectContaining({ id: 'mode', title: 'POV mode', value: 'Third limited' }),
      expect.objectContaining({ id: 'when', title: 'Scene date', value: '2026-05-07 10:00:00 +0000', type: 'Date' }),
    ]);
    expect(scene?.references).toEqual([
      expect.objectContaining({ binderId: 'X', title: 'Alice notes' }),
      expect.objectContaining({ destination: 'https://example.com/map', title: 'Map' }),
    ]);
    expect(scene?.collections).toEqual(['To Do']);
    expect(scene?.bookmarked).toBe(true);
    expect(project.collections).toEqual([expect.objectContaining({ title: 'To Do', type: 'Arbitrary', members: ['77'] })]);
    expect(project.savedSearches).toBe(1);
    expect(project.documentTargets).toBe(0);
    expect(project.targets).toEqual({ draftWords: 50_000, deadline: '2026-05-05', sessionWords: 800 });
  });

  it('refuses a project version it does not read instead of guessing', async () => {
    const files = diskFiles(fixture).map((file) => !/\.scrivx$/i.test(file.path) ? file : {
      ...file,
      read: async () => encode(new TextDecoder().decode(await file.read()).replace('Version="2.0"', 'Version="1.0"')),
    });
    const result = await readScrivener(archiveOf(files));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatchObject({ kind: 'unsupported-version', version: '1.0' });
  });

  it('turns linked Scrivener comments footnotes into Markdown footnotes', async () => {
    const project = await readOk(diskArchive(fixture));
    const opening = flatten(project.manuscript).find((node) => node.id === 'A9C97B44-46C8-4CA8-8F28-B8C0606A58EF');
    expect(opening?.body).toContain('dictum.[^1]');
    expect(opening?.body).toContain('[^1]: This is the first footnote. Yay!');
    expect(opening?.body).not.toContain('scrivcmt://');
  });

  it('strips inline Scrivener annotations and footnotes into notes and Markdown footnotes', async () => {
    const project = await readOk(oneScene(String.raw`{\rtf1\ansi Before {\\Scrv_annot \\color=red \\text=Remember this\\end_Scrv_annot} middle {\\Scrv_fn=Footnote text\\end_Scrv_fn} after <$PROJECTTITLE> <$wc100>\par}`));
    const scene = project.manuscript[0];
    expect(scene?.body).toContain('Before middle [^1] after');
    expect(scene?.body).toContain('[^1]: Footnote text');
    expect(scene?.body).not.toContain('Scrv_');
    expect(scene?.notes).toContain('> Annotation (near "Before"): Remember this');
    expect(scene?.body).toContain('<$PROJECTTITLE>');
    expect(project.placeholders).toBe(2);
  });

  it('turns linked Scrivener comments into anchored notes', async () => {
    const scene = (await readOk(oneScene(linked(), comment('No', '{\\rtf1\\ansi A margin comment.}')))).manuscript[0];
    expect(scene?.body).toContain('anchor words');
    expect(scene?.body).not.toContain('scrivcmt://');
    expect(scene?.notes).toContain('> Comment (near "anchor words"): A margin comment.');
  });

  it('places a linked footnote after a formatted anchor', async () => {
    const body = (await readOk(oneScene(linked(String.raw`\b anchor words`), comment('Yes', '{\\rtf1\\ansi Footnote text.}')))).manuscript[0]?.body;
    expect(body).toContain('**anchor words**[^1] after');
    expect(body).not.toContain(' [^1] after');
  });

  it('reports a linked comment whose sidecar cannot be read', async () => {
    const project = await readOk(oneScene(linked()));
    expect(project.losses.some((loss) => loss.code === 'comments' && loss.title === 'Scene')).toBe(true);
  });

  it('uses RTF style names for Scrivener paragraph style markers', async () => {
    const project = await readOk(oneScene(String.raw`{\rtf1\ansi{\stylesheet{\s1 Heading 1;}{\s2 Block Quote;}}\pard\s1 <$Scr_Ps::1>Heading text<!$Scr_Ps::1>\par\pard\s2 <$Scr_Ps::2>Quoted text<!$Scr_Ps::2>\par}`));
    const body = project.manuscript[0]?.body ?? '';
    expect(body).toContain('## Heading text');
    expect(body).toContain('> Quoted text');
    expect(body).not.toContain('Scr_Ps');
  });

  it('places a linked footnote after an anchor with formatting inside it', async () => {
    const project = await readOk(oneScene(linked(String.raw` an\b chor\b0  words`), comment('Yes', '{\\rtf1\\ansi Footnote text.}')));
    expect(project.manuscript[0]?.body).toContain('an**chor** words[^1] after');
  });

  it('strips unescaped Scrivener inline markers after generic RTF decoding', async () => {
    const scene = (await readOk(oneScene(String.raw`{\rtf1\ansi Before {\Scrv_annot \color={\R=1.000000\G=0.000000\B=0.000000} \text=Remember this\end_Scrv_annot} middle {\Scrv_fn=Footnote text\end_Scrv_fn} after\par}`))).manuscript[0];
    expect(scene?.body).toContain('Before middle [^1] after');
    expect(scene?.body).toContain('[^1]: Footnote text');
    expect(scene?.body).not.toContain('Scrv');
    expect(scene?.notes).toContain('> Annotation (near "Before"): Remember this');
  });

  it('does not report ordinary internal links as missing comments', async () => {
    const project = await readOk(oneScene(String.raw`{\rtf1\ansi {\field{\*\fldinst HYPERLINK "scrivener:///project"}{\fldrslt internal words}}\par}`));
    expect(project.losses.some((loss) => loss.code === 'comments')).toBe(false);
  });

  it('counts placeholders only when they remain in prose', async () => {
    const project = await readOk(oneScene(String.raw`{\rtf1\ansi Before {\\Scrv_annot \\color=red \\text=Remember <$inside>\\end_Scrv_annot} after <$kept>\par}`));
    expect(project.placeholders).toBe(1);
  });

  it('places repeated linked footnotes at their own anchor occurrence', async () => {
    const rtf = String.raw`{\rtf1\ansi anchor words before {\field{\*\fldinst HYPERLINK "scrivcmt://CID"}{\fldrslt anchor words}} after\par}`;
    const project = await readOk(oneScene(rtf, comment('Yes', '{\\rtf1\\ansi Footnote text.}')));
    expect(project.manuscript[0]?.body).toContain('anchor words before anchor words[^1] after');
  });

  it('does not report a readable empty sidecar comment as missing', async () => {
    const project = await readOk(oneScene(linked(), comment('No', '{\\rtf1\\ansi }')));
    expect(project.losses.some((loss) => loss.code === 'comments')).toBe(false);
  });

  it('keeps a fallback linked footnote reference outside existing definitions', async () => {
    const rtf = String.raw`{\rtf1\ansi Text\chftn{\footnote Existing note} {\\Scrv_annot \\color=red \\text=remember {\field{\*\fldinst HYPERLINK "scrivcmt://CID"}{\fldrslt missing anchor}}\\end_Scrv_annot}\par}`;
    const body = (await readOk(oneScene(rtf, comment('Yes', '{\\rtf1\\ansi Linked note.}')))).manuscript[0]?.body ?? '';
    expect(body).toContain('Text[^1] [^2]');
    expect(body.indexOf('Text[^1] [^2]')).toBeLessThan(body.indexOf('[^1]: Existing note'));
  });

  it('keeps the paragraph break after a terminal inline annotation', async () => {
    const project = await readOk(oneScene(String.raw`{\rtf1\ansi First {\\Scrv_annot \\color=red \\text=Remember this\\end_Scrv_annot}\par\pard\plain Second\par}`));
    expect(project.manuscript[0]?.body).toContain('First\n\nSecond');
  });
});

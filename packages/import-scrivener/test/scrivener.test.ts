import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { openFolder, type ImportArchive } from '@caotang/import-read/zip';

import { readScrivener, type ScrivenerNode } from '../src/index.js';

function diskFiles(root: string, rootPrefix = ''): { path: string; size: number; read(): Promise<Uint8Array> }[] {
  const files: { path: string; size: number; read(): Promise<Uint8Array> }[] = [];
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

function diskArchive(root: string): ImportArchive {
  const opened = openFolder(diskFiles(root));
  if (!opened.ok) throw opened.error;
  return opened.value;
}

function flatten(nodes: readonly ScrivenerNode[]): ScrivenerNode[] {
  return nodes.flatMap((node) => [node, ...flatten(node.children)]);
}

const fixture = new URL('./fixtures/ScrivenerTesting.scriv', import.meta.url).pathname;

describe('readScrivener', () => {
  it('reads a Scrivener 3 binder with nested folders, text, metadata and losses', async () => {
    const result = await readScrivener(diskArchive(fixture));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const project = result.value;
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
    const files = diskFiles(fixture).map((file) => file.path !== scrivxPath ? file : { ...file, read: async () => new TextEncoder().encode(ambiguousEmpty) });
    const opened = openFolder(files);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const result = await readScrivener(opened.value);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const all = flatten(result.value.manuscript);
    expect(all.find((node) => node.id === openingUuid)?.includeInCompile).toBe(false);
    expect(all.find((node) => node.title === "Scene that's excluded")?.includeInCompile).toBe(true);
  });

  it('names a text document whose content file is missing', async () => {
    const missing = 'Files/Data/A9C97B44-46C8-4CA8-8F28-B8C0606A58EF/content.rtf';
    const opened = openFolder(diskFiles(fixture).filter((file) => file.path !== missing));
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const result = await readScrivener(opened.value);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.losses.some((loss) => loss.code === 'missing-document' && loss.title === '01 - Opening')).toBe(true);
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
    const result = await readScrivener(tracked);
    expect(result.ok).toBe(true);
    expect(reads.some((path) => /\.(pdf|png|jpe?g|webp|webarchive|mp3|mp4)$/i.test(path))).toBe(false);
  });

  it('reports several projects and reads the one the writer chooses', async () => {
    const files = [...diskFiles(fixture, 'One/One.scriv'), ...diskFiles(fixture, 'Two/Two.scriv')];
    const opened = openFolder(files);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const ambiguous = await readScrivener(opened.value);
    expect(ambiguous.ok).toBe(false);
    if (ambiguous.ok) return;
    expect(ambiguous.error).toMatchObject({ kind: 'ambiguous-project' });
    const chosen = await readScrivener(opened.value, 'Two/Two.scriv/ScrivenerTesting.scrivx');
    expect(chosen.ok).toBe(true);
    if (chosen.ok) expect(chosen.value.manuscript[0]?.title).toBe('Volume 1');
  });

  it('keeps an excluded Draft folder exclusion on its descendants', async () => {
    const xml = '<ScrivenerProject Version="2.0"><Binder><BinderItem UUID="D" Type="DraftFolder"><Title>Draft</Title><MetaData><IncludeInCompile>No</IncludeInCompile></MetaData><Children><BinderItem UUID="F" Type="Folder"><Title>Chapter</Title><MetaData><IncludeInCompile>Yes</IncludeInCompile></MetaData><Children><BinderItem UUID="T" Type="Text"><Title>Scene</Title><MetaData><IncludeInCompile>Yes</IncludeInCompile></MetaData></BinderItem></Children></BinderItem></Children></BinderItem></Binder></ScrivenerProject>';
    const opened = openFolder([{ path: 'Book.scrivx', size: xml.length, read: async () => new TextEncoder().encode(xml) }]);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const result = await readScrivener(opened.value);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(flatten(result.value.manuscript).every((node) => !node.includeInCompile)).toBe(true);
  });

  it('counts Trash documents rather than their folders', async () => {
    const xml = '<ScrivenerProject Version="2.0"><Binder><BinderItem UUID="D" Type="DraftFolder"><Title>Draft</Title><Children><BinderItem UUID="T" Type="Text"><Title>Scene</Title></BinderItem></Children></BinderItem><BinderItem UUID="R" Type="TrashFolder"><Title>Trash</Title><Children><BinderItem UUID="F" Type="Folder"><Title>Trashed folder</Title><Children><BinderItem UUID="X" Type="Text"><Title>Trashed scene</Title></BinderItem></Children></BinderItem></Children></BinderItem></Binder></ScrivenerProject>';
    const file = { path: 'Book.scrivx', size: xml.length, read: async () => new TextEncoder().encode(xml) };
    const opened = openFolder([file]);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const result = await readScrivener(opened.value);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.trash).toBe(1);
  });

  it('refuses a project version it does not read instead of guessing', async () => {
    const files = diskFiles(fixture).map((file) => !/\.scrivx$/i.test(file.path) ? file : {
      ...file,
      read: async () => new TextEncoder().encode(new TextDecoder().decode(await file.read()).replace('Version="2.0"', 'Version="1.0"')),
    });
    const opened = openFolder(files);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const result = await readScrivener(opened.value);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatchObject({ kind: 'unsupported-version', version: '1.0' });
  });
});

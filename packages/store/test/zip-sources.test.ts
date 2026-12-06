import { describe, expect, it } from 'vitest';
import { createEmptyManifest, createProjectState, exportProjectZip, importProjectZip } from '../src/index.js';

const NOW = new Date('2026-12-05T10:00:00.000Z');
const ID = 's_0123456789';
const PDF = `sources/${ID}.pdf`;
const PROJECTION = `sources/${ID}.text.json`;
const PDF_BYTES = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x00, 0x80, 0xff, 0xc3, 0x28]);
const PROJECTION_BYTES = new TextEncoder().encode('{"version":1,"extractor":"test","pages":[]}');
const SHELF = '{"version":1,"sources":[],"annotations":[]}\n';

function project() {
  return createProjectState(createEmptyManifest('Research', NOW, { uuid: () => '3f2a9c1e-8b4d-4a5e-9c7f-2d1e0a9b8c7d' }));
}

describe('the bundle carries source artifacts byte-exact', () => {
  it('writes sources.json and the sources folder into the archive and reads them back unchanged', async () => {
    const exported = await exportProjectZip(project(), {
      now: NOW,
      sources: SHELF,
      sourceFiles: { [PDF]: PDF_BYTES, [PROJECTION]: PROJECTION_BYTES },
    });
    expect(exported.entries).toEqual(expect.arrayContaining(['sources.json', PDF, PROJECTION]));

    const imported = await importProjectZip(exported.bytes);
    expect(imported.sources).toBe(SHELF);
    expect(Array.from(imported.sourceFiles[PDF] ?? [])).toEqual(Array.from(PDF_BYTES));
    expect(Array.from(imported.sourceFiles[PROJECTION] ?? [])).toEqual(Array.from(PROJECTION_BYTES));
    expect(Array.from(await imported.fs.readBytes(PDF))).toEqual(Array.from(PDF_BYTES));
    expect(await imported.fs.read('sources.json')).toBe(SHELF);
  });

  it('carries a damaged shelf byte-exact without decoding it', async () => {
    const damaged = Uint8Array.from([0xff, 0x00, 0x41]);
    const exported = await exportProjectZip(project(), { now: NOW, sourcesBytes: damaged });
    const imported = await importProjectZip(exported.bytes);
    expect(imported.sources).toBeUndefined();
    expect(Array.from(imported.sourcesBytes ?? [])).toEqual(Array.from(damaged));
    expect(Array.from(await imported.fs.readBytes('sources.json'))).toEqual(Array.from(damaged));
  });

  it('refuses a shelf given as both text and bytes', async () => {
    await expect(exportProjectZip(project(), { now: NOW, sources: SHELF, sourcesBytes: new TextEncoder().encode(SHELF) })).rejects.toThrow(
      'both text and bytes',
    );
  });

  it('keeps the same bytes through a second export, so an unchanged source bundle is stable', async () => {
    const options = { now: NOW, sources: SHELF, sourceFiles: { [PDF]: PDF_BYTES } };
    const state = project();
    const first = await exportProjectZip(state, options);
    const second = await exportProjectZip(state, options);
    expect(Array.from(second.bytes)).toEqual(Array.from(first.bytes));
  });

  it('refuses source artifact paths outside the flat opaque-id shape', async () => {
    for (const path of [
      'sources/not-a-source.pdf',
      'sources/nested/s_0123456789.pdf',
      'sources/../s_0123456789.pdf',
      's_0123456789.pdf',
      'sources/s_0123456789',
      'sources/s_0123456789.PDF',
    ]) {
      await expect(exportProjectZip(project(), { now: NOW, sourceFiles: { [path]: PDF_BYTES } })).rejects.toThrow(/source artifact path/);
    }
  });

  it('writes no source file when none is given', async () => {
    const exported = await exportProjectZip(project(), { now: NOW });
    expect(exported.entries).not.toContain('sources.json');
    expect(exported.entries.some((entry) => entry.startsWith('sources/'))).toBe(false);
  });
});

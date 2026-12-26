import { describe, expect, it } from 'vitest';
import {
  loadSources,
  readReadingProjection,
  readSourceBytes,
  saveSources,
  sourceBytesPath,
  sourceProjectionPath,
  writeReadingProjection,
  writeSourceBytes,
  type SourcesArtifactFs,
} from '../src/file-io.js';

class MemoryFs implements SourcesArtifactFs {
  readonly files = new Map<string, string | Uint8Array>();

  async read(path: string): Promise<string> {
    const value = this.files.get(path);
    if (value === undefined) throw new Error(`missing ${path}`);
    return typeof value === 'string' ? value : new TextDecoder().decode(value);
  }

  async writeAtomic(path: string, contents: string): Promise<void> {
    this.files.set(path, contents);
  }

  async listFiles(dir: string): Promise<string[]> {
    const prefix = dir === '' ? '' : `${dir}/`;
    return [...this.files.keys()].filter((path) => path.startsWith(prefix) && !path.slice(prefix.length).includes('/')).map((path) => path.slice(prefix.length)).sort();
  }

  async listDirs(): Promise<string[]> {
    return [];
  }

  async exists(path: string): Promise<boolean> {
    return this.files.has(path);
  }

  async ensureDir(): Promise<void> {}

  async remove(path: string): Promise<void> {
    this.files.delete(path);
  }

  async readBytes(path: string): Promise<Uint8Array> {
    const value = this.files.get(path);
    if (value === undefined) throw new Error(`missing ${path}`);
    return typeof value === 'string' ? new TextEncoder().encode(value) : value.slice();
  }

  async writeBytesAtomic(path: string, bytes: Uint8Array): Promise<void> {
    this.files.set(path, bytes.slice());
  }
}

const validSource = {
  id: 's_0123456789',
  kind: 'pdf',
  title: 'Paper',
  origin: { importedAt: '2026-01-01T00:00:00.000Z', via: 'file' },
  addedAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
} as const;

describe('sources.json artifact storage', () => {
  it('starts absent and writable when the project has no shelf file', async () => {
    const result = await loadSources(new MemoryFs());
    expect(result).toMatchObject({ status: 'absent', writable: true, file: { version: 1, sources: [], annotations: [] } });
  });

  it('round-trips valid changes while keeping unknown root data and unreadable entries', async () => {
    const fs = new MemoryFs();
    fs.files.set('sources.json', JSON.stringify({
      version: 1,
      futureRoot: { keep: true },
      sources: [{ futureEntry: true }],
      annotations: [],
    }));
    const loaded = await loadSources(fs);
    expect(loaded.status).toBe('loaded');
    expect(loaded.notices).toHaveLength(1);
    await saveSources(fs, loaded, { version: 1, sources: [validSource], annotations: [] });
    const written = JSON.parse(fs.files.get('sources.json') as string) as Record<string, unknown>;
    expect(written['futureRoot']).toEqual({ keep: true });
    expect(written['sources']).toEqual([{ futureEntry: true }, validSource]);
    expect(fs.files.get('sources.json')).toMatch(/^\{\n/);
  });

  it('rotates three readable backups before a changed save', async () => {
    const fs = new MemoryFs();
    for (const text of ['one', 'two', 'three', 'four']) {
      fs.files.set('sources.json', JSON.stringify({ version: 1, marker: text, sources: [], annotations: [] }));
      const loaded = await loadSources(fs);
      await saveSources(fs, loaded, { version: 1, sources: [], annotations: [] });
    }
    expect(fs.files.has('sources.json.bak.1')).toBe(true);
    expect(fs.files.has('sources.json.bak.2')).toBe(true);
    expect(fs.files.has('sources.json.bak.3')).toBe(true);
    expect(fs.files.has('sources.json.bak.4')).toBe(false);
  });

  it('keeps a corrupt live file and restores the newest readable snapshot', async () => {
    const fs = new MemoryFs();
    fs.files.set('sources.json', '{broken');
    fs.files.set('sources.json.bak.1', JSON.stringify({ version: 1, sources: [validSource], annotations: [] }));
    const result = await loadSources(fs, { now: new Date('2026-12-05T12:00:00Z') });
    expect(result.status).toBe('recovered');
    expect(result.file.sources).toHaveLength(1);
    expect(await fs.read('sources.json.corrupt-2026-12-05T12-00-00-000Z')).toBe('{broken');
    expect(JSON.parse(fs.files.get('sources.json') as string)).toMatchObject({ sources: [validSource] });
  });

  it('does not write anything when a read-only load meets a corrupt file', async () => {
    const fs = new MemoryFs();
    fs.files.set('sources.json', '{broken');
    const before = [...fs.files.keys()];
    const result = await loadSources(fs, { readOnly: true });
    expect(result.status).toBe('recovered');
    expect([...fs.files.keys()]).toEqual(before);
  });

  it('never overwrites a newer shelf format', async () => {
    const fs = new MemoryFs();
    fs.files.set('sources.json', JSON.stringify({ version: 2, sources: [], annotations: [] }));
    const result = await loadSources(fs);
    expect(result).toMatchObject({ status: 'read-only', writable: false });
    await expect(saveSources(fs, result, result.file)).rejects.toMatchObject({
      code: 'read-only',
      message: 'sources.json was written by a newer Caotang and cannot be saved by this one.',
    });
  });

  it('does not write anything when a read-only load meets a non-UTF-8 shelf', async () => {
    const fs = new MemoryFs();
    const damaged = Uint8Array.from([0xff, 0x00, 0x61]);
    fs.files.set('sources.json', damaged);
    const before = [...fs.files.keys()];
    const result = await loadSources(fs, { readOnly: true });
    expect(result.status).toBe('recovered');
    expect([...fs.files.keys()]).toEqual(before);
    expect(Array.from(await fs.readBytes('sources.json'))).toEqual(Array.from(damaged));
  });

  it('keeps a non-UTF-8 shelf byte-exact and recovers without throwing', async () => {
    const fs = new MemoryFs();
    const damaged = Uint8Array.from([0xff, 0x00, 0x61]);
    fs.files.set('sources.json', damaged);
    const result = await loadSources(fs, { now: new Date('2026-12-05T12:00:00Z') });
    expect(result.status).toBe('recovered');
    expect(Array.from(await fs.readBytes('sources.json.corrupt-2026-12-05T12-00-00-000Z'))).toEqual(Array.from(damaged));
  });

  it('leaves a valid JSON file that is not a Caotang shelf alone', async () => {
    const fs = new MemoryFs();
    const foreign = JSON.stringify({ findings: [] });
    fs.files.set('sources.json', foreign);
    const before = [...fs.files.keys()];
    const result = await loadSources(fs);
    expect(result).toMatchObject({ status: 'read-only', writable: false });
    expect(result.notices[0]?.code).toBe('foreign-file');
    expect([...fs.files.keys()]).toEqual(before);
    await expect(saveSources(fs, result, result.file)).rejects.toMatchObject({
      code: 'read-only',
      message: 'sources.json is read-only because it is not a Caotang sources file, and it cannot be saved by this one.',
    });
    expect(fs.files.get('sources.json')).toBe(foreign);
  });

  it('refuses to save over a shelf that became newer while this build was open', async () => {
    const fs = new MemoryFs();
    fs.files.set('sources.json', JSON.stringify({ version: 1, sources: [], annotations: [] }));
    const loaded = await loadSources(fs);
    const newer = JSON.stringify({ version: 2, sources: [], annotations: [] });
    fs.files.set('sources.json', newer);
    await expect(saveSources(fs, loaded, { version: 1, sources: [validSource], annotations: [] })).rejects.toMatchObject({
      code: 'read-only',
      message: 'sources.json was written by a newer Caotang while this one was open, and it cannot be saved over.',
    });
    expect(fs.files.get('sources.json')).toBe(newer);
  });

  it('preserves a shelf that became unreadable while open without making it a backup', async () => {
    const fs = new MemoryFs();
    fs.files.set('sources.json', JSON.stringify({ version: 1, sources: [], annotations: [] }));
    const loaded = await loadSources(fs);
    const damaged = Uint8Array.from([0xff, 0x00, 0x61]);
    fs.files.set('sources.json', damaged);
    await saveSources(fs, loaded, { version: 1, sources: [validSource], annotations: [] }, { now: new Date('2026-12-05T12:30:00Z') });
    expect(Array.from(await fs.readBytes('sources.json.corrupt-2026-12-05T12-30-00-000Z'))).toEqual(Array.from(damaged));
    expect(fs.files.has('sources.json.bak.1')).toBe(false);
  });

  it('treats valid JSON of another shape as foreign rather than damaged', async () => {
    const fs = new MemoryFs();
    fs.files.set('sources.json', JSON.stringify(['not', 'a', 'shelf']));
    const result = await loadSources(fs);
    expect(result).toMatchObject({ status: 'read-only', writable: false });
    expect(result.notices[0]?.code).toBe('foreign-file');
  });

  it('loads a non-list shelf field but refuses its save because saving it would drop the value', async () => {
    const fs = new MemoryFs();
    fs.files.set('sources.json', JSON.stringify({ version: 1, sources: { future: true }, annotations: [] }));
    const result = await loadSources(fs);
    expect(result).toMatchObject({ status: 'loaded', writable: false });
    expect(result.notices[0]?.message).toMatch(/not a list/);
    await expect(saveSources(fs, result, result.file)).rejects.toMatchObject({
      code: 'unpreservable',
      message: expect.stringMatching(/^(?!.*read-only).*cannot save sources\.json without dropping that value/),
    });
    expect(fs.files.get('sources.json')).toBe(JSON.stringify({ version: 1, sources: { future: true }, annotations: [] }));
  });

  it('names every non-list shelf field in its save refusal', async () => {
    const fs = new MemoryFs();
    fs.files.set('sources.json', JSON.stringify({ version: 1, sources: { future: true }, annotations: { future: true } }));
    const result = await loadSources(fs);
    await expect(saveSources(fs, result, result.file)).rejects.toMatchObject({
      code: 'unpreservable',
      message: 'The sources and annotations fields are not lists. This build still shows the entries it can read, but it cannot save sources.json without dropping those values, so saving is refused until the fields are lists again.',
    });
  });

  it('keeps a restored snapshot read-only when its shelf field is not a list', async () => {
    const fs = new MemoryFs();
    fs.files.set('sources.json', '{broken');
    fs.files.set('sources.json.bak.1', JSON.stringify({ version: 1, sources: { future: true }, annotations: [] }));
    const result = await loadSources(fs, { readOnly: true });
    expect(result).toMatchObject({ status: 'recovered', writable: false });
    expect(result.notices.some((notice) => notice.code === 'unpreservable-field')).toBe(true);
  });

  it('refuses to save over a shelf that became non-list while open and leaves it untouched', async () => {
    const fs = new MemoryFs();
    fs.files.set('sources.json', JSON.stringify({ version: 1, sources: [], annotations: [] }));
    const loaded = await loadSources(fs);
    const nonList = JSON.stringify({ version: 1, sources: [], annotations: { future: true } });
    fs.files.set('sources.json', nonList);
    await expect(saveSources(fs, loaded, { version: 1, sources: [validSource], annotations: [] })).rejects.toMatchObject({
      code: 'unpreservable',
      message: 'sources.json was replaced while this one was open by a shelf whose annotations field is not a list. This build cannot save over it without dropping that value, so the save is refused until the field is a list again.',
    });
    expect(fs.files.get('sources.json')).toBe(nonList);
    expect(fs.files.has('sources.json.bak.1')).toBe(false);
  });

  it('names both non-list fields when a shelf became non-list while open and states the shared clause once', async () => {
    const fs = new MemoryFs();
    fs.files.set('sources.json', JSON.stringify({ version: 1, sources: [], annotations: [] }));
    const loaded = await loadSources(fs);
    const nonList = JSON.stringify({ version: 1, sources: { future: true }, annotations: { future: true } });
    fs.files.set('sources.json', nonList);
    await expect(saveSources(fs, loaded, { version: 1, sources: [validSource], annotations: [] })).rejects.toMatchObject({
      code: 'unpreservable',
      message: 'sources.json was replaced while this one was open by a shelf whose sources and annotations fields are not lists. This build cannot save over it without dropping those values, so the save is refused until the fields are lists again.',
    });
    expect(fs.files.get('sources.json')).toBe(nonList);
    expect(fs.files.has('sources.json.bak.1')).toBe(false);
  });

  it('treats a version-1 JSON object without either shelf field as foreign', async () => {
    const fs = new MemoryFs();
    const foreign = JSON.stringify({ version: 1, findings: [] });
    fs.files.set('sources.json', foreign);
    const result = await loadSources(fs);
    expect(result).toMatchObject({ status: 'read-only', writable: false });
    expect(result.notices[0]?.code).toBe('foreign-file');
    expect(fs.files.get('sources.json')).toBe(foreign);
  });

  it('refuses to save over a shelf that became foreign while open and leaves it untouched', async () => {
    const fs = new MemoryFs();
    fs.files.set('sources.json', JSON.stringify({ version: 1, sources: [], annotations: [] }));
    const loaded = await loadSources(fs);
    const foreign = JSON.stringify({ version: 1, findings: [] });
    fs.files.set('sources.json', foreign);
    await expect(saveSources(fs, loaded, { version: 1, sources: [validSource], annotations: [] })).rejects.toMatchObject({
      code: 'read-only',
      message: 'sources.json is read-only because it was replaced by a file that is not a Caotang sources file while this one was open, and it cannot be saved over.',
    });
    expect(fs.files.get('sources.json')).toBe(foreign);
    expect(fs.files.has('sources.json.bak.1')).toBe(false);
  });

  it('refuses a non-writable load with an unknown notice in a sentence, never an empty message', async () => {
    const fs = new MemoryFs();
    const loaded = {
      status: 'read-only' as const,
      file: { version: 1 as const, sources: [], annotations: [] },
      notices: [{ code: 'future-notice', message: 'A reason a later build adds.' }],
      writable: false,
    };
    await expect(saveSources(fs, loaded, loaded.file)).rejects.toMatchObject({
      code: 'read-only',
      message: 'sources.json is read-only in this load, and it cannot be saved by this one.',
    });
  });

  it('keeps the readable entries of a shelf whose other field is not a list', async () => {
    const annotation = {
      id: 'h_0123456789',
      sourceId: validSource.id,
      kind: 'highlight',
      anchor: { address: { page: 0 }, from: 0, to: 1, exact: 'a', prefix: '', suffix: '', sourceSha: 's', textSha: 't' },
      origin: 'writer',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const fs = new MemoryFs();
    fs.files.set('sources.json', JSON.stringify({ version: 1, sources: { future: true }, annotations: [annotation] }));
    const result = await loadSources(fs);
    expect(result).toMatchObject({ status: 'loaded', writable: false });
    expect(result.file.annotations).toEqual([annotation]);
    expect(result.notices[0]?.message).toMatch(/still shows the entries it can read/);
    expect(result.notices[0]?.message).not.toMatch(/read-only/);
  });

  it('loads a non-list annotations field but refuses its save because saving it would drop the value', async () => {
    const fs = new MemoryFs();
    const original = JSON.stringify({ version: 1, sources: [], annotations: { future: true } });
    fs.files.set('sources.json', original);
    const result = await loadSources(fs);
    expect(result).toMatchObject({ status: 'loaded', writable: false });
    expect(result.notices[0]?.message).toMatch(/not a list/);
    await expect(saveSources(fs, result, result.file)).rejects.toMatchObject({
      code: 'unpreservable',
      message: expect.stringMatching(/^(?!.*read-only).*cannot save sources\.json without dropping that value/),
    });
    expect(fs.files.get('sources.json')).toBe(original);
  });
});

describe('source artifact files', () => {
  it('uses opaque flat project paths and refuses unsafe ids', () => {
    expect(sourceBytesPath('s_0123456789', 'pdf')).toBe('sources/s_0123456789.pdf');
    expect(sourceProjectionPath('s_0123456789')).toBe('sources/s_0123456789.text.json');
    expect(() => sourceBytesPath('../outside', 'pdf')).toThrow();
    expect(() => sourceBytesPath('s_0123456789', '../exe')).toThrow();
  });

  it('passes the original-bytes cap exactly and refuses one byte over it', async () => {
    const fs = new MemoryFs();
    const exact = new Uint8Array(32 * 1024 * 1024);
    await writeSourceBytes(fs, 's_0123456789', 'pdf', exact);
    expect((await readSourceBytes(fs, 's_0123456789', 'pdf')).byteLength).toBe(exact.byteLength);
    await expect(writeSourceBytes(fs, 's_0123456789', 'pdf', new Uint8Array(exact.byteLength + 1))).rejects.toThrow(/32 MB/);
  });

  it('writes and reads original bytes byte-for-byte', async () => {
    const fs = new MemoryFs();
    const bytes = new Uint8Array([0, 1, 2, 255]);
    await writeSourceBytes(fs, 's_0123456789', 'pdf', bytes);
    expect(await readSourceBytes(fs, 's_0123456789', 'pdf')).toEqual(bytes);
  });

  it('passes the projection cap exactly and refuses one byte over it', async () => {
    const cap = 16 * 1024 * 1024;
    const sized = (target: number) => {
      const projection = { version: 1 as const, extractor: 'test', pages: [{ width: 1, height: 1, lines: [''] }] };
      const baseLength = new TextEncoder().encode(`${JSON.stringify(projection, null, 2)}\n`).byteLength;
      projection.pages[0]!.lines[0] = 'x'.repeat(target - baseLength);
      expect(new TextEncoder().encode(`${JSON.stringify(projection, null, 2)}\n`).byteLength).toBe(target);
      return projection;
    };
    const fs = new MemoryFs();
    await writeReadingProjection(fs, 's_0123456789', sized(cap));
    await expect(writeReadingProjection(fs, 's_0123456789', sized(cap + 1))).rejects.toThrow(/16 MB/);
  });

  it('writes and reads a reading projection as pretty JSON', async () => {
    const fs = new MemoryFs();
    const projection = { version: 1 as const, extractor: 'test', pages: [{ width: 1, height: 1, lines: ['text'] }] };
    await writeReadingProjection(fs, 's_0123456789', projection);
    expect(fs.files.get('sources/s_0123456789.text.json')).toBe(`${JSON.stringify(projection, null, 2)}\n`);
    expect(await readReadingProjection(fs, 's_0123456789')).toEqual(projection);
  });
});

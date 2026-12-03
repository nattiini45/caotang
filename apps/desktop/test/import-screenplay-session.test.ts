/**
 * The reader session's screenplay reader (issue #389): Fountain and FDX parse in the preview Worker, FDX bytes decode the way XML
 * declares them, and undecodable or empty input comes back as a result rather than an exception. The parsers themselves are covered
 * in packages/screenplay.
 */
import { describe, expect, it } from 'vitest';

import { createReaderSession } from '../src/import-preview/reader-session.js';

const FOUNTAIN = ['Title: The Landing', '', '# Act One', '', 'INT. HARBOUR - DAY', '', 'Mara watches the ferry.'].join('\n');
const FDX = '<?xml version="1.0" encoding="UTF-16"?><FinalDraft DocumentType="Script" Version="3"><Content><Paragraph Type="Scene Heading"><Text>INT. CAFÉ - NIGHT</Text></Paragraph><Paragraph Type="Action"><Text>Rain.</Text></Paragraph></Content></FinalDraft>';

describe("the reader session's screenplay reader", () => {
  it('parses Fountain into sections and scenes', async () => {
    const session = createReaderSession();
    const bytes = new TextEncoder().encode(FOUNTAIN);
    await session({ kind: 'open', reader: 'screenplay', bytes, format: 'fountain' });
    const read = await session({ kind: 'read', reader: 'screenplay' });
    expect(read.kind).toBe('screenplay');
    if (read.kind !== 'screenplay' || !read.result.ok) return;
    expect(read.result.format).toBe('fountain');
    expect(read.result.script.nodes.map((node) => node.kind)).toEqual(['section', 'scene']);
  });

  it('decodes UTF-16 FDX before parsing it', async () => {
    const session = createReaderSession();
    const bytes = new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(FDX, 'utf16le')]));
    await session({ kind: 'open', reader: 'screenplay', bytes, format: 'fdx' });
    const read = await session({ kind: 'read', reader: 'screenplay' });
    expect(read.kind).toBe('screenplay');
    if (read.kind !== 'screenplay' || !read.result.ok) return;
    expect(read.result.format).toBe('fdx');
    expect(read.result.script.nodes.some((node) => node.kind === 'scene' && node.title.includes('CAFÉ'))).toBe(true);
  });

  it('returns undecoded for bytes the declared encoding cannot hold', async () => {
    const session = createReaderSession();
    await session({ kind: 'open', reader: 'screenplay', bytes: new Uint8Array([0xff, 0xfe, 0x00]), format: 'fdx' });
    const read = await session({ kind: 'read', reader: 'screenplay' });
    expect(read.kind).toBe('screenplay');
    if (read.kind !== 'screenplay') return;
    expect(read.result.ok).toBe(false);
    if (!read.result.ok) expect(read.result.error.code).toBe('undecoded');
  });

  it('returns empty for a blank Fountain file', async () => {
    const session = createReaderSession();
    await session({ kind: 'open', reader: 'screenplay', bytes: new TextEncoder().encode('  \n'), format: 'fountain' });
    const read = await session({ kind: 'read', reader: 'screenplay' });
    expect(read.kind).toBe('screenplay');
    if (read.kind !== 'screenplay') return;
    expect(read.result.ok).toBe(false);
    if (!read.result.ok) expect(read.result.error.code).toBe('empty');
  });
});

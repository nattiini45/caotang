import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { extractPdfProjection, PDFJS_EXTRACTOR, PdfExtractionError } from '../src/source-pdf/extract.js';
import { scanSourcePdfFixtureBytes, sourcePdfFixtureBytes } from './source-pdf/fixture.js';

async function fixtureDocument(bytes = sourcePdfFixtureBytes()) {
  const dir = join(process.cwd(), 'apps', 'desktop', 'node_modules', 'pdfjs-dist');
  const pdfjs = await import(/* @vite-ignore */ pathToFileURL(join(dir, 'legacy', 'build', 'pdf.mjs')).href);
  const task = pdfjs.getDocument({
    data: bytes,
    verbosity: 0,
    standardFontDataUrl: `${join(dir, 'standard_fonts')}/`,
    useSystemFonts: false,
  });
  return { document: await task.promise, destroy: () => task.destroy() };
}

describe('source PDF projection extraction', () => {
  it('extracts page lines, item boxes and document metadata', async () => {
    const { document, destroy } = await fixtureDocument();
    const extracted = await extractPdfProjection(document);

    expect(extracted.scan).toBe(false);
    expect(extracted.metadata).toEqual({ title: 'A Study', authors: ['Jane Doe', 'John Roe'], year: 2020 });
    expect(extracted.projection.extractor).toBe(PDFJS_EXTRACTOR);
    expect(extracted.projection.pages).toHaveLength(1);
    const page = extracted.projection.pages?.[0];
    expect(page?.width).toBe(612);
    expect(page?.height).toBe(792);
    expect(page?.lines).toEqual(['The first line of the page.', 'The second, with a hy-', 'phenated break.']);
    expect(page?.items).toHaveLength(3);
    expect(page?.items?.map((item) => item.text)).toEqual(['The first line of the page.', 'The second, with a hy-', 'phenated break.']);
    expect(page?.items?.map((item) => item.line)).toEqual([0, 1, 2]);
    for (const item of page?.items ?? []) {
      expect(item.x).toBeGreaterThanOrEqual(0);
      expect(item.y).toBeGreaterThanOrEqual(0);
      expect(item.x + item.w).toBeLessThanOrEqual(1);
      expect(item.y + item.h).toBeLessThanOrEqual(1);
    }
    await destroy();
  });

  it('keeps an image-only PDF as a scan with metadata and no projection text', async () => {
    const { document, destroy } = await fixtureDocument(scanSourcePdfFixtureBytes());
    const extracted = await extractPdfProjection(document);

    expect(extracted.scan).toBe(true);
    expect(extracted.metadata).toEqual({ title: 'A Scanned Study', authors: ['Scan Example'], year: 2020 });
    expect(extracted.projection.pages).toHaveLength(1);
    expect(extracted.projection.pages?.[0]?.lines).toEqual([]);
    await destroy();
  });

  it('places item boxes from a page view with a nonzero origin', async () => {
    const item = { str: 'x', width: 10, height: 10, transform: [10, 0, 0, 10, 75, 150], hasEOL: false };
    const document = {
      numPages: 1,
      getPage: async () => ({ view: [50, 100, 150, 300], getTextContent: async () => ({ items: [item] }) }),
    };
    const extracted = await extractPdfProjection(document);
    expect(extracted.projection.pages?.[0]?.items?.[0]).toMatchObject({ x: 0.25, y: 0.7, w: 0.1, h: 0.05 });
  });

  it('does not invent an empty line after a trailing end-of-line mark', async () => {
    const item = { str: 'x', width: 10, height: 10, transform: [10, 0, 0, 10, 10, 80], hasEOL: true };
    const document = {
      numPages: 1,
      getPage: async () => ({ view: [0, 0, 100, 100], getTextContent: async () => ({ items: [item] }) }),
    };
    const extracted = await extractPdfProjection(document);
    expect(extracted.projection.pages?.[0]?.lines).toEqual(['x']);
  });

  it('refuses a PDF over the page cap before reading pages', async () => {
    const document = { numPages: 2_001 };
    await expect(extractPdfProjection(document as never)).rejects.toMatchObject({ code: 'too-many-pages' });
  });

  it('refuses a projection over its byte cap', async () => {
    const { document, destroy } = await fixtureDocument();
    await expect(extractPdfProjection(document, { projectionBytes: 10 })).rejects.toBeInstanceOf(PdfExtractionError);
    await destroy();
  });
});

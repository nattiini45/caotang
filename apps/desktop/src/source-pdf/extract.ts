/**
 * PDF bytes → the source shelf's reading projection (sources-and-evidence.md §2.4/§3.1).
 *
 * This module is DOM-free so the reader Worker, a browser test and a Node test run the same extraction.
 * pdf.js owns parsing; this owns the projection contract: page lines for verification, plus the item
 * boxes the reader's text layer paints. Nothing here renders, fetches or evaluates PDF JavaScript.
 */

import type { ProjectionPage, ProjectionTextItem, ReadingProjection } from '@caotang/sources';

export const PDFJS_EXTRACTOR = 'pdfjs-6.4.299';
export const PDF_PAGE_CAP = 2_000;
export const PROJECTION_BYTE_CAP = 16 * 1024 * 1024;

export type PdfExtractionErrorCode = 'too-many-pages' | 'projection-too-large';

export class PdfExtractionError extends Error {
  override readonly name = 'PdfExtractionError';
  constructor(
    readonly code: PdfExtractionErrorCode,
    message: string,
  ) {
    super(message);
  }
}

interface TextItemLike {
  readonly str?: unknown;
  readonly width?: unknown;
  readonly height?: unknown;
  readonly transform?: unknown;
  readonly hasEOL?: unknown;
}

interface PageLike {
  readonly view?: unknown;
  getTextContent(): Promise<{ readonly items: readonly unknown[] }>;
}

/** The small part of pdf.js's document interface extraction uses. */
export interface PdfDocumentLike {
  readonly numPages: number;
  getPage(pageNumber: number): Promise<PageLike>;
  getMetadata?(): Promise<{ readonly info?: unknown }>;
}

export interface SourcePdfMetadata {
  readonly title?: string;
  readonly authors?: readonly string[];
  readonly year?: number;
}

export interface SourcePdfExtraction {
  readonly projection: ReadingProjection;
  readonly metadata: SourcePdfMetadata;
  /** True when the whole document carries no selectable text; the source is kept but cannot be quoted. */
  readonly scan: boolean;
}

export interface ExtractPdfOptions {
  readonly maxPages?: number;
  readonly projectionBytes?: number;
}

function numberOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function viewBox(view: unknown): { x0: number; y0: number; width: number; height: number } {
  if (Array.isArray(view)) {
    const x0 = numberOf(view[0]) ?? 0;
    const y0 = numberOf(view[1]) ?? 0;
    const width = (numberOf(view[2]) ?? x0) - x0;
    const height = (numberOf(view[3]) ?? y0) - y0;
    if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) return { x0, y0, width, height };
  }
  return { x0: 0, y0: 0, width: 0, height: 0 };
}

function rounded(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

interface PdfTextItem {
  readonly str: string;
  readonly width: number;
  readonly height: number;
  readonly transform: number[];
  readonly hasEOL: boolean;
}

function textItems(items: readonly unknown[]): PdfTextItem[] {
  return items.flatMap((raw) => {
    if (typeof raw !== 'object' || raw === null) return [];
    const item = raw as TextItemLike;
    if (typeof item.str !== 'string' || item.str === '') return [];
    const width = numberOf(item.width);
    const height = numberOf(item.height);
    const transform = Array.isArray(item.transform) ? item.transform.map((entry) => numberOf(entry) ?? 0) : [];
    if (width === undefined || height === undefined || transform.length < 6) return [];
    return [{ str: item.str, width, height, transform, hasEOL: item.hasEOL === true }];
  });
}

function extractPage(items: readonly unknown[], box: { x0: number; y0: number; width: number; height: number }): { lines: string[]; items: ProjectionTextItem[] } {
  const lines: string[] = [];
  const boxes: ProjectionTextItem[] = [];
  let text = '';
  let line = 0;
  let previous: { x: number; y: number; end: number; height: number; hasEOL: boolean } | null = null;
  const finish = () => {
    lines.push(text);
    text = '';
    line += 1;
    previous = null;
  };

  for (const item of textItems(items)) {
    const x = item.transform[4] ?? 0;
    const y = item.transform[5] ?? 0;
    const baselineJump = previous !== null && Math.abs(y - previous.y) > Math.max(2, item.height * 0.35);
    if (previous !== null && (previous.hasEOL || baselineJump)) finish();
    if (previous !== null && text !== '' && !/[\s-]$/u.test(text) && !/^\s/u.test(item.str)) {
      const gap = x - previous.end;
      if (gap > Math.max(0.5, item.height * 0.08)) text += ' ';
    }
    text += item.str;
    boxes.push({
      line,
      text: item.str,
      x: rounded((x - box.x0) / box.width),
      y: rounded((box.y0 + box.height - y - item.height) / box.height),
      w: rounded(item.width / box.width),
      h: rounded(item.height / box.height),
    });
    previous = { x, y, end: x + item.width, height: item.height, hasEOL: item.hasEOL };
  }
  if (text !== '' || lines.length > 0) lines.push(text);
  return { lines, items: boxes };
}

function metadataText(info: unknown, key: string): string | undefined {
  if (typeof info !== 'object' || info === null) return undefined;
  const value = (info as Record<string, unknown>)[key];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function metadataOf(info: unknown): SourcePdfMetadata {
  const title = metadataText(info, 'Title');
  const authorText = metadataText(info, 'Author');
  const authors = authorText?.split(/\s*(?:;|,|\s+and\s+)\s*/u).map((author) => author.trim()).filter((author) => author !== '');
  const creation = metadataText(info, 'CreationDate');
  const yearMatch = /^D:(\d{4})/u.exec(creation ?? '');
  const year = yearMatch === null ? undefined : Number.parseInt(yearMatch[1] ?? '', 10);
  return {
    ...(title === undefined ? {} : { title }),
    ...(authors === undefined || authors.length === 0 ? {} : { authors }),
    ...(year === undefined || !Number.isInteger(year) ? {} : { year }),
  };
}

/** Extract one document. The caller owns the document and destroys it; a scan is data, not an error. */
export async function extractPdfProjection(document: PdfDocumentLike, options: ExtractPdfOptions = {}): Promise<SourcePdfExtraction> {
  const maxPages = options.maxPages ?? PDF_PAGE_CAP;
  if (document.numPages > maxPages) throw new PdfExtractionError('too-many-pages', 'too-many-pages');
  const pages: ProjectionPage[] = [];
  let anyText = false;
  for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
    const page = await document.getPage(pageNumber);
    const box = viewBox(page.view);
    const extracted = extractPage((await page.getTextContent()).items, box);
    const { width, height } = box;
    if (extracted.lines.some((line) => /\S/u.test(line))) anyText = true;
    pages.push({ width, height, lines: extracted.lines, items: extracted.items });
  }
  const projection: ReadingProjection = { version: 1, extractor: PDFJS_EXTRACTOR, pages };
  const byteLength = new TextEncoder().encode(JSON.stringify(projection)).byteLength;
  const cap = options.projectionBytes ?? PROJECTION_BYTE_CAP;
  if (byteLength > cap) throw new PdfExtractionError('projection-too-large', 'projection-too-large');
  const metadata = document.getMetadata === undefined ? {} : metadataOf((await document.getMetadata()).info);
  return { projection, metadata, scan: !anyText };
}

import { joined, type ProjectionBlock, type Source, type SourceAnnotation } from '@caotang/sources';

/** The kinds a chosen file can be on the shelf: the file extension picks the reader from this table. */
export type ShelfFileKind = 'pdf' | 'text' | 'html' | 'epub' | 'rtf' | 'docx' | 'odt';

/** The kind the shelf reads a chosen file as, from its name (and its type for a PDF); undefined means the shelf does not accept it. */
export function sourceKindOfFile(file: { readonly name: string; readonly type?: string }): ShelfFileKind | undefined {
  const name = file.name.toLowerCase();
  if (name.endsWith('.pdf') || file.type === 'application/pdf') return 'pdf';
  if (/\.(?:txt|text|md)$/u.test(name)) return 'text';
  if (/\.x?html?$/u.test(name)) return 'html';
  if (name.endsWith('.epub')) return 'epub';
  if (name.endsWith('.rtf')) return 'rtf';
  if (name.endsWith('.docx')) return 'docx';
  if (name.endsWith('.odt')) return 'odt';
  return undefined;
}

export interface SourceShelfRow {
  readonly source: Source;
  readonly annotations: number;
}

export type SourceShelfFilter =
  | { readonly kind: 'all' }
  | { readonly kind: 'tag'; readonly tag: string }
  | { readonly kind: 'no-annotations' };

function folded(text: string): string {
  return text.toLocaleLowerCase();
}

function searchText(source: Source): string {
  return folded([
    source.title,
    ...(source.authors ?? []),
    ...(source.year === undefined ? [] : [String(source.year)]),
    ...(source.tags ?? []),
    source.origin.fileName ?? '',
  ].join('\n'));
}

/** The shelf rows in their default order: newest first, with a small folded-text filter. */
export function sourceShelfRows(
  sources: readonly Source[],
  annotations: readonly SourceAnnotation[],
  query: string,
  filter: SourceShelfFilter = { kind: 'all' },
): SourceShelfRow[] {
  const wanted = folded(query.trim()).split(/\s+/u).filter((part) => part !== '');
  const counts = new Map<string, number>();
  for (const annotation of annotations) counts.set(annotation.sourceId, (counts.get(annotation.sourceId) ?? 0) + 1);
  return [...sources]
    .sort((a, b) => b.addedAt.localeCompare(a.addedAt) || a.id.localeCompare(b.id))
    .filter((source) => wanted.length === 0 || wanted.every((part) => searchText(source).includes(part)))
    .map((source) => ({ source, annotations: counts.get(source.id) ?? 0 }))
    .filter((row) => {
      if (filter.kind === 'tag') return (row.source.tags ?? []).includes(filter.tag);
      if (filter.kind === 'no-annotations') return row.annotations === 0;
      return true;
    });
}

/** The import result shapes of one file and a batch, reduced to the rows the shelf selects and reports. */
export function importedSourceRows(result: unknown): readonly { readonly sourceId: string; readonly outcome: string; readonly scan: boolean }[] {
  if (typeof result !== 'object' || result === null) return [];
  const value = result as { sourceId?: unknown; outcome?: unknown; scan?: unknown; items?: unknown };
  if (typeof value.sourceId === 'string') {
    return [{ sourceId: value.sourceId, outcome: String(value.outcome), scan: value.scan === true }];
  }
  if (!Array.isArray(value.items)) return [];
  return value.items.flatMap((item) => {
    if (typeof item !== 'object' || item === null) return [];
    const row = item as { sourceId?: unknown; outcome?: unknown; scan?: unknown };
    return typeof row.sourceId === 'string' ? [{ sourceId: row.sourceId, outcome: String(row.outcome), scan: row.scan === true }] : [];
  });
}

/** Whether a projection has enough shape for the PDF reader or the block reader and shelf search; project files are untrusted input. */
export function readableProjection(value: unknown): { readonly pages?: readonly { readonly width: number; readonly height: number; readonly lines: readonly string[]; readonly items?: readonly { readonly line: number; readonly text: string; readonly x: number; readonly y: number; readonly w: number; readonly h: number }[] }[]; readonly blocks?: readonly ProjectionBlock[] } | null {
  if (typeof value !== 'object' || value === null || (value as { version?: unknown }).version !== 1) return null;
  const pages = (value as { pages?: unknown }).pages;
  if (pages !== undefined) {
    if (!Array.isArray(pages)) return null;
    for (const page of pages) {
      if (typeof page !== 'object' || page === null) return null;
      const candidate = page as { width?: unknown; height?: unknown; lines?: unknown; items?: unknown };
      if (typeof candidate.width !== 'number' || typeof candidate.height !== 'number' || !Array.isArray(candidate.lines) || candidate.lines.some((line) => typeof line !== 'string')) return null;
      if (candidate.items !== undefined) {
        if (!Array.isArray(candidate.items)) return null;
        for (const item of candidate.items) {
          if (typeof item !== 'object' || item === null) return null;
          const box = item as { line?: unknown; text?: unknown; x?: unknown; y?: unknown; w?: unknown; h?: unknown };
          if (typeof box.line !== 'number' || typeof box.text !== 'string' || ![box.x, box.y, box.w, box.h].every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
        }
      }
    }
  }
  const blocks = (value as { blocks?: unknown }).blocks;
  if (blocks !== undefined) {
    if (!Array.isArray(blocks)) return null;
    for (const block of blocks) {
      if (typeof block !== 'object' || block === null) return null;
      const candidate = block as { id?: unknown; lines?: unknown; heading?: unknown };
      if (typeof candidate.id !== 'string' || candidate.id === '' || !Array.isArray(candidate.lines) || candidate.lines.some((line) => typeof line !== 'string')) return null;
      if (candidate.heading !== undefined && (typeof candidate.heading !== 'number' || !Number.isFinite(candidate.heading))) return null;
    }
  }
  return value as never;
}

/** Shelf-wide passage search: the matching over one source's projection pages, shared by the shelf view and tested pure. */
export interface ShelfPassageHit {
  readonly sourceId: string;
  /** The passage's address as the anchor addresses use it: a 0-based page index for a PDF, the block id for an imported kind. */
  readonly address: { readonly page: number } | { readonly block: string };
  readonly snippet: string;
}

interface ProjectionPageLike {
  readonly lines: readonly string[];
}

function joinedText(lines: readonly string[]): string {
  return lines.join('\n');
}

function dehyphenated(text: string): string {
  return text.replace(/-\n/gu, '');
}

function matches(page: ProjectionPageLike, wanted: string): boolean {
  const text = joinedText(page.lines).toLocaleLowerCase();
  return text.includes(wanted) || dehyphenated(text).includes(wanted);
}

function snippetOf(page: ProjectionPageLike, wanted: string): string {
  const direct = page.lines.find((line) => line.toLocaleLowerCase().includes(wanted));
  return (direct ?? page.lines[0] ?? '').trim();
}

/** One hit per matching page of one source's projection — the same granularity the reader's find-in-source answers. */
export function searchProjectionPages(sourceId: string, pages: readonly ProjectionPageLike[], query: string): readonly ShelfPassageHit[] {
  const wanted = query.trim().toLocaleLowerCase();
  if (wanted === '') return [];
  return pages.flatMap((page, index) => matches(page, wanted) ? [{ sourceId, address: { page: index }, snippet: snippetOf(page, wanted) }] : []);
}

/** One hit per matching block of a block projection, addressed by the block's id so the reader can scroll to it. Matching and snippets use the same joined form the reader displays, with the query normalized the same way. */
export function searchProjectionBlocks(sourceId: string, blocks: readonly { readonly id: string; readonly lines: readonly string[] }[], query: string): readonly ShelfPassageHit[] {
  const wanted = joined([query.trim()]).toLocaleLowerCase();
  if (wanted === '') return [];
  return blocks.flatMap((block) => {
    const text = joined(block.lines);
    return text.toLocaleLowerCase().includes(wanted) ? [{ sourceId, address: { block: block.id }, snippet: text.trim() }] : [];
  });
}

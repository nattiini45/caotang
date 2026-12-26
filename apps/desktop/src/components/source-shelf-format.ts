/** Writer-facing numbers and metadata lines shared by the Sources shelf list and its reader. */

import { plural, t } from '@lingui/core/macro';

import type { Source } from '@caotang/sources';

import { OfficeImportError } from '../app/source-office-error.js';

/* lingui-set comment="The Sources shelf and PDF reader. count is a number of sources, pages or annotations." */

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The writer-facing message for a file that could not be staged, in the active language for an Office reader failure. */
export function sourceImportErrorText(error: unknown): string {
  if (error instanceof OfficeImportError) {
    switch (error.kind) {
      case 'not-docx':
        return t`This is not a Word .docx file. In Word, choose Save As and the .docx format; a .doc file cannot be read.`;
      case 'empty-docx':
        return t`This Word file has no text.`;
      case 'not-odt':
        return t`This is not an OpenDocument text file. In LibreOffice, choose Save As and the .odt format.`;
      case 'empty-odt':
        return t`This OpenDocument file has no text.`;
    }
  }
  return errorText(error);
}

export function countPages(count: number): string {
  return t`${plural(count, { one: '# page', other: '# pages' })}`;
}

export function countAnnotations(count: number): string {
  return t`${plural(count, { one: '# annotation', other: '# annotations' })}`;
}

export function metadataLine(source: Source): string {
  const parts = [...(source.authors ?? [])];
  if (source.year !== undefined) parts.push(String(source.year));
  return parts.join(' · ');
}

export function pageCount(source: Source): number | undefined {
  return source.text?.pages;
}

/** The one-line report a finished source import gives, in the shelf's own words. */
export function importOutcomeText(rows: readonly { readonly outcome: string; readonly scan: boolean }[]): string {
  const imported = rows.filter((row) => row.outcome === 'imported').length;
  const existing = rows.length - imported;
  const scans = rows.filter((row) => row.scan).length;
  const parts: string[] = [];
  if (imported > 0) parts.push(t`${plural(imported, { one: 'Imported # source.', other: 'Imported # sources.' })}`);
  if (existing > 0) parts.push(t`${plural(existing, { one: '# file was already on the shelf.', other: '# files were already on the shelf.' })}`);
  if (scans > 0) parts.push(t`${plural(scans, { one: '# PDF has no selectable text.', other: '# PDFs have no selectable text.' })}`);
  return parts.join(' ');
}

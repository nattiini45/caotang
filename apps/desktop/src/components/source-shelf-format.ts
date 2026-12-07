/** Writer-facing numbers and metadata lines shared by the Sources shelf list and its reader. */

import { plural, t } from '@lingui/core/macro';

import type { Source } from '@caotang/sources';

/* lingui-set comment="The Sources shelf and PDF reader. count is a number of sources, pages or annotations." */

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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

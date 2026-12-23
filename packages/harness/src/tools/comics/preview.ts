/**
 * The plan-card preview shapes of the comic tools (comics.md §3.2): one union under a `kind` discriminator,
 * all JSON-safe before/after data the app renders.
 */

import type { DeriveTotals } from '@caotang/comic';

/** A named node the card shows: its id and its human title. */
export interface ComicNodeRef {
  readonly id: string;
  readonly title: string;
}

/** One page of a derive card: the stored value before and after, and what the plan did to it. */
export interface ComicDerivePagePreview {
  readonly number: number;
  /** The page node's id, or null for a page the derive creates. */
  readonly pageId: string | null;
  readonly title: string;
  readonly created: boolean;
  readonly changed: boolean;
  readonly before: Record<string, unknown> | null;
  readonly after: Record<string, unknown>;
  readonly panels: number;
  readonly lines: number;
  readonly placed: number;
  readonly updated: number;
  readonly removed: number;
}

/** The derive card: every page before and after, plus the script link change. */
export interface ComicDerivePreview {
  readonly kind: 'comic-derive';
  readonly book: ComicNodeRef;
  readonly script: ComicNodeRef & { readonly revision: number };
  /** The book's script link before the derive and after it (the script's id; the derive sets it when the book had none). */
  readonly link: { readonly before: string | null; readonly after: string };
  readonly pages: readonly ComicDerivePagePreview[];
  readonly totals: DeriveTotals;
}

/** The letter card: the whole page before and after. */
export interface ComicLetterPreview {
  readonly kind: 'comic-letter';
  readonly book: ComicNodeRef;
  readonly page: ComicNodeRef & { readonly number: number };
  readonly script: ComicNodeRef & { readonly revision: number };
  readonly panel?: number;
  readonly line?: number;
  readonly before: Record<string, unknown> | null;
  readonly after: Record<string, unknown>;
  readonly changed: boolean;
  readonly placed: number;
  readonly updated: number;
  readonly lines: number;
}

/** One page's coverage change in a scriptFromPages card: this script's covered lines before and after. */
export interface ComicScriptCoveragePreview {
  readonly number: number;
  readonly pageId: string;
  readonly before: number;
  readonly after: number;
}

/** The scriptFromPages card: the whole script before and after, plus the link and coverage changes. */
export interface ComicScriptFromPagesPreview {
  readonly kind: 'comic-script-from-pages';
  readonly book: ComicNodeRef;
  /** The link before and after; `after` is null when the command creates the script document, which `created` says. */
  readonly link: { readonly before: string | null; readonly after: string | null; readonly created: boolean };
  readonly script: { readonly id: string | null; readonly title: string; readonly revision: number | null };
  readonly body: { readonly before: string | null; readonly after: string };
  readonly lines: number;
  readonly coverage: { readonly pages: readonly ComicScriptCoveragePreview[]; readonly before: number; readonly after: number };
}

/** What the plan card shows for a comic tool, before anything runs. */
export type ComicPreview = ComicDerivePreview | ComicLetterPreview | ComicScriptFromPagesPreview;

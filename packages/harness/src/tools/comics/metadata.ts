/**
 * The comic tools' names and registry metadata rows (comics.md §3.2). `metadata.ts` joins the names into
 * `ToolName` and the rows into the registry table.
 */

// i18n: model-facing

import type { ToolMetadata } from '../../metadata.js';
import { AUTO_SENTENCE, CONFIRM_SENTENCE } from '../row-text.js';

export const COMIC_TOOL_NAMES = ['comic.derive', 'comic.letter', 'comic.scriptFromPages'] as const;

export type ComicToolName = (typeof COMIC_TOOL_NAMES)[number];

/** A metadata row in `ToolMetadata`'s shape, named by a comic tool until `metadata.ts` adds the names to `ToolName`. */
export type ComicToolMetadata = Omit<ToolMetadata, 'name' | 'targets'> & { readonly name: ComicToolName };

export const COMIC_TOOL_METADATA: readonly ComicToolMetadata[] = [
  {
    name: 'comic.derive',
    risk: 'write-confirm',
    undoable: true,
    response_token_cap: 2000,
    descriptionVersion: 1,
    description: `Derive a comic book’s pages — panels, balloon text and fresh script anchors — from a comic script, as one card that shows every page before and after, including the pages it creates and the script link it sets when the book has none. Name the book by title or id, and the script by title or id (default: the script the book links). The script’s revision and the complete current value of every page are read from the project and guard the write, so a page or script changed since was read is refused, never overwritten. It generates no picture and never changes one a panel holds. ${CONFIRM_SENTENCE}`,
    surface: 'extension',
    load: 'deferred',
    keywords: ['comic', 'derive', 'script', 'pages', 'panels', 'balloons', 'full script'],
  },
  {
    name: 'comic.letter',
    risk: 'write-auto',
    undoable: true,
    response_token_cap: 1500,
    descriptionVersion: 1,
    description: `Letter one page of a comic book from the book’s linked script: place a balloon for each of the script page’s lettering lines and update the balloons it already covers, optionally narrowed to one panel (panel, counted from 1) and one line of it (line). Name the book and the page by title or id. The script’s revision and the page’s complete current value are read from the project and guard the write, so a change made since was read is refused, never overwritten. It never adds or moves a panel and never removes a balloon. ${AUTO_SENTENCE}`,
    surface: 'extension',
    load: 'deferred',
    keywords: ['comic', 'letter', 'lettering', 'balloons', 'script', 'page', 'panel', 'line'],
  },
  {
    name: 'comic.scriptFromPages',
    risk: 'write-confirm',
    undoable: true,
    response_token_cap: 2000,
    descriptionVersion: 1,
    description: `Write a comic book’s comic-script document from its pages (the Marvel method): every balloon becomes a script line, and a fresh anchor for each line is captured into the covering panel. A book with no script gets a new script document and the link in the same undo group; a book that has one updates it against the revision read. The card shows the whole script before and after plus the link and coverage changes. Name the book by title or id. ${CONFIRM_SENTENCE}`,
    surface: 'extension',
    load: 'deferred',
    keywords: ['comic', 'script', 'marvel', 'pages', 'write script', 'from pages', 'coverage'],
  },
];

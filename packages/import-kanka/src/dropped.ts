/**
 * The Kanka HTML-loss counter (#293): the empty count of everything the shared XHTML walker dropped from an HTML
 * fragment, and adding one fragment's counts into the campaign's. Shared by the page builder and the reader so the
 * campaign's `dropped` total is counted exactly the same way in both places.
 */

import type { HtmlDropped } from '@caotang/import-html';

export const EMPTY_DROPPED: HtmlDropped = { scripts: 0, styles: 0, iframes: 0, forms: 0, eventAttrs: 0, unsafeLinks: 0, media: 0 };

export const addDropped = (into: HtmlDropped, from: HtmlDropped): void => {
  into.scripts += from.scripts;
  into.styles += from.styles;
  into.iframes += from.iframes;
  into.eventAttrs += from.eventAttrs;
  into.unsafeLinks += from.unsafeLinks;
  into.media += from.media;
};

/// <reference types="vite/client" />
/**
 * The citation style set, read in the browser (csl.md §14): the six shipped styles and the two locale files, each fetched from this
 * app's own origin. The `?url` imports make Vite emit each as an asset of its own, so the Content-Security-Policy needs no change and
 * no CDN is involved, and each import is dynamic and sits inside the reader, so neither the URL module nor the file is fetched until a
 * compile whose recipe names a citation style asks for it.
 *
 * A style Node reads from the package is read here from the app's origin; `@caotang/csl/node` is the other half.
 */

import type { StyleFileReader } from '@caotang/csl';

/** Where each file of the style set is served from, resolved on first ask and kept. */
const URLs: Readonly<Record<string, () => Promise<string>>> = {
  'styles/apa.csl': async () => (await import('@caotang/csl/styles/apa.csl?url')).default,
  'styles/chicago-author-date.csl': async () => (await import('@caotang/csl/styles/chicago-author-date.csl?url')).default,
  'styles/chicago-notes-bibliography.csl': async () => (await import('@caotang/csl/styles/chicago-notes-bibliography.csl?url')).default,
  'styles/din-1505-2.csl': async () => (await import('@caotang/csl/styles/din-1505-2.csl?url')).default,
  'styles/harvard-cite-them-right.csl': async () => (await import('@caotang/csl/styles/harvard-cite-them-right.csl?url')).default,
  'styles/oscola.csl': async () => (await import('@caotang/csl/styles/oscola.csl?url')).default,
  'styles/locales/locales-en-US.xml': async () => (await import('@caotang/csl/styles/locales/locales-en-US.xml?url')).default,
  'styles/locales/locales-de-DE.xml': async () => (await import('@caotang/csl/styles/locales/locales-de-DE.xml?url')).default,
};

/**
 * Reads one file of the style set from this origin. A path the set does not hold is refused by name rather than fetched, so the
 * only files a compile can reach are the eight it ships.
 */
export const readCitationStyle: StyleFileReader = async (path) => {
  const url = URLs[path];
  if (url === undefined) throw new Error(`${path} is not a file of the citation style set`);
  const response = await fetch(await url());
  if (!response.ok) throw new Error(`${path} answered ${String(response.status)}`);
  return response.text();
};

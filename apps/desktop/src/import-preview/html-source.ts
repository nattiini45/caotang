/**
 * **Import HTML…** through the shared preview (import-html.md, issue #299): the HTML reader (`@caotang/import-html`)
 * turns a saved page or a Google Docs web-page zip into blocks with its own XHTML walker, and the splitter source shows
 * them. Scripts, styles and event handlers are dropped and counted; remote images are listed, not fetched. Nothing is
 * written until Import, which commits one `binder.importTree`.
 *
 * The reader runs in the preview's `'self'` Worker host (reader-host.ts). Loaded on first use by the Import HTML action
 * (ManuscriptImport.tsx), with the reader host and the splitter, so the first load carries neither.
 */
/* lingui-set comment="The HTML import. Interpolated values: file (the file's name), count (pictures), size (megabytes)" */

import { plural, t } from '@lingui/core/macro';
import type { HtmlError } from '@caotang/import-html';

import { formatCount } from '../i18n/locale.js';
import type { ImportPreviewSource } from './model.js';
import type { ReaderOpen } from './reader-protocol.js';
import { documentParts, picturesOption, readerCache, replyValue, reportList } from './source-factory.js';
import { splitterPreviewSource } from './splitter-source.js';

export const HTML_OPTIONS = { pictures: 'pictures' } as const;

/** Why the reader stopped, in words. */
export function htmlErrorText(error: HtmlError): string {
  switch (error.kind) {
    case 'ask-encoding':
      return t`Unknown encoding. Save it as UTF-8 and import again.`;
    case 'too-large':
      return t`It is larger than an HTML import reads.`;
    case 'too-many-lines':
      return t`It has more lines than an HTML import reads.`;
    case 'no-html':
      return t`It holds no HTML page.`;
    case 'not-xml':
      return t`Its markup is not well-formed XML; it cannot be read.`;
    case 'archive':
      return error.message;
  }
}

/**
 * Why a file of this size is not read at all, before its bytes are loaded; undefined when the reader takes it. `maxBytes` is the
 * cap for what was picked: the text reader's for a page, the archive's for a web-page zip.
 */
export function htmlSizeRefusal(fileName: string, size: number, maxBytes: number): string | undefined {
  if (size <= maxBytes) return undefined;
  return t`${{ file: fileName }} is too large to import as HTML (${{ limit: formatCount(Math.round(maxBytes / (1024 * 1024))) }} MB max).`;
}

/** A saved HTML page or a web-page zip in the preview, read in the Worker. */
function makeHtmlSource(fileName: string, open: ReaderOpen): ImportPreviewSource {
  const cache = readerCache({
    fileName,
    open,
    read: async (host, _settings, signal) => replyValue(await host.read({ kind: 'read', reader: 'html' }, signal), 'html', t`It is not an HTML import.`, htmlErrorText),
  });
  const parts = documentParts(cache, HTML_OPTIONS.pictures);

  return splitterPreviewSource({
    fileName,
    ...parts,
    readerOptions: () => picturesOption(HTML_OPTIONS.pictures, parts.pictures()),
    report: () => {
      const read = cache.current();
      if (read === null) return [];
      const dropped: string[] = [];
      const scripts = read.dropped.scripts;
      const styles = read.dropped.styles;
      const iframes = read.dropped.iframes;
      const forms = read.dropped.forms;
      const eventAttrs = read.dropped.eventAttrs;
      const unsafeLinks = read.dropped.unsafeLinks;
      // Each line shares its tail across the plural, so the catalogue stores the words once, not once per form.
      if (scripts > 0) dropped.push(t`${plural(scripts, { one: '# script', other: '# scripts' })} removed.`);
      if (styles > 0) dropped.push(t`${plural(styles, { one: '# stylesheet', other: '# stylesheets' })} dropped; only alignment, bold and page breaks are kept.`);
      if (iframes > 0) dropped.push(t`${plural(iframes, { one: '# iframe', other: '# iframes' })} removed.`);
      if (forms > 0) dropped.push(t`${plural(forms, { one: '# form control', other: '# form controls' })} removed.`);
      if (eventAttrs > 0) dropped.push(t`${plural(eventAttrs, { one: '# event handler', other: '# event handlers' })} removed.`);
      if (unsafeLinks > 0) dropped.push(t`${plural(unsafeLinks, { one: '# unsafe link', other: '# unsafe links' })} kept text only.`);
      const remote = read.remoteImages.length;
      return [
        ...reportList(t`HTML safety`, t`What the import removed`, dropped),
        ...reportList(t`Remote pictures`, t`What was not downloaded`, remote > 0 ? [t`${plural(remote, { one: '# picture', other: '# pictures' })} on the internet not downloaded.`] : []),
      ];
    },
  });
}

/** A single saved `.html` page. */
export function htmlPreviewSource(fileName: string, bytes: Uint8Array): ImportPreviewSource {
  return makeHtmlSource(fileName, { kind: 'open', reader: 'html', bytes, fileName });
}

/** A Google Docs "Web page" zip (one `.html` plus its images). */
export function htmlZipPreviewSource(fileName: string, bytes: Uint8Array): ImportPreviewSource {
  return makeHtmlSource(fileName, { kind: 'open', reader: 'html-zip', bytes });
}

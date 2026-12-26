/**
 * The two-chapter EPUB the source shelf's epub tests share, written as a real zip with the store's own engine.
 * Chapter one's script element proves the walker's rule: a script never runs and its text never reaches the projection.
 */

import { loadZipEngine } from '@caotang/store';

const enc = new TextEncoder();

const page = (body: string): string =>
  `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body>${body}</body></html>`;

export async function sourceEpubFixtureBytes(): Promise<Uint8Array> {
  const { zipSync } = await loadZipEngine();
  const files: Record<string, string> = {
    'mimetype': 'application/epub+zip',
    'META-INF/container.xml':
      '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    'OEBPS/content.opf':
      '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">' +
      '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>The Harbour Letters</dc:title><dc:creator>Mara Vale</dc:creator><dc:language>en</dc:language></metadata>' +
      '<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>' +
      '<item id="c1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>' +
      '<item id="c2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/></manifest>' +
      '<spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>',
    'OEBPS/nav.xhtml': page(
      '<nav epub:type="toc" xmlns:epub="http://www.idpf.org/2007/ops"><ol><li><a href="text/ch1.xhtml">Chapter One</a></li><li><a href="text/ch2.xhtml">Chapter Two</a></li></ol></nav>',
    ),
    'OEBPS/text/ch1.xhtml': page(
      '<h1>Chapter One</h1><p>The harbour letters began in spring.</p><p>Mara kept them in a tin box.</p><script>alert("never runs")</script>',
    ),
    'OEBPS/text/ch2.xhtml': page('<h1>Chapter Two</h1><p>By winter the tin box was full.</p>'),
  };
  const entries: Record<string, Uint8Array> = {};
  for (const [name, content] of Object.entries(files)) entries[name] = enc.encode(content);
  return zipSync(entries);
}

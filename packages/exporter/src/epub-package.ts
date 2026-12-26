/**
 * The EPUB package and navigation documents (exporter.md §3a, epub-metadata.md): META-INF/container.xml, OEBPS/content.opf
 * (metadata floor, manifest, spine), the EPUB 3 nav.xhtml contents with its landmarks, and the EPUB 2 toc.ncx. It reads
 * the file names, sections and escape `epub-xhtml.ts` defines, and `render-epub.ts` packs its files into the ZIP.
 */

import { boilerplateOf, contentsHeading } from './render-input.js';
import {
  COVER_PAGE_FILE,
  ENDNOTES_FILE,
  NAV_FILE,
  TITLE_PAGE_FILE,
  coverHref,
  escapeXml,
  xhtmlPage,
  type EpubCover,
  type EpubInput,
  type Section,
} from './epub-xhtml.js';

export const OPF_PATH = 'OEBPS/content.opf';

/** One contents entry and the entries nested under it: a part's chapters. */
interface NavNode {
  readonly section: Section;
  readonly index: number;
  readonly children: NavNode[];
}

/**
 * The sections as a tree for the contents: a section goes under the nearest section before it with a lower level, so a part's
 * chapters nest in its entry and a prologue after the parts is a top-level entry again. A book without parts is a flat list.
 */
function navTree(sections: readonly Section[]): NavNode[] {
  const roots: NavNode[] = [];
  const open: NavNode[] = [];
  sections.forEach((section, index) => {
    const node: NavNode = { section, index, children: [] };
    while (open.length > 0 && (open[open.length - 1]?.section.level ?? 0) >= section.level) open.pop();
    const parent = open[open.length - 1];
    if (parent === undefined) roots.push(node);
    else parent.children.push(node);
    open.push(node);
  });
  return roots;
}

function navDepth(nodes: readonly NavNode[]): number {
  return nodes.reduce((deepest, node) => Math.max(deepest, 1 + navDepth(node.children)), 0);
}

// -- container and package ----------------------------------------------------

export function containerXml(): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">',
    '  <rootfiles>',
    `    <rootfile full-path="${OPF_PATH}" media-type="application/oebps-package+xml"/>`,
    '  </rootfiles>',
    '</container>',
    '',
  ].join('\n');
}

/** The file a cover is written to: `cover.<ext>` at the top of the content folder, the name the manifest item points at. */
export function coverPath(cover: EpubCover): string {
  return `OEBPS/${coverHref(cover)}`;
}

export function packageOpf(input: EpubInput, sections: readonly Section[], titlePage: boolean, hasEndnotes: boolean): string {
  const lang = escapeXml(input.language);
  const manifest: string[] = [
    '    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
    '    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>',
  ];
  if (input.cover !== undefined) {
    manifest.push(
      `    <item id="cover-image" href="cover.${escapeXml(input.cover.extension)}" media-type="${escapeXml(input.cover.mime)}" properties="cover-image"/>`,
    );
    manifest.push(`    <item id="cover-page" href="${COVER_PAGE_FILE}" media-type="application/xhtml+xml"/>`);
  }
  // Every embedded figure is a manifest item (pictures.md §4). The id is positional, so a file name never has to be a valid XML id.
  (input.figures?.images ?? []).forEach((image, index) => {
    manifest.push(`    <item id="image-${index + 1}" href="images/${escapeXml(image.name)}" media-type="${escapeXml(image.mime)}"/>`);
  });
  const spine: string[] = [];
  if (input.cover !== undefined) spine.push('    <itemref idref="cover-page"/>');
  if (titlePage) {
    manifest.push(`    <item id="titlepage" href="${TITLE_PAGE_FILE}" media-type="application/xhtml+xml"/>`);
    spine.push('    <itemref idref="titlepage"/>');
  }
  // The endnotes file sits before the back matter, so the declaration stays the book's last page (exporter.md §2).
  let endnotesPlaced = false;
  for (const section of sections) {
    manifest.push(`    <item id="${section.id}" href="${section.file}" media-type="application/xhtml+xml"/>`);
    if (hasEndnotes && !endnotesPlaced && section.backMatter === true) {
      spine.push('    <itemref idref="endnotes"/>');
      endnotesPlaced = true;
    }
    spine.push(`    <itemref idref="${section.id}"/>`);
  }
  if (hasEndnotes) {
    manifest.push(`    <item id="endnotes" href="${ENDNOTES_FILE}" media-type="application/xhtml+xml"/>`);
    if (!endnotesPlaced) spine.push('    <itemref idref="endnotes"/>');
  }
  // The navigation document is an auxiliary spine item, so the `toc` landmark may point at it (EPUBCheck RSC-011 requires a
  // hyperlink's target to be in the spine). `linear="no"` keeps it out of the reading order a reader pages through.
  spine.push('    <itemref idref="nav" linear="no"/>');

  const creator = input.author === '' ? [] : [`    <dc:creator id="creator">${escapeXml(input.author)}</dc:creator>`];
  // The ISBN is a second identifier, refined with its ONIX scheme (epub-metadata.md). The unique identifier stays the uuid.
  const isbn =
    input.isbn === undefined
      ? []
      : [
          `    <dc:identifier id="isbn-id">${escapeXml(input.isbn)}</dc:identifier>`,
          '    <meta refines="#isbn-id" property="identifier-type" scheme="onix:codelist5">15</meta>',
        ];
  // The legacy cover meta: the one reading systems that predate the cover-image property still find (epub-metadata.md).
  const coverMeta = input.cover === undefined ? [] : ['    <meta name="cover" content="cover-image"/>'];

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id" xml:lang="${lang}">`,
    '  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">',
    `    <dc:identifier id="pub-id">${escapeXml(input.identifier)}</dc:identifier>`,
    ...isbn,
    `    <dc:title>${escapeXml(input.title)}</dc:title>`,
    `    <dc:language>${lang}</dc:language>`,
    ...creator,
    ...coverMeta,
    `    <meta property="dcterms:modified">${escapeXml(input.modified)}</meta>`,
    '  </metadata>',
    '  <manifest>',
    ...manifest,
    '  </manifest>',
    '  <spine toc="ncx">',
    ...spine,
    '  </spine>',
    '</package>',
    '',
  ].join('\n');
}

// -- navigation -----------------------------------------------------------------

export function navXhtml(input: EpubInput, sections: readonly Section[]): string {
  // An entry with children holds them in an `ol` inside its `li` (EPUB 3 §7.4.2); a leaf entry stays one line, as before.
  const items = (nodes: readonly NavNode[], pad: string): string[] =>
    nodes.flatMap((node) => {
      const link = `<a href="${node.section.file}">${escapeXml(node.section.heading)}</a>`;
      if (node.children.length === 0) return [`${pad}<li>${link}</li>`];
      return [`${pad}<li>${link}`, `${pad}  <ol>`, ...items(node.children, `${pad}    `), `${pad}  </ol>`, `${pad}</li>`];
    });
  // The contents heading this recipe writes, over the project language's word (i18n.md §7.1).
  const heading = contentsHeading(input);
  const first = sections[0];
  if (first === undefined) throw new Error('an EPUB navigation was built with no sections');
  const begin = sections.find((section) => section.blocks.some((block) => block.kind === 'scene')) ?? first;
  // The hidden landmarks nav (EPUB 3, #200): the contents, where the text begins (the first section that holds a scene, so an
  // empty part divider is passed over), and the cover when the book has one. Every target is a manifest item, so a reading
  // system can offer the book's way around without counting on the contents nav alone.
  const words = boilerplateOf(input);
  const landmarks: string[] = [
    '<nav epub:type="landmarks" id="landmarks" hidden="">',
    `  <h2>${escapeXml(words.landmarks)}</h2>`,
    '  <ol>',
    ...(input.cover === undefined
      ? []
      : [`    <li><a epub:type="cover" href="${COVER_PAGE_FILE}">${escapeXml(words.cover)}</a></li>`]),
    `    <li><a epub:type="toc" href="${NAV_FILE}#toc">${escapeXml(heading)}</a></li>`,
    `    <li><a epub:type="bodymatter" href="${escapeXml(begin.file)}">${escapeXml(words.beginReading)}</a></li>`,
    '  </ol>',
    '</nav>',
  ];
  return xhtmlPage(input, heading, [
    '<nav epub:type="toc" id="toc">',
    `  <h1>${escapeXml(heading)}</h1>`,
    '  <ol>',
    ...items(navTree(sections), '    '),
    '  </ol>',
    '</nav>',
    ...landmarks,
  ]);
}

export function ncx(input: EpubInput, sections: readonly Section[]): string {
  const tree = navTree(sections);
  // A navPoint nests its children before it closes; play order is the reading order, which is the sections' order.
  const pointsOf = (nodes: readonly NavNode[], pad: string): string[] =>
    nodes.flatMap((node) => [
      `${pad}<navPoint id="navPoint-${node.index + 1}" playOrder="${node.index + 1}">`,
      `${pad}  <navLabel><text>${escapeXml(node.section.heading)}</text></navLabel>`,
      `${pad}  <content src="${node.section.file}"/>`,
      ...pointsOf(node.children, `${pad}  `),
      `${pad}</navPoint>`,
    ]);
  const points = [pointsOf(tree, '    ')];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">',
    '  <head>',
    `    <meta name="dtb:uid" content="${escapeXml(input.identifier)}"/>`,
    `    <meta name="dtb:depth" content="${Math.max(1, navDepth(tree))}"/>`,
    '    <meta name="dtb:totalPageCount" content="0"/>',
    '    <meta name="dtb:maxPageNumber" content="0"/>',
    '  </head>',
    `  <docTitle><text>${escapeXml(input.title)}</text></docTitle>`,
    '  <navMap>',
    ...points.flat(),
    '  </navMap>',
    '</ncx>',
    '',
  ].join('\n');
}

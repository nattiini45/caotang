/**
 * The OpenDocument reader (#298, epic #263): an `.odt` package or a flat `.fodt` read into the import block list on
 * the shared zip and XML layer. An own reader, as for Word: odf-kit was a reference only, and no GPL or AGPL code is
 * used or copied. Nothing here runs, fetches or evaluates.
 *
 * This module opens the package or flat document, loads its style and metadata parts, hands the content to body.ts
 * and gathers the pictures into the result.
 */

import type { ImportDocument } from '@caotang/import-core';
import { readXml, textOf, type XmlElement } from '@caotang/import-read/xml';
import { openZip, type ImportArchive } from '@caotang/import-read/zip';

import { readContent } from './body.js';
import { newState, type State } from './state.js';
import { collectListStyles, collectStyles } from './styles.js';
import { firstDescendant } from './tree.js';
import type { OdtOptions, OdtResult } from './types.js';

export type { OdtChanges, OdtDropped, OdtError, OdtImport, OdtOptions, OdtResult, OdtTrackedMode } from './types.js';

/** Read an opened `.odt` package. */
export async function readOdtArchive(archive: ImportArchive, options: OdtOptions = {}): Promise<OdtResult> {
  if (archive.entry('content.xml') === undefined) return { ok: false, error: { kind: 'not-odt' } };
  const read = await archive.read('content.xml');
  if (!read.ok) return { ok: false, error: { kind: 'archive', message: read.error.message } };
  const parsed = readXml(read.value);
  if (!parsed.ok) return { ok: false, error: { kind: 'not-xml', message: parsed.error.message } };

  const partText = async (path: string): Promise<string> => {
    if (archive.entry(path) === undefined) return '';
    const bytes = await archive.read(path);
    return bytes.ok ? new TextDecoder().decode(bytes.value) : '';
  };

  const state = newState(options);
  const stylesXml = await partText('styles.xml');
  if (stylesXml !== '') {
    const styles = readXml(stylesXml);
    if (styles.ok) {
      collectStyles(styles.document.root, state.styles);
      collectListStyles(styles.document.root, state.orderedLists);
    }
  }
  readContent(parsed.document.root, state);

  const assetData = new Map<string, Uint8Array>();
  for (const [ref, target] of state.imageTargets) {
    const bytes = await archive.read(target.replace(/^\.\//, ''));
    if (!bytes.ok) {
      state.losses.push({ code: 'image-unreadable', message: `The picture “${target}” is not in the file.` });
      continue;
    }
    assetData.set(ref, bytes.value);
    const asset = state.assets.find((entry) => entry.ref === ref);
    if (asset !== undefined) asset.bytes = bytes.value.length;
  }

  const meta = await metaOf(await partText('meta.xml'));
  for (const [ref, bytes] of state.inlineImages) assetData.set(ref, bytes);
  return finish(state, assetData, meta);
}

const EMPTY_META = { title: '', author: '', language: '' };
type OdtMeta = typeof EMPTY_META;

/** The metadata fields from the first descendant with each local name. */
function metaFrom(element: XmlElement): OdtMeta {
  const pick = (local: string): string => {
    const found = firstDescendant(element, local);
    return found === undefined ? '' : textOf(found).trim();
  };
  return { title: pick('title'), author: pick('initial-creator') || pick('creator'), language: pick('language') };
}

async function metaOf(xml: string): Promise<OdtMeta> {
  if (xml === '') return EMPTY_META;
  const parsed = readXml(xml);
  return parsed.ok ? metaFrom(parsed.document.root) : EMPTY_META;
}

function finish(state: State, assetData: Map<string, Uint8Array>, meta: OdtMeta): OdtResult {
  if (state.blocks.length === 0) return { ok: false, error: { kind: 'empty' } };
  const document: ImportDocument = {
    blocks: state.blocks,
    footnotes: state.notes,
    comments: state.comments,
    deletions: state.deletions,
    assets: state.assets.filter((asset) => assetData.has(asset.ref)),
    losses: state.losses,
    metadata: {
      ...(meta.title === '' ? {} : { title: meta.title }),
      ...(meta.author === '' ? {} : { author: meta.author }),
      ...(meta.language === '' ? {} : { language: meta.language }),
    },
  };
  return {
    ok: true,
    value: { document, title: meta.title, author: meta.author, language: meta.language, assetData, changes: state.changes, dropped: state.dropped, deletions: state.deletions, remoteImages: state.remoteImages },
  };
}

/** Read an `.odt`'s bytes, or a flat `.fodt`'s: the bytes say which. */
export async function readOdt(bytes: Uint8Array, options: OdtOptions = {}): Promise<OdtResult> {
  const zipped = bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (zipped) {
    const archive = await openZip(bytes);
    if (!archive.ok) return { ok: false, error: { kind: 'archive', message: archive.error.message } };
    return readOdtArchive(archive.value, options);
  }
  const parsed = readXml(bytes);
  if (!parsed.ok) return { ok: false, error: { kind: 'not-xml', message: parsed.error.message } };
  const root = parsed.document.root;
  if (root.local !== 'document') return { ok: false, error: { kind: 'not-odt' } };
  const state = newState(options);
  readContent(root, state);
  // A flat document keeps its pictures as base64 inside the frame, and its metadata beside the body.
  const assetData = new Map<string, Uint8Array>(state.inlineImages);
  for (const asset of state.assets) {
    const bytes = assetData.get(asset.ref);
    if (bytes !== undefined) asset.bytes = bytes.length;
  }
  const meta = firstDescendant(root, 'meta');
  return finish(state, assetData, meta === undefined ? EMPTY_META : metaFrom(meta));
}

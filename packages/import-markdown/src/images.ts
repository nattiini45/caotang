/**
 * The Markdown reader's picture resolution (#280): fills image assets with bytes from the archive where a matching
 * file exists (the referencing file's folder first, through the shared relative-path walk), and drops every token
 * whose bytes are missing through the shared picture rule. Used by index.ts for archive reads.
 */

import { baseOf, type ImportAsset, type ImportBlock, type LossWarning } from '@caotang/import-core';
import { dropUnresolvedPictures, pictureRefusal, relativeCandidates, type PictureRefusal } from '@caotang/import-html';
import type { ImportArchive } from '@caotang/import-read/zip';

import { internetRefs, isInternetImage } from './order.js';

export function dropUnresolved(
  blocks: readonly ImportBlock[],
  imageTargets: ReadonlyMap<string, string>,
  resolved: ReadonlySet<string>,
  refused: ReadonlyMap<string, PictureRefusal>,
): { readonly blocks: ImportBlock[]; readonly losses: readonly LossWarning[] } {
  return dropUnresolvedPictures(blocks, resolved, imageTargets, refused, internetRefs(imageTargets));
}

/**
 * Fill image assets with bytes from the archive where a matching file exists, and return the refs the picture pipeline would
 * refuse. The referencing file's own folder is tried first through the shared relative-path walk; `..` climbs one folder, and a
 * target that climbs above the archive reads nothing.
 */
export async function resolveImages(
  archive: ImportArchive,
  assets: Map<string, ImportAsset>,
  imageTargets: Map<string, string>,
  imageUnits: ReadonlyMap<string, string>,
  assetData: Map<string, Uint8Array>,
): Promise<ReadonlyMap<string, PictureRefusal>> {
  const refused = new Map<string, PictureRefusal>();
  if (assets.size === 0) return refused;
  for (const [ref, asset] of assets) {
    const target = imageTargets.get(ref) ?? ref;
    if (isInternetImage(target) || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
    const unit = imageUnits.get(ref) ?? '';
    let decodedTarget = target;
    try {
      decodedTarget = decodeURIComponent(target);
    } catch {
      decodedTarget = target;
    }
    for (const candidate of relativeCandidates(unit, decodedTarget)) {
      const entry = archive.entry(candidate);
      if (!entry) continue;
      const read = await archive.read(candidate);
      if (!read.ok) break;
      const why = pictureRefusal(read.value);
      if (why !== undefined) {
        refused.set(ref, why);
        break;
      }
      assets.set(ref, { ...asset, name: baseOf(candidate), bytes: read.value.length });
      assetData.set(ref, read.value);
      break;
    }
  }
  return refused;
}

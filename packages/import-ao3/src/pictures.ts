/**
 * An AO3 HTML download's pictures (#297, epic #263): the walker hands back each picture's target and this keeps the
 * inline `data:` ones, decoding through the EPUB reader's shared helper and judging each with the picture pipeline's
 * own refusal so bytes the commit would refuse never become an offer. No DOM, no dependency.
 */

import type { ImportAsset } from '@caotang/import-core';
import { dataUriBytes } from '@caotang/import-epub';
import { pictureRefusal, type PictureRefusal } from '@caotang/import-html';

/** The inline pictures a walked page carries: their bytes by ref, the assets list and the refused refs. */
export interface InlinePictures {
  readonly assetData: Map<string, Uint8Array>;
  readonly assets: ImportAsset[];
  readonly refused: Map<string, PictureRefusal>;
}

/** Keeps every `data:` picture the picture pipeline accepts, and names each one it refuses. */
export function collectInlinePictures(images: ReadonlyMap<string, string>): InlinePictures {
  const assetData = new Map<string, Uint8Array>();
  const assets: ImportAsset[] = [];
  const refused = new Map<string, PictureRefusal>();
  for (const [ref, target] of images) {
    const data = dataUriBytes(target);
    if (data === null) continue;
    // The commit's picture pipeline is strict over the whole batch, so bytes it would refuse never become an offer.
    const why = pictureRefusal(data);
    if (why !== undefined) {
      refused.set(ref, why);
      continue;
    }
    assetData.set(ref, data);
    assets.push({ ref, name: ref, bytes: data.length });
  }
  return { assetData, assets, refused };
}

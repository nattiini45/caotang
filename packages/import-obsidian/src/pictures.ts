/**
 * The Obsidian attachment resolver (#281): each image embed a manuscript or codex body carries is resolved against the
 * vault by its shortest unique path or the configured attachment folder, read from the archive, and kept only when
 * the picture pipeline would accept its bytes. A picture with no usable bytes never becomes an asset, so the reader's
 * drop step can keep its alt text and name it as a loss.
 */

import type { ImportAsset } from '@caotang/import-core';
import { pictureRefusal } from '@caotang/import-markdown';
import type { ImportArchive } from '@caotang/import-read/zip';

import type { EmbedTarget } from './embeds.js';
import { resolveAttachment } from './vault.js';

export interface PictureInputs {
  readonly archive: ImportArchive;
  readonly paths: readonly string[];
  readonly attachmentFolder: string;
  readonly newLinkFormat: string;
  readonly embedTargets: ReadonlyMap<string, EmbedTarget>;
  readonly assetData: Map<string, Uint8Array>;
}

export interface PictureResult {
  readonly assets: ImportAsset[];
  readonly targets: Map<string, string>;
}

// Resolve image embeds against the vault, honouring the attachment folder. A picture with no usable bytes
// never reaches the manuscript as an internal ref: its alt text stays and the target is a loss.
export async function resolveVaultPictures(inputs: PictureInputs): Promise<PictureResult> {
  const { archive, paths, attachmentFolder, newLinkFormat, embedTargets, assetData } = inputs;
  const assets: ImportAsset[] = [];
  const targets = new Map<string, string>();
  for (const [token, { target, notePath }] of embedTargets) {
    if (!/\.(png|jpe?g|gif|svg|webp|bmp|avif|tiff?)$/i.test(target)) continue;
    targets.set(token, target);
    const resolved = resolveAttachment(target, notePath, paths, attachmentFolder, newLinkFormat);
    if (resolved === null) continue;
    const read = await archive.read(resolved);
    if (!read.ok || pictureRefusal(read.value) !== undefined) continue;
    const bytes = read.value.slice();
    assetData.set(token, bytes);
    assets.push({ ref: token, name: resolved.split('/').pop() ?? target, bytes: bytes.length });
  }
  return { assets, targets };
}

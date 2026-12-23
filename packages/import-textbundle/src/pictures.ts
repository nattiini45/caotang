/**
 * The TextBundle picture resolution (#282): joins a bundle's relative picture target to its folder, its assets/
 * folder and the container root, then reads the first entry the archive carries and refuses an unsupported format
 * through the shared picture rule. Used by index.ts.
 */

import { baseOf, type ImportAsset } from '@caotang/import-core';
import { pictureRefusal, type PictureRefusal } from '@caotang/import-html';
import type { ImportArchive } from '@caotang/import-read/zip';

/**
 * A bundle folder and a relative picture target joined into one container path, with `.` and `..` walked. `null` when the target
 * climbs out of the container, which no entry can answer. A Ulysses sheet reaches its group's pictures with `../assets/x.png`, so
 * the climb is the ordinary case rather than an attack.
 */
function withinContainer(dir: string, target: string): string | null {
  const parts: string[] = dir === '' ? [] : dir.split('/');
  for (const part of target.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return parts.join('/');
}

/** Resolve each picture against its own bundle's assets/ first, then anywhere in the container. */
export async function resolveBundleImages(
  archive: ImportArchive,
  paths: readonly string[],
  assets: ImportAsset[],
  imageTargets: ReadonlyMap<string, { target: string; dir: string }>,
  assetData: Map<string, Uint8Array>,
): Promise<ReadonlyMap<string, PictureRefusal>> {
  const refused = new Map<string, PictureRefusal>();
  for (const asset of assets) {
    const held = imageTargets.get(asset.ref);
    if (held === undefined) continue;
    let decoded = held.target;
    try {
      decoded = decodeURIComponent(held.target);
    } catch {
      decoded = held.target;
    }
    const clean = decoded.replace(/[?#].*$/, '');
    if (/^[a-z][a-z0-9+.-]*:/i.test(clean) || clean.startsWith('//')) continue; // remote: never fetched here
    const own = withinContainer(held.dir, clean);
    const ownAssets = withinContainer(held.dir === '' ? 'assets' : `${held.dir}/assets`, clean);
    const root = withinContainer('', clean);
    const candidates = [
      own,
      ownAssets,
      root,
      root === null || root === '' ? null : `assets/${root}`,
      ...paths.filter((path) => own !== null && (path.endsWith(`/${own}`) || path === own)),
    ].filter((path): path is string => path !== null && path !== '');
    for (const candidate of candidates) {
      if (archive.entry(candidate) === undefined) continue;
      const bytes = await archive.read(candidate);
      if (!bytes.ok) continue;
      const why = pictureRefusal(bytes.value);
      if (why !== undefined) {
        refused.set(asset.ref, why);
        break;
      }
      assetData.set(asset.ref, bytes.value);
      asset.bytes = bytes.value.length;
      asset.name = baseOf(candidate);
      break;
    }
  }
  return refused;
}

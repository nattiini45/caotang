/**
 * The scene editor's picture port over the session (editor-engine §4): a body source is read from the project's `assets/` store, and a
 * chosen, dropped or pasted file goes through the import the picture board uses.
 */

import type { InsertedPicture, PicturesPort } from '@caotang/editor/tiptap';

import type { ProjectSession } from '../app/session.js';
import { listAssets } from '../media/engines.js';
import { IMPORT_SOURCE, PASTE_SOURCE, type usePictureImporter } from '../media/picture-hooks.js';
import type { ImportReport } from '../media/picture-board-model.js';
import { IMAGE_ACCEPT } from '../media/shot-image-model.js';

const PICTURE_MIME: Readonly<Record<string, string>> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };

/** The file name inside `assets/` that a body source names, or null for any other path. A scene sits in `docs/`, so the source is `../assets/<file>`. */
function assetFileOf(src: string): string | null {
  let path = src;
  try {
    path = decodeURIComponent(src);
  } catch {
    // An undecodable escape is read as written.
  }
  const match = /^(?:\.\.\/)?assets\/([^/\\]+)$/.exec(path);
  return match?.[1] ?? null;
}

interface PictureImporterHandle {
  readonly importFiles: ReturnType<typeof usePictureImporter>['importFiles'];
}

/**
 * The editor's picture port over the session: bytes come from the project's `assets/` store, and a chosen, dropped or pasted file goes
 * through the same import the picture board uses (`asset.importBatch`), so the large-photo question and the refusals are the same.
 * The importer is read through `importer()` because the editor mounts once per document while the importer's hook lives on.
 */
export function createPicturesPort(session: ProjectSession, importer: () => PictureImporterHandle, onReport: (report: ImportReport) => void): PicturesPort & { readonly dispose: () => void } {
  const urls = new Set<string>();
  return {
    accept: IMAGE_ACCEPT,
    async resolve(src) {
      const file = assetFileOf(src);
      if (file === null) return null;
      const bytes = await session.assets.readBytes(`assets/${file}`);
      if (bytes === null) return null;
      const type = PICTURE_MIME[file.slice(file.lastIndexOf('.') + 1).toLowerCase()] ?? 'application/octet-stream';
      const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type }));
      urls.add(url);
      return url;
    },
    release(url) {
      if (urls.delete(url)) URL.revokeObjectURL(url);
    },
    async importFiles(files, origin) {
      const done = await importer().importFiles(files, { source: origin === 'paste' ? PASTE_SOURCE : IMPORT_SOURCE });
      onReport(done);
      if (done.assetIds.length === 0) return [];
      const listed = await listAssets(session.assets.artifactFs());
      const names = new Map(listed.map((asset) => [asset.assetId, asset.fileName]));
      const inserted: InsertedPicture[] = [];
      done.assetIds.forEach((assetId, index) => {
        const fileName = names.get(assetId);
        if (fileName === undefined) return;
        // The report lists assets in the order of the files that were kept, so the names line up only when none were left out.
        const label = done.skipped.length === 0 ? files[index]?.name.replace(/\.[^.]*$/, '') : undefined;
        inserted.push({ src: `../assets/${fileName}`, ...(label === undefined || label === '' ? {} : { alt: label }) });
      });
      return inserted;
    },
    dispose() {
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
    },
  };
}

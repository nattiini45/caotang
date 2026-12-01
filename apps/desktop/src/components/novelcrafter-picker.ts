/** The NovelCrafter file-choice and cap checks, loaded only when its import action is used (#292). */
/* lingui-set comment="The binder's manuscript import buttons. Interpolated values: file (the file's name), problem (why it could not be read)" */

import { t } from '@lingui/core/macro';

import { openImportPreview } from '../import-preview/requests.js';

type Report = (notice: { text: string; tone: 'error' }) => void;
type PickedFile = { readonly path: string; readonly size: number; read(): Promise<Uint8Array> };

/** Open one NovelCrafter codex zip, with at most one manuscript file picked beside it. */
export async function openNovelCrafterZip(files: readonly File[], report: Report, failed: (file: File, failure: unknown) => void): Promise<void> {
  const list = [...files];
  const zips = list.filter((file) => /\.zip$/i.test(file.name));
  const manuscripts = list.filter((file) => /\.(md|markdown|mdown|mkd|txt)$/i.test(file.name));
  if (zips.length !== 1 || zips.length + manuscripts.length !== list.length) {
    report({ text: t`Choose the NovelCrafter codex zip. A manuscript file beside it is imported with it.`, tone: 'error' });
    return;
  }
  if (manuscripts.length > 1) {
    report({ text: t`Choose one manuscript file beside the codex zip.`, tone: 'error' });
    return;
  }
  const zip = zips[0] as File;
  const file = manuscripts[0];
  let reading = zip;
  try {
    const { ARCHIVE_LIMITS } = await import('@caotang/import-read/zip');
    const { MAX_TEXT_BYTES } = await import('@caotang/import-read/text');
    if (zip.size > ARCHIVE_LIMITS.maxArchiveBytes) {
      report({ text: t`This NovelCrafter zip is too large to import.`, tone: 'error' });
      return;
    }
    if (file !== undefined && file.size > MAX_TEXT_BYTES) {
      report({ text: t`This NovelCrafter manuscript is too large to import.`, tone: 'error' });
      return;
    }
    const { novelcrafterZipPreviewSource } = await import('../import-preview/novelcrafter-source.js');
    const bytes = new Uint8Array(await zip.arrayBuffer());
    reading = file ?? zip;
    const manuscript = file === undefined ? undefined : { path: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
    reading = zip;
    openImportPreview({ source: novelcrafterZipPreviewSource(zip.name, bytes, manuscript) });
  } catch (failure) {
    failed(reading, failure);
  }
}

/** Open a NovelCrafter export folder after its entry-count and byte caps have been checked before reading. */
export async function openNovelCrafterFiles(top: string, list: readonly PickedFile[], report: Report): Promise<void> {
  if (list.length === 0) return;
  try {
    const { ARCHIVE_LIMITS } = await import('@caotang/import-read/zip');
    const total = list.reduce((sum, file) => sum + file.size, 0);
    if (list.length > ARCHIVE_LIMITS.maxEntries || total > ARCHIVE_LIMITS.maxTotalBytes) {
      report({ text: t`The NovelCrafter export is too large to import.`, tone: 'error' });
      return;
    }
    const { novelcrafterFolderPreviewSource } = await import('../import-preview/novelcrafter-source.js');
    const read = await Promise.all(list.map(async (file) => ({ path: file.path, size: file.size, bytes: await file.read() })));
    if (read.reduce((sum, file) => sum + file.bytes.length, 0) > ARCHIVE_LIMITS.maxTotalBytes) {
      report({ text: t`The NovelCrafter export is too large to import.`, tone: 'error' });
      return;
    }
    openImportPreview({ source: novelcrafterFolderPreviewSource(top, read) });
  } catch (failure) {
    report({ text: t`The NovelCrafter export could not be read: ${{ problem: failure instanceof Error ? failure.message : String(failure) }}`, tone: 'error' });
  }
}

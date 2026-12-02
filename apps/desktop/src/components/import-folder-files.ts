import { pickDirectory, type DirectoryHandleLike, type FileLike } from '../app/fs-access.js';
import type { ArchiveLimits } from '@caotang/import-read/zip';

export interface PickedFolderFile {
  path: string;
  size: number;
  read(): Promise<Uint8Array>;
}

/** Read a picked folder's file handles, stopping before the archive caps are exceeded. */
export async function pickedFolderFiles(include?: (path: string, size: number) => boolean, overrides?: Partial<ArchiveLimits>): Promise<{ name: string; files: PickedFolderFile[]; overLimit: boolean } | null> {
  const { ARCHIVE_LIMITS } = await import('@caotang/import-read/zip');
  const limits = { ...ARCHIVE_LIMITS, ...overrides };
  const root = await pickDirectory('read');
  if (root === null) return null;
  const files: PickedFolderFile[] = [];
  let total = 0;
  let over = false;
  const walk = async (directory: DirectoryHandleLike, prefix: string): Promise<void> => {
    for await (const [name, handle] of directory.entries()) {
      if (over) return;
      const path = prefix === '' ? name : `${prefix}/${name}`;
      if (handle.kind === 'directory') await walk(handle as DirectoryHandleLike, path);
      else {
        const file = await (handle as unknown as { getFile(): Promise<FileLike & { readonly size?: number }> }).getFile();
        const size = file.size ?? 0;
        if (include !== undefined && !include(path, size)) continue;
        total += size;
        files.push({ path, size, read: async () => new Uint8Array(await file.arrayBuffer()) });
        if (files.length > limits.maxEntries || total > limits.maxTotalBytes) over = true;
      }
    }
  };
  await walk(root, '');
  return { name: root.name, files, overLimit: over };
}

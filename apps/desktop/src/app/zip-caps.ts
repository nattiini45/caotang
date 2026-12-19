import { loadZipEngine } from '@caotang/store';

/** A picked zip unpacked under caps: each file entry's size, and the bytes of those within the entry cap. */
export interface CappedZip {
  readonly sizes: ReadonlyMap<string, number>;
  readonly entries: Readonly<Record<string, Uint8Array>>;
}

/**
 * Unpacks a picked zip, checking each entry before it is unpacked: a folder entry or one over `maxEntryBytes` is left packed, and a
 * zip with more than `maxEntries` entries answers `too-many`. A zip that cannot be opened answers `unreadable`.
 */
export async function unzipUnderCaps(bytes: Uint8Array, maxEntryBytes: number, maxEntries: number): Promise<CappedZip | 'unreadable' | 'too-many'> {
  const { unzipSync } = await loadZipEngine();
  const seen = new Map<string, number>();
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes, {
      filter: (entry) => {
        seen.set(entry.name, entry.originalSize);
        return !entry.name.endsWith('/') && entry.originalSize <= maxEntryBytes && seen.size <= maxEntries;
      },
    });
  } catch {
    return 'unreadable';
  }
  if (seen.size > maxEntries) return 'too-many';
  return { sizes: new Map([...seen].filter(([name]) => !name.endsWith('/'))), entries };
}

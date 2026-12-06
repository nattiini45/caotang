/**
 * The source artifact set as an `ArtifactFs` (project-format.md §1/§4,
 * sources-and-evidence.md §2.2).
 *
 * The store keeps no directory rows. An ensured empty directory is held by this binding
 * alone; once a file path sits beneath it, every binding infers the directory. Every file
 * operation is one row at a time, so rotating a shelf generation or replacing a reading
 * projection does not copy the set's PDFs again.
 */

import { ArtifactNotFoundError, assertContained, type ArtifactFs } from './artifact-fs.js';
import { type RuntimeStore } from './runtime/store.js';
import { deleteSourceFile, listSourceFilePaths, readSourceFile, writeSourceFile } from './runtime/source-files.js';

const textEncoder = new TextEncoder();
const utf8 = new TextDecoder('utf-8', { fatal: true });

function prefixOf(dir: string): string {
  return dir === '' ? '' : `${dir}/`;
}

/** The source artifact rows of one project through the store's artifact-filesystem port. */
export function runtimeSourceArtifactFs(store: RuntimeStore, projectId: string): ArtifactFs {
  const knownDirs = new Set<string>(['']);
  async function bytes(path: string): Promise<Uint8Array> {
    assertContained(path);
    const found = await readSourceFile(store, projectId, path);
    if (found === undefined) throw new ArtifactNotFoundError(path);
    return found;
  }

  return {
    async read(path: string): Promise<string> {
      return utf8.decode(await bytes(path));
    },

    async writeAtomic(path: string, contents: string): Promise<void> {
      assertContained(path);
      await writeSourceFile(store, projectId, path, textEncoder.encode(contents));
    },

    async listFiles(dir: string): Promise<string[]> {
      assertContained(dir);
      const prefix = prefixOf(dir);
      const names = new Set<string>();
      for (const path of await listSourceFilePaths(store, projectId)) {
        if (!path.startsWith(prefix)) continue;
        const rest = path.slice(prefix.length);
        if (rest === '' || rest.includes('/')) continue;
        names.add(rest);
      }
      return [...names].sort();
    },

    async listDirs(dir: string): Promise<string[]> {
      assertContained(dir);
      const prefix = prefixOf(dir);
      const names = new Set<string>();
      for (const known of knownDirs) {
        if (known === '' || !known.startsWith(prefix)) continue;
        const rest = known.slice(prefix.length);
        if (rest !== '' && !rest.includes('/')) names.add(rest);
      }
      for (const path of await listSourceFilePaths(store, projectId)) {
        if (!path.startsWith(prefix)) continue;
        const slash = path.indexOf('/', prefix.length);
        if (slash > prefix.length) names.add(path.slice(prefix.length, slash));
      }
      return [...names].sort();
    },

    async exists(path: string): Promise<boolean> {
      assertContained(path);
      if (path === '' || knownDirs.has(path)) return true;
      const paths = await listSourceFilePaths(store, projectId);
      if (paths.includes(path)) return true;
      const prefix = `${path}/`;
      return paths.some((file) => file.startsWith(prefix));
    },

    async ensureDir(dir: string): Promise<void> {
      assertContained(dir);
      let cursor = '';
      for (const segment of dir.split('/').filter(Boolean)) {
        cursor = cursor === '' ? segment : `${cursor}/${segment}`;
        knownDirs.add(cursor);
      }
    },

    async remove(path: string): Promise<void> {
      assertContained(path);
      const paths = await listSourceFilePaths(store, projectId);
      if (path === '' || knownDirs.has(path) || paths.some((file) => file.startsWith(`${path}/`))) {
        throw new Error(`refusing to remove a directory through remove(): ${path}`);
      }
      await deleteSourceFile(store, projectId, path);
    },

    readBytes: bytes,

    async writeBytesAtomic(path: string, bytes: Uint8Array): Promise<void> {
      assertContained(path);
      await writeSourceFile(store, projectId, path, bytes);
    },
  };
}

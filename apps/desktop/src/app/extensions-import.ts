/**
 * Reading the extension bundle the writer picked — a `.caotang-ext` zip or a folder of files — into the bytes the
 * `extension.install` staging takes (extensions.md §3 step 1).
 *
 * The files are untrusted input, so the caps are enforced before a byte is read: the zip itself has a size ceiling, each
 * entry is checked against the bundle's decompressed cap before it is unpacked, and a path that does not stay inside the
 * bundle refuses the whole pick. Nothing is fetched, nothing is run, and no entry is written anywhere — the bytes go to the
 * session's single-use staging, and the command's own reader (`readBundle`) decides what the bundle is.
 */

import { BUNDLE_BYTES_MAX, readBundle, readClaudePlugin, type ExtensionBundle, type ExtensionLoadError } from '@caotang/extensions';
import { loadZipEngine } from '@caotang/store';
import { t } from '@lingui/core/macro';

/* lingui-set comment="Interpolated values: size is a whole number of megabytes" */

/** A zip bigger than this is refused before it is opened: a bundle is text, and 2 MB decompressed is its cap. */
export const EXTENSION_ZIP_MAX_BYTES = 8 * 1024 * 1024;
/** More entries than this is not an extension bundle (§3: at most 50 skills, a manifest, a server list and a readme). */
const EXTENSION_ZIP_MAX_ENTRIES = 500;

/** The picked bytes as path → bytes, or the refusal in plain words. */
export type ExtensionPick = { readonly files: ReadonlyMap<string, Uint8Array> } | { readonly problem: string };

/** A path inside a bundle stays inside it: no absolute path, no drive letter, no backslash, no dot segment (extensions.md §3 step 2). */
function badBundlePath(path: string): boolean {
  if (path.startsWith('/') || path.includes('\\') || /^[a-zA-Z]:/u.test(path)) return true;
  return path.split('/').some((segment) => segment === '' || segment === '.' || segment === '..');
}

/**
 * The files of a `.caotang-ext` zip, unpacked under the caps. The zip file's own size is checked by the caller before the
 * bytes are read; here each entry's decompressed size is checked against the bundle cap before it is unpacked.
 */
export async function extensionFilesFromZip(bytes: Uint8Array): Promise<ExtensionPick> {
  if (bytes.length > EXTENSION_ZIP_MAX_BYTES) {
    const size = EXTENSION_ZIP_MAX_BYTES / (1024 * 1024);
    return { problem: t`That file is larger than ${{ size }} MB, which is more than an extension bundle needs.` };
  }
  const { unzipSync } = await loadZipEngine();
  const seen = new Map<string, number>();
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes, {
      filter: (entry) => {
        seen.set(entry.name, entry.originalSize);
        return !entry.name.endsWith('/') && entry.originalSize <= BUNDLE_BYTES_MAX && seen.size <= EXTENSION_ZIP_MAX_ENTRIES;
      },
    });
  } catch {
    return { problem: t`That file is not a zip that can be opened.` };
  }
  if (seen.size > EXTENSION_ZIP_MAX_ENTRIES) {
    return { problem: t`That zip holds more files than an extension bundle may.` };
  }
  const files = new Map<string, Uint8Array>();
  for (const [name] of seen) {
    if (name.endsWith('/')) continue;
    if (badBundlePath(name)) {
      return { problem: t`That zip was not opened: a file in it has a path that does not stay inside the bundle.` };
    }
    const data = entries[name];
    if (data !== undefined) files.set(name, data);
  }
  return { files };
}

/**
 * The files of a picked folder, as the bundle's path → bytes. The browser hands the files with their relative paths; each
 * path is checked the same way a zip entry's is, and a file over the decompressed cap is left unread — the bundle reader
 * will refuse the bundle for what is missing or over cap, in its own words.
 */
export async function extensionFilesFromFolder(picked: readonly { readonly path: string; readonly size: number; read(): Promise<Uint8Array> }[]): Promise<ExtensionPick> {
  if (picked.length > EXTENSION_ZIP_MAX_ENTRIES) {
    return { problem: t`That folder holds more files than an extension bundle may.` };
  }
  const files = new Map<string, Uint8Array>();
  for (const file of picked) {
    if (badBundlePath(file.path)) {
      return { problem: t`That folder was not opened: a file in it has a path that does not stay inside the bundle.` };
    }
    if (file.size > BUNDLE_BYTES_MAX) continue;
    files.set(file.path, await file.read());
  }
  return { files };
}

/**
 * What the writer picked, read as a bundle (extensions.md §3, §8): a folder or zip holding `.claude-plugin/plugin.json` is a
 * Claude Code plugin and reads through the synthesis of §8 — everything else reads as the bundle it is. The returned `files`
 * are the bytes an install stages: for a plugin the **synthesised** bundle, never the plugin's own files, because the pin
 * covers the synthesised bytes and the stored texts must re-encode to them byte for byte.
 */
export function readPickedExtension(files: ReadonlyMap<string, Uint8Array>): {
  readonly bundle?: ExtensionBundle;
  readonly errors: readonly ExtensionLoadError[];
  readonly files: ReadonlyMap<string, Uint8Array>;
  readonly plugin: boolean;
} {
  if (files.has('.claude-plugin/plugin.json')) {
    const read = readClaudePlugin(files);
    // A synthesis that never happened (the manifest itself refused) leaves nothing to install; the errors say why.
    return { bundle: read.bundle, errors: read.errors, files: read.files ?? new Map<string, Uint8Array>(), plugin: true };
  }
  const read = readBundle(files);
  return { bundle: read.bundle, errors: read.errors, files, plugin: false };
}

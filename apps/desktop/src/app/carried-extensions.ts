/**
 * The carried extensions of an opened project (extensions.md §7): `.agents/extensions/<name>/` rides the project, is read on
 * every open with the same reader and refusals as a picked folder, and is never written back. What is not a valid bundle is
 * ignored like any unknown file; what is valid is either reviewed — its pin matches an installed extension of the same name —
 * or it is the banner's business, never silently active.
 */

import { carriedGroups, readBundle, type ExtensionBundle, type ExtensionLoadError } from '@caotang/extensions';

import type { StoredExtension } from './extensions-commands.js';

/** The slice of the project's artifact filesystem the read needs (artifact-fs.ts). */
export interface CarriedFs {
  listFiles(dir: string): Promise<string[]>;
  listDirs(dir: string): Promise<string[]>;
  readBytes(path: string): Promise<Uint8Array>;
}

export interface CarriedExtensionRead {
  readonly name: string;
  readonly bundle?: ExtensionBundle;
  readonly errors: readonly ExtensionLoadError[];
}

async function walk(fs: CarriedFs, dir: string, into: string[]): Promise<void> {
  for (const file of await fs.listFiles(dir)) into.push(`${dir}/${file}`);
  for (const sub of await fs.listDirs(dir)) await walk(fs, `${dir}/${sub}`, into);
}

const CARRIED_DIR = '.agents/extensions';

/**
 * Reads every carried bundle of the project. A folder that fails the reader comes back with its errors and no bundle — the
 * caller ignores it exactly like an unknown file, but the read itself never throws the project open away.
 */
export async function readCarriedExtensions(fs: CarriedFs): Promise<readonly CarriedExtensionRead[]> {
  let names: readonly string[];
  try {
    names = await fs.listDirs(CARRIED_DIR);
  } catch {
    return [];
  }
  if (names.length === 0) return [];
  const paths: string[] = [];
  for (const name of names) await walk(fs, `${CARRIED_DIR}/${name}`, paths);
  const groups = carriedGroups(paths);
  const out: CarriedExtensionRead[] = [];
  for (const [name, inner] of groups) {
    const files = new Map<string, Uint8Array>();
    for (const path of inner) {
      files.set(path, await fs.readBytes(`${CARRIED_DIR}/${name}/${path}`));
    }
    const read = readBundle(files);
    out.push({ name, ...(read.bundle === undefined ? {} : { bundle: read.bundle }), errors: read.errors });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export type CarriedReview =
  | { readonly state: 'reviewed' }
  | { readonly state: 'unreviewed' }
  | { readonly state: 'ignored' };

/**
 * Where one carried read stands against the writer's reviews (extensions.md §7): reviewed when an installed extension of the
 * same name carries its pin, unreviewed when none does, and ignored when the folder never read as a bundle at all.
 */
export function carriedReview(read: CarriedExtensionRead, installed: readonly StoredExtension[]): CarriedReview {
  if (read.bundle === undefined) return { state: 'ignored' };
  const match = installed.some((row) => row.name === read.name && row.pin === read.bundle?.pin);
  return { state: match ? 'reviewed' : 'unreviewed' };
}

/** The carried folder's files as the bundle reader and the install command take them: inner path to bytes. */
export function carriedFilesMap(files: readonly { readonly path: string; readonly bytes: Uint8Array }[]): ReadonlyMap<string, Uint8Array> {
  return new Map(files.map((file) => [file.path, file.bytes]));
}

/**
 * The carried reads of an opened project's state (extensions.md §7): the bytes the load read, through the same bundle reader as
 * a picked folder. Nothing is cached across sessions and nothing here touches disk — the state already holds the bytes.
 */
export function readCarriedState(carried: ReadonlyMap<string, readonly { readonly path: string; readonly bytes: Uint8Array }[]>): readonly CarriedExtensionRead[] {
  const out: CarriedExtensionRead[] = [];
  for (const [name, files] of carried) {
    const read = readBundle(carriedFilesMap(files));
    out.push({ name, ...(read.bundle === undefined ? {} : { bundle: read.bundle }), errors: read.errors });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export interface CarriedNoticeView {
  readonly name: string;
  readonly title: string;
  /** `unreviewed` when nothing installed carries the pin under this name; `update` when the name is installed under a different pin. */
  readonly kind: 'unreviewed' | 'update';
  readonly bundle: import('@caotang/extensions').ExtensionBundle;
}

/**
 * The banner's rows of a session (extensions.md §7): the carried reads the writer has not reviewed, in the words the banner
 * names them. A reviewed or ignored read is not here — the first adds nothing, the second is not an extension at all.
 */
export function carriedNotices(reads: readonly CarriedExtensionRead[], installed: readonly StoredExtension[]): readonly CarriedNoticeView[] {
  const out: CarriedNoticeView[] = [];
  for (const read of reads) {
    if (read.bundle === undefined) continue;
    const same = installed.find((row) => row.name === read.name);
    if (same !== undefined && same.pin === read.bundle.pin) continue;
    out.push({
      name: read.name,
      title: read.bundle.manifest.title,
      kind: same === undefined ? 'unreviewed' : 'update',
      bundle: read.bundle,
    });
  }
  return out;
}

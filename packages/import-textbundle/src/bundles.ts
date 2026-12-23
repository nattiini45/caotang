/**
 * The TextBundle bundle discovery and mapping (#282): finds every bundle's text and `info.json` in a container,
 * applies the detected app's comments, tags and authorship, and builds each note's descriptor and fallback title.
 * Used by index.ts; the app mappings live in apps.ts and Content Blocks in ia.ts.
 */

import { baseOf, dirOf } from '@caotang/import-core';
import { naturalCompare } from '@caotang/import-markdown';
import { decodePlainText } from '@caotang/import-read/text';
import type { ImportArchive } from '@caotang/import-read/zip';

import { appOf, bearTags, bundleDates, stringOf, ulyssesComments } from './apps.js';
import { iaAuthorship } from './ia.js';
import type { TextBundleApp, TextBundleError, TextBundleNote, TextBundleResult } from './types.js';

const TEXT_NAMES = ['text.md', 'text.markdown', 'text.mdown', 'text.mkd'];

/** One bundle's files in the archive: its text, and the `info.json` beside it. */
export interface BundleFiles {
  readonly dir: string;
  readonly textPath: string;
  readonly infoPath: string | undefined;
  readonly kind: 'markdown' | 'fountain';
}

/**
 * Every bundle the container holds, in natural path order. A `.bear2bk` and a Ulysses group hold many; a TextPack holds one.
 * `info.json`'s Fountain type chooses `text.fountain` before a Markdown name in its own bundle; a stray `text.fountain` beside a
 * Markdown bundle is not evidence, while a bundle with no Markdown body is a Fountain bundle of its own.
 */
export async function bundleFilesOf(archive: ImportArchive): Promise<BundleFiles[]> {
  const paths = archive.entries.map((entry) => entry.path);
  const fountainTypes = new Set<string>();
  for (const infoPath of paths.filter((path) => baseOf(path) === 'info.json')) {
    const read = await archive.read(infoPath);
    if (!read.ok) continue;
    try {
      const info = JSON.parse(new TextDecoder().decode(read.value)) as Record<string, unknown>;
      const type = typeof info['type'] === 'string' ? info['type'].toLowerCase() : '';
      if (type.includes('fountain')) fountainTypes.add(dirOf(infoPath));
    } catch {
      // A malformed info.json is not Fountain evidence.
    }
  }

  const markdown = new Map<string, string[]>();
  const fountain = new Map<string, string[]>();
  for (const path of paths) {
    const dir = dirOf(path);
    if (TEXT_NAMES.includes(baseOf(path))) markdown.set(dir, [...(markdown.get(dir) ?? []), path]);
    if (baseOf(path) === 'text.fountain') fountain.set(dir, [...(fountain.get(dir) ?? []), path]);
  }
  const infoAt = (dir: string): string | undefined => paths.find((path) => dirOf(path) === dir && baseOf(path) === 'info.json');
  const out: BundleFiles[] = [];
  for (const dir of new Set([...markdown.keys(), ...fountain.keys()])) {
    const markdownPaths = markdown.get(dir) ?? [];
    const fountainPaths = fountain.get(dir) ?? [];
    if (fountainTypes.has(dir)) {
      const textPath = fountainPaths[0] ?? markdownPaths[0];
      if (textPath !== undefined) out.push({ dir, textPath, infoPath: infoAt(dir), kind: 'fountain' });
      continue;
    }
    for (const textPath of markdownPaths) out.push({ dir, textPath, infoPath: infoAt(dir), kind: 'markdown' });
    if (markdownPaths.length === 0 && fountainPaths[0] !== undefined) out.push({ dir, textPath: fountainPaths[0], infoPath: infoAt(dir), kind: 'fountain' });
  }
  return out.sort((a, b) => naturalCompare(a.textPath, b.textPath));
}

/** One bundle read and mapped: its app, its body after that app's mapping, and what the mapping kept aside. */
export interface MappedBundle {
  readonly files: BundleFiles;
  readonly app: TextBundleApp;
  readonly title: string;
  readonly text: string;
  readonly notes: string[];
  readonly keywords: string[];
  readonly created?: string;
  readonly modified?: string;
  readonly authorship: boolean;
  readonly kind: 'markdown' | 'fountain';
}

export async function readBundle(archive: ImportArchive, files: BundleFiles): Promise<{ ok: true; value: MappedBundle } | { ok: false; error: TextBundleError }> {
  let info: Record<string, unknown> = {};
  if (files.infoPath !== undefined) {
    const read = await archive.read(files.infoPath);
    if (read.ok) {
      try {
        const parsed: unknown = JSON.parse(new TextDecoder().decode(read.value));
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) info = parsed as Record<string, unknown>;
      } catch {
        info = {};
      }
    }
  }
  const app = appOf(info);
  const read = await archive.read(files.textPath);
  if (!read.ok) return { ok: false, error: { kind: 'archive', message: read.error.message } };
  const decoded = decodePlainText(read.value);
  if (decoded.status === 'ask') return { ok: false, error: { kind: 'ask-encoding' } };
  if (decoded.status === 'too-large') return { ok: false, error: { kind: 'too-large', bytes: decoded.bytes, limit: decoded.limit } };
  if (decoded.status === 'too-many-lines') return { ok: false, error: { kind: 'too-many-lines', lines: decoded.lines, limit: decoded.limit } };

  let text = decoded.text;
  const notes: string[] = [];
  let keywords: string[] = [];
  const title = stringOf(info['title']) ?? '';
  let authorship = false;

  if (app === 'ulysses') {
    const result = ulyssesComments(text);
    text = result.body;
    notes.push(...result.notes);
  } else if (app === 'bear') {
    const result = bearTags(text, title);
    text = result.body;
    keywords = result.keywords;
  } else if (app === 'ia-writer') {
    const result = iaAuthorship(text);
    text = result.body;
    authorship = result.stripped;
  }
  return { ok: true, value: { files, app, title, text, notes, keywords, ...bundleDates(info), authorship, kind: files.kind } };
}

/** The title a bundle falls back to from its folder or text file name. */
export function fallbackTitle(bundle: MappedBundle): string {
  const folder = baseOf(bundle.files.dir);
  if (/\.textbundle$/i.test(folder)) return folder.replace(/\.textbundle$/i, '');
  return baseOf(bundle.files.textPath).replace(/\.(md|markdown|mdown|mkd|fountain)$/i, '');
}

/** The note descriptor for one bundle in a container's order. */
export function bundleNote(bundle: MappedBundle, unit: string, title: string, kind: 'markdown' | 'fountain'): TextBundleNote {
  const dir = bundle.files.dir;
  return {
    path: dir === '' ? baseOf(bundle.files.textPath) : dir,
    title,
    kind,
    keywords: kind === 'fountain' ? [] : bundle.keywords,
    unit,
    ...(bundle.created === undefined ? {} : { created: bundle.created }),
    ...(bundle.modified === undefined ? {} : { modified: bundle.modified }),
  };
}

export async function fountainError(archive: ImportArchive, path: string): Promise<TextBundleResult> {
  const read = await archive.read(path);
  if (!read.ok) return { ok: false, error: { kind: 'archive', message: read.error.message } };
  const decoded = decodePlainText(read.value);
  if (decoded.status === 'ask') return { ok: false, error: { kind: 'ask-encoding' } };
  if (decoded.status === 'too-large') return { ok: false, error: { kind: 'too-large', bytes: decoded.bytes, limit: decoded.limit } };
  if (decoded.status === 'too-many-lines') return { ok: false, error: { kind: 'too-many-lines', lines: decoded.lines, limit: decoded.limit } };
  return { ok: false, error: { kind: 'fountain', text: decoded.text } };
}

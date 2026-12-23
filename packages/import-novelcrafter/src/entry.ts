/**
 * One NovelCrafter codex entry (#292, epic #263): read from its folder — `entry.md` for its name, aliases, tags and
 * description, `metadata.json` for its type, relations and progressions, `notes.md` for its notes, and a thumbnail
 * kept as an asset so the commit stores it with the entry's research page.
 */

import { baseOf, dirOf } from '@caotang/import-core';
import { splitFrontMatter } from '@caotang/import-markdown';
import type { ImportArchive } from '@caotang/import-read/zip';
import { parseFrontMatterFields, type FrontMatterField } from '@caotang/store/frontmatter';

import { countProgressions, parseRelations, typeFromFolder, typeFromWord, type CodexType, type NovelCrafterCodexEntry } from './codex.js';
import { IMAGE_EXT, KNOWN_ENTRY_KEYS } from './files.js';

/** One codex entry from its folder, or null when its `entry.md` cannot be read. */
export async function readCodexEntry(
  archive: ImportArchive,
  entryMdPath: string,
  paths: readonly string[],
  assetData: Map<string, Uint8Array>,
  thumbnails: { ref: string; name: string; bytes: number }[],
): Promise<{ entry: NovelCrafterCodexEntry; progressions: number } | null> {
  const read = await archive.read(entryMdPath);
  if (!read.ok) return null;
  const entryDir = dirOf(entryMdPath);
  const folderName = baseOf(entryDir);
  const { front, body } = splitFrontMatter(new TextDecoder().decode(read.value));
  const fields: ReadonlyMap<string, FrontMatterField> = front !== null ? parseFrontMatterFields(front) : new Map();

  const scalar = (key: string): string | undefined => {
    const field = fields.get(key);
    if (field === undefined) return undefined;
    if (field.inline) return field.inline.join(', ');
    return field.scalar ?? undefined;
  };
  const listOf = (key: string): string[] => {
    const field = fields.get(key);
    if (field === undefined) return [];
    if (field.inline) return field.inline.filter((item) => item.trim() !== '');
    if (field.scalar !== undefined && field.scalar !== null && field.scalar.trim() !== '') return [field.scalar.trim()];
    return [];
  };

  // metadata.json: relations, a type word, progressions and a named thumbnail.
  let metadata: unknown = null;
  const metadataPath = entryDir === '' ? 'metadata.json' : `${entryDir}/metadata.json`;
  const metadataRead = await archive.read(metadataPath);
  if (metadataRead.ok) {
    try {
      metadata = JSON.parse(new TextDecoder().decode(metadataRead.value));
    } catch {
      metadata = null;
    }
  }
  const metaRecord = typeof metadata === 'object' && metadata !== null ? (metadata as Record<string, unknown>) : {};
  const metaWord = (key: string): string => (typeof metaRecord[key] === 'string' ? (metaRecord[key] as string) : '');

  const parentFolder = baseOf(dirOf(entryDir));
  const type: CodexType =
    typeFromFolder(parentFolder) ?? typeFromWord(metaWord('type')) ?? typeFromWord(metaWord('category')) ?? typeFromWord(scalar('type') ?? '') ?? typeFromWord(scalar('category') ?? '') ?? 'other';

  const customFields: Record<string, string | readonly string[]> = {};
  for (const [key, field] of fields) {
    if (KNOWN_ENTRY_KEYS.has(key.toLowerCase())) continue;
    if (field.inline) customFields[key] = [...field.inline];
    else if (field.scalar !== undefined && field.scalar !== null) customFields[key] = field.scalar;
  }

  let notes = '';
  const notesPath = entryDir === '' ? 'notes.md' : `${entryDir}/notes.md`;
  const notesRead = await archive.read(notesPath);
  if (notesRead.ok) notes = splitFrontMatter(new TextDecoder().decode(notesRead.value)).body.trim();

  // A thumbnail: one metadata.json names, else the first image in the entry folder.
  const thumbnail = await readThumbnail(archive, entryDir, paths, metaWord('thumbnail'), assetData, thumbnails);

  const entry: NovelCrafterCodexEntry = {
    path: entryDir === '' ? folderName : entryDir,
    name: scalar('name') ?? scalar('title') ?? folderName,
    type,
    aliases: listOf('aliases'),
    keywords: listOf('tags'),
    description: body.trim(),
    fields: customFields,
    relations: parseRelations(metadata),
    notes,
    ...(thumbnail === undefined ? {} : { thumbnail }),
  };
  return { entry, progressions: countProgressions(metadata) };
}

/**
 * Resolve a thumbnail to an asset ref and read its bytes, or undefined when the entry has none.
 *
 * The ref is a token of this source's own numbering, never the archive path: the commit replaces `](import:…)` only
 * (`rewritePictureRefs`, pictures.md D5) and its whole-batch validation refuses a ref with a space, so a path-shaped ref would
 * leave the research page pointing at nothing. The path stays the picture's display name.
 */
async function readThumbnail(
  archive: ImportArchive,
  entryDir: string,
  paths: readonly string[],
  named: string,
  assetData: Map<string, Uint8Array>,
  thumbnails: { ref: string; name: string; bytes: number }[],
): Promise<string | undefined> {
  const inFolder = paths.filter((path) => dirOf(path) === entryDir && IMAGE_EXT.test(path));
  let target: string | undefined;
  if (named !== '') {
    const base = baseOf(named);
    target = inFolder.find((path) => baseOf(path) === base) ?? paths.find((path) => baseOf(path) === base && IMAGE_EXT.test(path));
  }
  target = target ?? inFolder.find((path) => /thumbnail/i.test(baseOf(path))) ?? inFolder[0];
  if (target === undefined) return undefined;
  const read = await archive.read(target);
  if (!read.ok) return undefined;
  const ref = `import:novelcrafter-thumb-${thumbnails.length + 1}`;
  assetData.set(ref, read.value);
  thumbnails.push({ ref, name: baseOf(target), bytes: read.value.length });
  return ref;
}

/**
 * A document's snapshots: the snapshot index (`index.xml`, `snapshot.indexes`) paired with the RTF files beside it by their date
 * names, read like the document itself, oldest first. A snapshot whose file is missing keeps the index's own text where it has
 * one; every one not kept whole is a loss keyed to the snapshot.
 */

import type { ImportArchive } from '@caotang/import-read/zip';
import { attrOf, childText, children } from './binder.js';
import { BODY_CHARS, cap, readRtfFile, readXmlRoot, wordsIn, type Collected } from './files.js';
import { resolveMarks } from './markers.js';
import type { ScrivenerLoss, ScrivenerSnapshot } from './types.js';

interface SnapshotMeta {
  title: string;
  date: string;
  text: string;
}

export function projectPath(scrivx: string, tail: string): string {
  const slash = scrivx.lastIndexOf('/');
  const root = slash < 0 ? '' : scrivx.slice(0, slash);
  return root === '' ? tail : `${root}/${tail}`;
}

function snapshotFileName(date: string): string | undefined {
  const match = /^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2}):(\d{2}) ([+-]\d{4})$/.exec(date);
  return match === null ? undefined : `${match[1]}-${match[2]}-${match[3]}-${match[4]}${match[5]}.rtf`;
}

function snapshotTime(date: string): number {
  const match = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-])(\d{2})(\d{2})$/.exec(date);
  if (match === null) return Number.NaN;
  return Date.parse(`${match[1]}T${match[2]}${match[3]}${match[4]}:${match[5]}`);
}

/** Oldest first by date; items without a readable date, or with the same one, keep their order. */
function byTime<T>(items: readonly T[], dateOf: (item: T) => string): T[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const at = snapshotTime(dateOf(a.item));
      const bt = snapshotTime(dateOf(b.item));
      if (Number.isFinite(at) && Number.isFinite(bt) && at !== bt) return at - bt;
      return a.index - b.index;
    })
    .map((entry) => entry.item);
}

async function snapshotMeta(archive: ImportArchive, base: string): Promise<SnapshotMeta[]> {
  const parse = async (name: string): Promise<SnapshotMeta[]> => {
    const root = await readXmlRoot(archive, `${base}/${name}`);
    return children(root, 'Snapshot').flatMap((snapshot) => {
      const date = childText(snapshot, 'Date') || attrOf(snapshot, 'Date') || '';
      if (date === '') return [];
      const title = childText(snapshot, 'Title') || attrOf(snapshot, 'Title')?.trim() || 'Untitled snapshot';
      return [{ title, date, text: childText(snapshot, 'Text') }];
    });
  };
  const index = await parse('index.xml');
  const indexes = await parse('snapshot.indexes');
  if (index.length === 0) return indexes;
  return index.map((item) => ({ ...item, text: indexes.find((candidate) => candidate.date === item.date && candidate.title === item.title)?.text ?? item.text }));
}

/** The snapshots of the binder item `id` (`legacyId` in older projects) whose data folder is `data`, named under its `title`. */
export async function readSnapshots(
  archive: ImportArchive,
  scrivx: string,
  into: Collected,
  item: { id: string; legacyId: string; data: string; title: string },
): Promise<readonly ScrivenerSnapshot[]> {
  const { id, data, title: declaredTitle } = item;
  const snapshotIds = [...new Set([id, item.legacyId].filter((part) => part !== ''))];
  const bases = [`${data}/snapshots`, ...snapshotIds.flatMap((snapshotId) => [projectPath(scrivx, `Snapshots/${snapshotId}.snapshots`), projectPath(scrivx, `Snapshots/${snapshotId}`)])];
  const base = bases.find((candidate) => archive.entries.some((entry) => entry.path.startsWith(`${candidate}/`)));
  if (base === undefined) return [];
  const meta = await snapshotMeta(archive, base);
  if (meta.length === 0) return [];
  const rtfPaths = archive.entries
    .map((entry) => entry.path)
    .filter((path) => path.startsWith(`${base}/`) && /\.rtf$/i.test(path))
    .sort();
  const usedPaths = new Set<string>();
  const exactDates = meta.map((snapshot) => snapshotFileName(snapshot.date)).filter((name) => name !== undefined);
  // Some serialisations do not use date filenames. Only then pair the complete ordered RTF set by index;
  // when date-named members are partly present, a missing exact name is a loss rather than a guessed mismatch.
  const exactMatches = exactDates.filter((name) => rtfPaths.some((path) => path.endsWith(`/${name}`))).length;
  const ordinalByIndex = new Map(byTime(meta.map((snapshot, index) => ({ snapshot, index })), (entry) => entry.snapshot.date).map((entry, ordinal) => [entry.index, ordinal] as const));
  const keyedLoss = (loss: ScrivenerLoss, scanKey: string, index: number): ScrivenerLoss => ({
    ...loss,
    snapshotKey: scanKey,
    snapshotOrdinal: ordinalByIndex.get(index),
    snapshotCount: meta.length,
    snapshotDocumentId: id,
  });
  const out: ScrivenerSnapshot[] = [];
  for (const [index, snapshot] of meta.entries()) {
    const scanKey = `snapshot-${into.snapshotSequence++}`;
    const named = snapshotFileName(snapshot.date);
    const exact = named === undefined ? undefined : rtfPaths.find((candidate) => !usedPaths.has(candidate) && candidate.endsWith(`/${named}`));
    const path =
      named === undefined ? rtfPaths.find((candidate) => !usedPaths.has(candidate)) : (exact ?? (exactMatches === 0 && rtfPaths.length === meta.length ? rtfPaths[index] : undefined));
    if (path !== undefined) usedPaths.add(path);
    const read = path === undefined ? undefined : await readRtfFile(archive, path, `import:scrivener-${id}-snapshot-${index}-`);
    if (read === undefined) {
      // The index's own text, where it has one.
      const where = `${declaredTitle} / ${snapshot.title}`;
      if (snapshot.text === '') {
        into.losses.push(keyedLoss({ code: 'snapshot', title: where }, scanKey, index));
        continue;
      }
      const capped = cap(snapshot.text, BODY_CHARS);
      into.losses.push(keyedLoss({ code: 'snapshot-index', title: where }, scanKey, index));
      if (capped.truncated) into.losses.push(keyedLoss({ code: 'truncated', subject: 'body', title: where }, scanKey, index));
      out.push({ title: snapshot.title, date: snapshot.date, body: capped.text, words: wordsIn(capped.text), scanKey });
      continue;
    }
    const label = `${declaredTitle} snapshot “${snapshot.title}”`;
    const { body, notes, missing } = resolveMarks(read, []);
    if (missing > 0) into.losses.push(keyedLoss({ code: 'comments', title: label, count: missing }, scanKey, index));
    into.placeholders += read.placeholders;
    into.absorb(read, (loss) => keyedLoss({ ...loss, title: label }, scanKey, index), `${declaredTitle}: snapshot “${snapshot.title}”: `, scanKey);
    out.push({ title: snapshot.title, date: snapshot.date, body, words: wordsIn(body), scanKey, ...(notes === '' ? {} : { notes }) });
  }
  return byTime(out, (snapshot) => snapshot.date);
}

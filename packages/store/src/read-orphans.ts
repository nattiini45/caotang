// i18n: package-refs
/**
 * §2 step 4 of the load — [project-format.md §2](docs/architecture/project-format.md) and [codex.md §3](docs/architecture/codex.md):
 * orphan `docs/*` and `codex/*.md` files are imported, never deleted, and the codex's ids are checked once every import is done.
 *
 * The §5.2 rebuild (`recovery.ts`) runs the same imports over an empty manifest: an orphan after a torn write and a document after a
 * dead manifest are the same event with a different cause, so one implementation gives both a node.
 */

import type { ArtifactFs } from './artifact-fs.js';
import { codexFile, parseCodexFile } from './codex-file.js';
import { parseDocumentFile, type FrontMatterError } from './document-file.js';
import { encodingName, guessEncoding, type EncodingGuess, type EncodingIssue } from './encoding.js';
import type { CodexEntry, TreeNode } from './manifest.js';
import { CODEX_DIR, DOCS_DIR, FOUNTAIN_BODY_EXT, INK_BODY_EXT, bodyExtOf, bodyStemOf, isBodyType } from './paths.js';
import type { LoadNotice } from './read.js';
import type { ProjectState } from './state.js';
import { KEYWORDS_MAX, KEYWORD_CHARS_MAX, SYNOPSIS_MAX } from '@caotang/bus';
import { isIdWithPrefix, newId } from '@caotang/ids';

/**
 * A file's bytes and their text, the text `undefined` when the bytes are not UTF-8.
 *
 * Decoded here, strictly, rather than through `fs.read`, because a backend may decode leniently and the next save would then write
 * replacement characters over the file's bytes. A caller treats `undefined` as "hold this file as it is".
 */
export async function readUtf8(fs: ArtifactFs, path: string): Promise<{ text: string | undefined; bytes: Uint8Array }> {
  const bytes = await fs.readBytes(path);
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), bytes };
  } catch {
    return { text: undefined, bytes };
  }
}

/** Records a file whose bytes are not UTF-8 on the load's encoding report, and returns the entry so its notice can name the guess. */
export function recordEncodingIssue(issues: EncodingIssue[], path: string, kind: EncodingIssue['kind'], bytes: Uint8Array): EncodingIssue {
  const issue: EncodingIssue = { path, kind, size: bytes.length, encoding: guessEncoding(bytes) };
  issues.push(issue);
  return issue;
}

/** The parenthetical a `not UTF-8` notice carries: the guess, or an honest "we cannot tell". */
export function encodingDetail(guess: EncodingGuess): string {
  return guess === 'unknown'
    ? 'its bytes are binary, or an encoding Caotang does not recognize'
    : `its bytes look like ${encodingName(guess)}`;
}

/**
 * §2 step 4's name for an imported file, and the folder it lands in: under the manuscript, where the binder draws it (ui-modules
 * §2.1). §5.2 puts rebuild output "flat under a synthesized `Recovered` folder", the same place.
 */
export const RECOVERED_TITLE = 'Recovered';

const RECOVERED_PARENT = 'manuscript';

/** The highest sibling order under `parentId`, or 0 for none. */
function lastOrder(state: ProjectState, parentId: string, except?: string): number {
  return state.manifest.tree.filter((n) => n.parentId === parentId && n.id !== except).reduce((acc, n) => Math.max(acc, n.order), 0);
}

/**
 * A `Recovered` folder an earlier build left under the root, which the binder never drew, moves under the manuscript. It runs before
 * the orphan import, so the import finds the folder where it now is.
 */
export function placeRecoveredFolder(state: ProjectState): void {
  const stranded = state.manifest.tree.find((n) => n.type === 'folder' && n.title === RECOVERED_TITLE && n.parentId === 'root');
  if (stranded === undefined) return;
  stranded.order = lastOrder(state, RECOVERED_PARENT, stranded.id) + 10;
  stranded.parentId = RECOVERED_PARENT;
}

/** The `Recovered` folder, created on demand; a normal node, so the next save persists it. */
export function recoveredFolder(state: ProjectState, now: Date): string {
  const existing = state.manifest.tree.find((n) => n.type === 'folder' && n.title === RECOVERED_TITLE && n.parentId === RECOVERED_PARENT);
  if (existing) return existing.id;

  const id = newId('n', { taken: new Set(state.manifest.tree.map((n) => n.id)) });
  const stamp = now.toISOString();
  const folder: TreeNode = {
    id,
    parentId: RECOVERED_PARENT,
    type: 'folder',
    title: RECOVERED_TITLE,
    order: lastOrder(state, RECOVERED_PARENT) + 10,
    status: null,
    label: null,
    keywords: [],
    synopsis: '',
    notes: '',
    createdAt: stamp,
    updatedAt: stamp,
  };
  state.manifest.tree.push(folder);
  return id;
}

/** The title of a raw Ink file the load imports: the first is "Recovered dialogue", and the rest are numbered after it. */
function inkOrphanTitle(index: number): string {
  return index === 0 ? 'Recovered dialogue' : `Recovered dialogue ${index + 1}`;
}

/** The front matter an imported document starts from: its file name as its title, and nothing else. */
interface OrphanMeta {
  title: string;
  status: string | null;
  label: string | null;
  keywords: string[];
  synopsis: string;
  body: string;
}

/**
 * Brings imported metadata inside §2's field contracts, so a hand-made file cannot produce a manifest that fails the next open. The
 * body is never touched.
 */
function fitFieldContracts(meta: OrphanMeta, id: string, path: string, notices: LoadNotice[]): void {
  if (meta.title.trim() === '') {
    notices.push({ path, message: 'a recovered document has no title in its front matter, so its file name is its title' });
    meta.title = id;
  }
  if (meta.synopsis.length > SYNOPSIS_MAX) {
    notices.push({ path, message: `synopsis is ${meta.synopsis.length} chars; trimmed to ${SYNOPSIS_MAX} to satisfy the §2 field contract` });
    meta.synopsis = meta.synopsis.slice(0, SYNOPSIS_MAX);
  }
  if (meta.keywords.length > KEYWORDS_MAX || meta.keywords.some((k) => k.length > KEYWORD_CHARS_MAX)) {
    notices.push({ path, message: `keywords trimmed to max ${KEYWORDS_MAX} entries of ${KEYWORD_CHARS_MAX} chars (§2)` });
    meta.keywords = meta.keywords.slice(0, KEYWORDS_MAX).map((k) => k.slice(0, KEYWORD_CHARS_MAX));
  }
}

/**
 * §2 step 4 — orphan `docs/*` files are imported, never deleted.
 *
 * A file named for a node that already exists is declined and kept: importing it would give the tree two nodes with one id, or a
 * document two bodies. A file whose stem is not a node id is an unknown file in §1's sense and is left alone: minting an id for it
 * would point the tree at a file that does not exist.
 */
export async function importOrphanDocuments(
  fs: ArtifactFs,
  state: ProjectState,
  orphans: readonly string[],
  notices: LoadNotice[],
  now: Date,
  encodingIssues: EncodingIssue[] = [],
): Promise<string[]> {
  if (orphans.length === 0) return [];

  const takenNodes = new Map(state.manifest.tree.map((n) => [n.id, n] as const));
  const shadowed = orphans.filter((name) => takenNodes.has(bodyStemOf(name)));
  for (const name of shadowed) {
    const path = `${DOCS_DIR}/${name}`;
    state.declinedDocFiles.add(name);
    // Kept as text for an export when it is text; bytes that are not UTF-8 stay on disk only.
    const held = await readUtf8(fs, path);
    const text = held.text;
    if (text !== undefined) state.declinedText.set(path, text);
    const holder = takenNodes.get(bodyStemOf(name));
    const reason =
      holder !== undefined && isBodyType(holder.type)
        ? 'not imported: the node already has a body under the name its kind uses — importing this file too would give it two bodies; left untouched'
        : 'not imported: the file is named for a node that is not a document (a folder) — importing it would give the tree two nodes with one id; left untouched';
    let nonUtf8 = '';
    if (text === undefined) {
      const issue = recordEncodingIssue(encodingIssues, path, 'document', held.bytes);
      nonUtf8 = `; its text is not UTF-8 (${encodingDetail(issue.encoding)}), so it is not carried into an export`;
    }
    notices.push({ path, message: reason + nonUtf8 });
  }

  const candidates = orphans.filter((name) => !shadowed.includes(name));
  const importable = candidates.filter((name) => isIdWithPrefix('n', bodyStemOf(name)));
  for (const name of candidates.filter((name) => !importable.includes(name))) {
    notices.push({
      path: `${DOCS_DIR}/${name}`,
      message: 'a file in the documents folder is not named as a document, so it is left untouched and is not part of the project',
    });
  }
  if (importable.length === 0) return [];

  const imported: string[] = [];
  const parentId = recoveredFolder(state, now);
  const order = lastOrder(state, parentId);

  let inkCount = 0;
  for (const [i, name] of importable.sort().entries()) {
    const id = bodyStemOf(name);
    const path = `${DOCS_DIR}/${name}`;
    // A `.ink` file has no front matter (dialogue-narrative.md §2.2), so it is taken whole; a `.fountain` file's is read as prose's is.
    const ext = bodyExtOf(name);
    const isInk = ext === INK_BODY_EXT;
    const kind = ext === FOUNTAIN_BODY_EXT ? 'screenplay' : isInk ? 'branching' : undefined;
    // A body that is not UTF-8 is imported as a held node: in the tree, with no text in the state, and its file never rewritten.
    const orphanRead = await readUtf8(fs, path);
    const raw = orphanRead.text;
    const stamp = now.toISOString();
    const meta: OrphanMeta = { title: id, status: null, label: null, keywords: [], synopsis: '', body: raw ?? '' };

    if (isInk) {
      // A raw Ink file's id would be the title the writer sees, so it gets a readable name.
      meta.title = inkOrphanTitle(inkCount);
      inkCount += 1;
      notices.push({ path, message: `a raw Ink file has no title, so it is titled "${meta.title}"` });
    } else if (raw !== undefined) {
      try {
        const parsed = parseDocumentFile(raw);
        const { title, status, label, keywords, synopsis } = parsed.frontMatter;
        Object.assign(meta, { title, status, label, keywords, synopsis, body: parsed.body });
      } catch (cause) {
        notices.push({
          path,
          message: `the front matter of a recovered document cannot be read (${(cause as FrontMatterError).message}); it is imported under its file name, and its body is kept whole`,
        });
      }
    }
    fitFieldContracts(meta, id, path, notices);
    const { title } = meta;

    state.manifest.tree.push({
      id,
      parentId,
      type: isInk ? 'dialogue' : 'document',
      title,
      order: order + (i + 1) * 10,
      status: meta.status,
      label: meta.label,
      keywords: meta.keywords,
      synopsis: meta.synopsis,
      notes: '',
      ...(kind === undefined ? {} : { kind }),
      createdAt: stamp,
      updatedAt: stamp,
    });
    if (raw === undefined) {
      state.declinedDocFiles.add(name);
      const issue = recordEncodingIssue(encodingIssues, path, 'document', orphanRead.bytes);
      notices.push({
        path,
        message:
          `imported as a Recovered document under the ${RECOVERED_TITLE} folder (§2 step 4), but its body is not UTF-8 text ` +
          `(${encodingDetail(issue.encoding)}): ` +
          'the document is held and opens empty; the file is left untouched on disk, and saving will not overwrite it',
        say:
          `“${title}” was in the project’s folder but not in the project, so it is added under ${RECOVERED_TITLE}. ` +
          'Caotang cannot read its text, so it opens empty, and saving will not overwrite its file.',
        messageRef: {
          id: 'store.load.recoveredUnreadable',
          message:
            '“{title}” was in the project’s folder but not in the project, so it is added under {folder}. Caotang cannot read its text, so it opens empty, and saving will not overwrite its file.',
          values: { title, folder: RECOVERED_TITLE },
        },
      });
    } else {
      state.documents.set(id, { id, body: meta.body, revision: 0 });
      notices.push({
        path,
        message: `imported as a Recovered document under the ${RECOVERED_TITLE} folder (§2 step 4)`,
        say: `“${title}” was in the project’s folder but not in the project, so it is added under ${RECOVERED_TITLE}.`,
        messageRef: {
          id: 'store.load.recovered',
          message: '“{title}” was in the project’s folder but not in the project, so it is added under {folder}.',
          values: { title, folder: RECOVERED_TITLE },
        },
      });
    }
    imported.push(name);
  }

  return imported;
}

/**
 * codex.md §3 — "file with no manifest entry → recovered like orphan `docs/*.md`": imported as a codex entry from the redundancy
 * file's own metadata. Timestamps stay absent (the file carries none); `origin` and `sources` come from the file (codex.md §10 K4).
 *
 * A file the load cannot take (not UTF-8, unreadable front matter, or an id the manifest already holds) is declined: recorded so the
 * next save's prune does not delete the only copy (state.ts `declinedCodexFiles`).
 */
export async function importOrphanCodex(
  fs: ArtifactFs,
  state: ProjectState,
  notices: LoadNotice[],
  encodingIssues: EncodingIssue[] = [],
): Promise<string[]> {
  const present = (await fs.listFiles(CODEX_DIR)).filter((name) => name.endsWith('.md'));
  if (present.length === 0) return [];

  const known = new Set((state.manifest.codex ?? []).map((entry) => `${entry.id}.md`));
  const nodeIds = new Set(state.manifest.tree.map((n) => n.id));
  const orphans: string[] = [];

  for (const name of present) {
    if (known.has(name)) continue;
    const stem = name.slice(0, -3);
    const path = codexFile(stem);
    if (!isIdWithPrefix('c', stem)) {
      notices.push({ path, message: 'not a codex entry file: codex.md §3 names them `<entry-id>.md`; left untouched as an unknown file' });
      continue;
    }

    const codexRead = await readUtf8(fs, path);
    const raw = codexRead.text;
    if (raw === undefined) {
      state.declinedCodexFiles.add(name);
      const issue = recordEncodingIssue(encodingIssues, path, 'codex', codexRead.bytes);
      notices.push({
        path,
        message:
          `not UTF-8 text (${encodingDetail(issue.encoding)}), so the entry is not imported; ` +
          'the file is kept untouched and the next save will not remove it',
      });
      continue;
    }
    const decline = (message: string): void => {
      state.declinedCodexFiles.add(name);
      state.declinedText.set(path, raw);
      notices.push({ path, message });
    };
    let parsed;
    try {
      parsed = parseCodexFile(raw);
    } catch (cause) {
      decline(
        `unreadable codex front matter (${(cause as FrontMatterError).message}); entry not imported; ` +
          'the file is kept and the next save will not remove it',
      );
      continue;
    }

    // Reported for every file read, so this path says what the manifest path says about the same value (codex.md §2).
    for (const note of parsed.coercions) notices.push({ path, message: note });

    const { frontMatter } = parsed;
    // codex.md §3: "manifest wins over redundancy files"; a second file carrying an id is kept, as it may hold text the entry does not.
    if ((state.manifest.codex ?? []).some((entry) => entry.id === frontMatter.id)) {
      decline(
        'its front matter names a codex entry the manifest already holds; ' +
          'the manifest wins (codex.md §3) and this file is kept untouched',
      );
      continue;
    }

    const dangling = frontMatter.attachments.filter((id) => !nodeIds.has(id));
    if (dangling.length > 0) {
      notices.push({ path, message: `dropped ${dangling.length} attachment id(s) that do not resolve (${dangling.join(', ')})` });
    }

    const entry: CodexEntry = {
      id: frontMatter.id,
      name: frontMatter.name,
      aliases: frontMatter.aliases,
      type: frontMatter.type,
      description: parsed.description,
      includePolicy: frontMatter.includePolicy,
      caseSensitive: frontMatter.caseSensitive,
      exclude: frontMatter.exclude,
      attachments: frontMatter.attachments.filter((id) => nodeIds.has(id)),
      keywords: frontMatter.keywords,
      ...(frontMatter.visualRefs === undefined ? {} : { visualRefs: frontMatter.visualRefs }),
      ...(frontMatter.details === undefined ? {} : { details: frontMatter.details }),
      ...(frontMatter.references === undefined ? {} : { references: frontMatter.references }),
      ...(frontMatter.relations === undefined ? {} : { relations: frontMatter.relations }),
      origin: frontMatter.origin,
      sources: frontMatter.sources,
    };

    if (state.manifest.codex === undefined) state.manifest.codex = [];
    state.manifest.codex.push(entry);
    orphans.push(name);
    notices.push({
      path,
      // A file named for another id than its front matter's leaves a file no entry owns, which the next save prunes (write.ts
      // `pruneCodexFiles`); the notice says so, and that the text is kept under the entry's own id.
      message:
        entry.id === stem
          ? `imported codex entry "${entry.name}" from its redundancy file (codex.md §3)`
          : `imported codex entry "${entry.name}" as ${entry.id}, but ${path} is named for ${stem}; ` +
            `${path} is removed on the next save and the text is kept under codex/${entry.id}.md`,
      say: `The codex entry “${entry.name}” was in the project’s folder but not in the project, so it is added to the codex.`,
      messageRef: {
        id: 'store.load.recoveredCodexEntry',
        message: 'The codex entry “{name}” was in the project’s folder but not in the project, so it is added to the codex.',
        values: { name: entry.name },
      },
    });
  }

  return orphans;
}

/**
 * codex.md §2's two load-time referential rules, in one pass: a dangling `attachments` id is dropped with a warning, and so is a
 * `sources` citation whose `docId` dangles ("same rule as `attachments`").
 *
 * It runs after §2 step 4's imports, the first point at which "does this id resolve?" has an answer: an id that dangles before an
 * orphan is adopted may resolve after. Node ids are never reused, so one that does not resolve now never will.
 */
export function dropDanglingCodexIds(state: ProjectState, notices: LoadNotice[]): void {
  const nodeIds = new Set(state.manifest.tree.map((n) => n.id));
  for (const entry of state.manifest.codex ?? []) {
    const kept = entry.attachments.filter((id) => nodeIds.has(id));
    const dropped = entry.attachments.length - kept.length;
    if (dropped > 0) {
      entry.attachments = kept;
      notices.push({
        path: `codex.${entry.id}.attachments`,
        message: `dropped ${dropped} attachment id(s) that do not resolve (${kept.length} kept)`,
      });
    }

    const sources = entry.sources ?? [];
    const liveSources = sources.filter((source) => nodeIds.has(source.docId));
    const lostSources = sources.length - liveSources.length;
    if (lostSources > 0) {
      entry.sources = liveSources;
      notices.push({
        path: `codex.${entry.id}.sources`,
        message: `dropped ${lostSources} source(s) citing a docId that does not resolve (${liveSources.length} kept)`,
      });
    }
  }
}

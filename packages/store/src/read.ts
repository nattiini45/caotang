// i18n: package-refs
/**
 * Artifact load path — [project-format.md §2 "Validation (load-time, in order)"](docs/architecture/project-format.md).
 *
 * The load-time order in §2 is reproduced exactly and is load-bearing: parse → version gate → per-field schema → referential
 * integrity. Stopping early on a fatal step matters because each later step assumes the earlier one held.
 *
 * What is canonical where (§4): the file body is the irreplaceable content, the manifest is structural truth, front matter is a
 * redundancy copy, and `derived.*` is never trusted over a recompute. So the loader takes structure and metadata from
 * `caotang.json` and body text from `docs/*`, and a front-matter/manifest divergence is a notice, not a refusal.
 *
 * §2 step 4 is an import step: orphan `docs/*` and `codex/*.md` files are imported, never deleted (`read-orphans.ts`). A load fed a
 * snapshot's bytes rather than `caotang.json` is the §5 recovery ladder's business; see `recovery.ts`.
 */

import type { MessageRef } from '@caotang/i18n';
import { isRecord } from '@caotang/ids';

import type { ArtifactFs } from './artifact-fs.js';
import { DOCS_DIR, INK_BODY_EXT, bodyExtOf, bodyNamesOf, isBodyFileName, isBodyType } from './paths.js';
import type { EncodingIssue } from './encoding.js';
import { parseDocumentFile, type FrontMatterError } from './document-file.js';
import { validateManifest, type ValidationReport } from './validate.js';
import { PRODUCTION_FORMAT, type AppliedMigration, type FormatContext } from './migrations.js';
import type { Manifest, TreeNode } from './manifest.js';
import { backfillProjectIdentity } from './project-identity.js';
import { joinWords } from './folder-digests.js';
import { readAgentFiles } from './agent-files-fs.js';
import { readSkills } from './skills-fs.js';
import { readCarried } from './carried-extensions-fs.js';
import { createProjectState, rebuildDerived, type ProjectState } from './state.js';
import {
  dropDanglingCodexIds,
  encodingDetail,
  importOrphanCodex,
  importOrphanDocuments,
  placeRecoveredFolder,
  readUtf8,
  recordEncodingIssue,
  tellWriter,
} from './read-orphans.js';

export { RECOVERED_TITLE, importOrphanCodex, importOrphanDocuments, recoveredFolder } from './read-orphans.js';

export class ManifestUnreadableError extends Error {
  constructor(
    message: string,
    readonly path: string,
  ) {
    super(message);
    this.name = 'ManifestUnreadableError';
  }
}

export class ProjectValidationError extends Error {
  constructor(
    message: string,
    readonly report: ValidationReport,
  ) {
    super(message);
    this.name = 'ProjectValidationError';
  }
}

/**
 * A `caotang.json` this build refuses to open, rather than rebuild: it names another app, or it is in a format this build does not read
 * (project-format §3 step 2, "refused with a clear message"). The §5 recovery ladder is for a file that will not parse or will not
 * load, not for one written by a newer Caotang, which a rebuild would flatten into this build's format. The message is the writer's:
 * it names what the file is and what to do, and nothing was written.
 */
export class ProjectRefusedError extends ProjectValidationError {
  constructor(message: string, report: ValidationReport) {
    super(message, report);
    this.name = 'ProjectRefusedError';
  }
}

export interface LoadNotice {
  /** Field path, e.g. `tree[2].kind` or `top-level.foo`. */
  path: string;
  /** What the load did, for logs, tools and tests. It may name a path, an id or a spec section, so it is not shown to the writer as it is. */
  message: string;
  /**
   * The same notice as a whole sentence in the writer's words, when one can be written: it names an item by its title, never by its id,
   * its file name or a spec section. A notice without one is counted, not quoted, where an open speaks to the writer (lifecycle.ts).
   */
  say?: string;
  /**
   * I7: the writer-facing sentence as a message reference, when `say` has one. The English `say`
   * stays as written; a UI renders the catalogue entry when it can, and this sentence otherwise.
   */
  messageRef?: MessageRef;
  /**
   * Set on a notice for a field the file carries that Caotang keeps in memory and does not use (project-format §6): the field's name. The next
   * save drops every such field, so only these notices say that something will be dropped (the open notice counts them, App.tsx).
   */
  droppedField?: string;
}

export interface LoadResult {
  state: ProjectState;
  report: ValidationReport;
  notices: LoadNotice[];
  /** §2 step 4: orphan `docs/*.md` with no tree entry. Imported, never deleted. */
  orphans: string[];
  /** codex.md §3: orphan `codex/*.md` with no manifest entry. Same treatment. */
  orphanCodex: string[];
  /**
   * Every file the load found whose bytes are not UTF-8 text, each with a
   * best guess at what they are (encoding.ts). A `notices` entry says the same
   * thing in prose; this is the structured copy a caller acts on — a preview or
   * convert step reads the path and the guess rather than re-deriving them.
   * Empty when every file the load touched decoded cleanly.
   */
  encodingIssues: EncodingIssue[];
}

export interface ReadOptions {
  /**
   * Load from these bytes instead of reading `caotang.json`. The §5 ladder walks
   * `caotang.json.bak.1..3` by handing each generation to this same loader, so
   * "load a manifest" and "load the project's manifest" stay one code path with
   * one set of validation rules — a ladder that parsed snapshots by a different
   * route would be a second, quieter dialect.
   */
  manifestText?: string;
  /** Path the bytes came from, for error messages. Defaults to `caotang.json`. */
  manifestPath?: string;
  /** Timestamp for nodes created while importing orphans. Defaults to now. */
  now?: Date;
  /** The random part of an EPUB identifier this load mints, if a project lacks one. A test pins it; the app does not. */
  uuid?: () => string;
  /** The locale a missing project language is read from. Defaults to the app's. */
  locale?: string;
  /**
   * Which steps this build knows, and which version it is at — handed to
   * `validateManifest` unchanged. Defaults to the production context.
   *
   * It is one option for one reason: §2's order says the version gate and the
   * migration run *before* the field checks, so a build that can migrate is a
   * build whose validation is not the same function as a build that cannot. The
   * loader is the only place that knows which build this is, so it is the only
   * place allowed to answer.
   */
  format?: FormatContext;
}

const KNOWN_TOP_LEVEL = new Set([
  'app',
  'formatVersion',
  'project',
  'vocabulary',
  'tree',
  'derived',
  'codex',
  'codexDetailFields',
  'filters',
  'goals',
  'recipes',
  'disabledSkills',
  'macros',
  'agent',
  'hall',
  'codexTypeLabels',
  'review',
  'timeline',
  'assets',
  'assetLinks',
]);

/**
 * The node fields this build writes (project-format.md §2's field table and its
 * media note), and so the fields a load must not call unknown.
 *
 * The list is the writer's, kept by hand: `kind`, `shot` and `dialogue` are the
 * media-track fields a screenplay, a storyboard or a dialogue node carries, and
 * they are written by the serializer like any other. A list that lacked them
 * made every such project hear, on every open, that three of its own fields
 * would be "dropped on next save" — which is a lie, because the writer writes
 * them again.
 *
 * `test/read-refusal.test.ts` checks this list against the serializer rather
 * than against a copy of it, so a field added to a node later fails that test
 * until the load learns it. The set is exported for that comparison: the gate
 * has to diff the reader's own list against the writer's output, and a second
 * copy of the list in the test is exactly the drift the gate exists to catch.
 */
export const KNOWN_NODE_KEYS = new Set([
  'id',
  'parentId',
  'type',
  'title',
  'order',
  'status',
  'label',
  'keywords',
  'synopsis',
  'notes',
  'createdAt',
  'updatedAt',
  'kind',
  'shot',
  'dialogue',
  'comic',
  'comicPage',
  'showMeta',
  'episodeMeta',
  'publish',
  'style',
]);

/** What a backfill (epub-metadata.md) set, said once: a value the writer did not type is worth a line. */
const BACKFILL_NOTICES: Readonly<Record<string, { message: string; say: string }>> = {
  'project.language': {
    message: 'the project had no language, so it is set from the app locale; change it in the project panel',
    say: 'The project had no language, so it is set from the app’s language. You can change it in the project panel.',
  },
  'project.identifier.uuid': {
    message: 'the project had no EPUB identifier, so one was made, and the project keeps it from now on',
    say: 'The project had no book identifier for EPUB, so Caotang made one, and the project keeps it from now on.',
  },
};

/** The front-matter fields compared with the manifest's, in the order a divergence names them. */
const DIVERGENCE_FIELDS = ['title', 'status', 'label', 'synopsis', 'id'] as const;

/**
 * §6: a manifest that arrived at an older `formatVersion` is upgraded in memory,
 * and the user is told — the file on disk is still at the old version until they
 * save, so "this project was migrated" and "this file was rewritten" are two
 * different facts and the notice has to distinguish them.
 *
 * Empty for every project until format v2 exists, which is the point: this is the
 * hook that makes an in-memory migration visible instead of silent.
 */
function migrationNotices(applied: readonly AppliedMigration[]): LoadNotice[] {
  return applied.map((step) => ({
    path: 'formatVersion',
    message:
      `migrated in memory v${step.from} → v${step.to} (${step.describe}); ` +
      'the file is rewritten at the current version on the next save (§6)',
    say: 'This project was saved by an older version of Caotang. It opened as it is, and the next save writes it in the current format.',
  }));
}

/** §6: unknown fields are kept in memory and dropped on next save, with a notice. */
function unknownFieldNotices(parsed: Record<string, unknown>): LoadNotice[] {
  const notices: LoadNotice[] = [];
  for (const key of Object.keys(parsed)) {
    if (!KNOWN_TOP_LEVEL.has(key)) {
      notices.push({
        path: `top-level.${key}`,
        message: `unknown field "${key}" kept in memory and dropped on next save`,
        droppedField: key,
      });
    }
  }
  const tree = Array.isArray(parsed['tree']) ? parsed['tree'] : [];
  tree.forEach((node, i) => {
    if (!isRecord(node)) return;
    for (const key of Object.keys(node)) {
      if (!KNOWN_NODE_KEYS.has(key)) {
        notices.push({
          path: `tree[${i}].${key}`,
          message: `unknown node field "${key}" kept in memory and dropped on next save`,
          droppedField: key,
        });
      }
    }
  });
  return notices;
}

/**
 * The writer's words for a manifest this build refuses to open, or `null` when the failure is one the recovery ladder answers. A file that
 * names another app is refused, and so is a `formatVersion` above this build's (validate.ts steps 1 and 2). A version below 1, or one that is
 * not a whole number, is a damaged file and stays with the ladder.
 */
function refusalOf(path: string, parsed: Record<string, unknown>, firstPath: string | undefined, current: number): string | null {
  if (firstPath === 'app') {
    const named = typeof parsed['app'] === 'string' ? `the app “${parsed['app']}”` : 'no app name';
    return `${path} names ${named}, so it is not a Caotang project, and Caotang will not open it. Nothing was written.`;
  }
  const version = parsed['formatVersion'];
  if (firstPath === 'formatVersion' && typeof version === 'number' && Number.isInteger(version) && version > current) {
    return `This project was saved in format version ${version}, and this version of Caotang reads up to version ${current}, so it will not open the project. Open it in a newer Caotang. Nothing was written.`;
  }
  return null;
}

/** The manifest text, parsed: a file that is missing, not JSON or not an object cannot be read at all. */
async function readManifestObject(fs: ArtifactFs, path: string, manifestText: string | undefined): Promise<Record<string, unknown>> {
  let text = manifestText;
  if (text === undefined) {
    try {
      text = await fs.read(path);
    } catch {
      throw new ManifestUnreadableError(`no ${path} in the project folder`, path);
    }
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    throw new ManifestUnreadableError(`${path} is not parseable JSON: ${(cause as Error).message}`, path);
  }
  if (!isRecord(parsed)) throw new ManifestUnreadableError(`${path} is not a JSON object`, path);
  return parsed;
}

export async function readProject(fs: ArtifactFs, options: ReadOptions = {}): Promise<LoadResult> {
  const path = options.manifestPath ?? 'caotang.json';
  const parsed = await readManifestObject(fs, path, options.manifestText);
  const docFiles = (await fs.listFiles(DOCS_DIR)).filter(isBodyFileName);

  const format = options.format ?? PRODUCTION_FORMAT;
  const report = validateManifest(parsed, { docFiles, format });
  if (!report.ok) {
    const first = report.errors[0];
    const refusal = refusalOf(path, parsed, first?.path, format.current);
    if (refusal !== null) throw new ProjectRefusedError(refusal, report);
    throw new ProjectValidationError(
      `${path} failed validation at ${first?.path ?? '$'}: ${first?.message ?? 'unknown error'}`,
      report,
    );
  }

  // The state is built from the manifest that was *validated*, which is the
  // input only when no migration ran. The two diverge the moment §6's branch is
  // live, and this line is the whole reason they must not: a state assembled
  // from the raw parse is a project that was never checked. Guarded in
  // `test/migration-path.test.ts`, where a substituted registry makes the halves differ.
  const manifest = report.manifest ?? (parsed as unknown as Manifest);
  // epub-metadata.md: a project that predates the identifier and the language gets them here, once. The save that
  // follows writes them, and the notice says so, because a value the writer did not type is worth a line.
  const backfilled = backfillProjectIdentity(manifest, { uuid: options.uuid, locale: options.locale });
  const state = createProjectState(manifest, { now: options.now });
  const notices = migrationNotices(report.migrations);
  for (const field of backfilled) {
    const notice = BACKFILL_NOTICES[field];
    if (notice !== undefined) notices.push({ path: field, ...notice });
  }
  // A value the validator coerced or dropped (a citation with a bad offset, an
  // origin read as 'agent') is said on the same channel as everything else the load
  // reports. The report keeps its own copy for callers that read it there.
  for (const warning of report.warnings) notices.push({ path: warning.path, message: warning.message });
  // Run against the *effective* manifest, not the bytes we read: a §6 migration
  // is the step that reconciles a file with the current schema, so a field the
  // migration renamed is not "unknown, kept and dropped" — it was consumed. A
  // notice that described the pre-migration file would be a lie about what the
  // next save actually drops.
  notices.push(...unknownFieldNotices(manifest as unknown as Record<string, unknown>));

  const encodingIssues: EncodingIssue[] = [];
  for (const node of manifest.tree) {
    if (isBodyType(node.type)) await readBody(fs, state, node, docFiles, notices, encodingIssues);
  }

  // Documents first, then codex: a codex entry may be attached to a document that only exists as an orphan, so the dangling-id
  // drop has to sit after both imports.
  // that only exists as an orphan, and dropping that attachment — or a `sources`
  // citation naming it — as "dangling" before the document is in the tree would
  // lose both real links. `dropDanglingCodexIds` is the only implementation of
  // that rule and it has to sit here, after both imports.
  placeRecoveredFolder(state);
  await importOrphanDocuments(fs, state, report.orphans, notices, options.now ?? new Date(), encodingIssues);
  const orphanCodex = await importOrphanCodex(fs, state, notices, encodingIssues);
  dropDanglingCodexIds(state, notices);
  await importSkills(fs, state, notices);
  await importCarried(fs, state, notices);
  await importAgentFiles(fs, state, notices, encodingIssues);
  if (await fs.exists('sources.json')) {
    await (await import('./project-source-shelf.js')).readProjectSourceShelf(fs, state, notices);
  }
  if (await fs.exists('research.json')) {
    await (await import('./project-research.js')).readProjectResearch(fs, state, notices);
  }

  // §2's "loader recomputes on open if absent", and it runs **here** for a
  // reason that is not tidiness: an orphan document imported three lines above
  // has a body and no count, so a rebuild placed before the import would cover
  // the manifest's own documents and silently skip every file §2 step 4 just
  // adopted. This is the first point at which `state.documents` is complete.
  rebuildDerived(state, { now: options.now });

  return { state, report, notices, orphans: report.orphans, orphanCodex, encodingIssues };
}

/**
 * One body node's file into the state. The file is the name its kind gives, or the `.md` a save wrote before the kind had one (the
 * dual read); validateManifest made one of them exist. The manifest wins on metadata, and a divergence is a notice.
 */
async function readBody(
  fs: ArtifactFs,
  state: ProjectState,
  node: TreeNode,
  docFiles: readonly string[],
  notices: LoadNotice[],
  encodingIssues: EncodingIssue[],
): Promise<void> {
  // The file the folder holds for this node: its kind's own name, or the `.md` a save wrote before the kind had one
  // (the dual read). validateManifest made one of the names exist, so the fallback only names the error.
  const names = bodyNamesOf(node);
  const docName = names.find((name) => docFiles.includes(name)) ?? names[0] ?? '';
  const docPath = `${DOCS_DIR}/${docName}`;
  const docRead = await readUtf8(fs, docPath);
  const raw = docRead.text;
  const keepWhole = (): void => {
    state.documents.set(node.id, { id: node.id, body: raw ?? '', revision: 0 });
  };
  if (raw === undefined) {
    // The node is kept with no body record, and the writer will not save over its file (write.ts).
    // reads the project can put replacement characters into the file.
    state.declinedDocFiles.add(docName);
    const issue = recordEncodingIssue(encodingIssues, docPath, 'document', docRead.bytes);
    tellWriter(notices, docPath, `the document “${node.title}” is not UTF-8 text (${encodingDetail(issue.encoding)}), so it is held: it opens empty, its file is left as it is, and saving will not overwrite it`, {
      id: 'store.load.unreadableDocument',
      message:
        'Caotang cannot read the text of “{title}”, so it opens empty. Its file is left as it is, and saving will not overwrite it.',
      values: { title: node.title },
    });
    return;
  }
  // An Ink body is the file, whole: Ink has no front matter, and a `---` block in it is story (dialogue-narrative.md §2.2).
  // reads as story (dialogue-narrative.md §2.2), so there is nothing to parse and no divergence to report.
  if (bodyExtOf(docName) === INK_BODY_EXT) {
    keepWhole();
    return;
  }
  let parsedDoc;
  try {
    parsedDoc = parseDocumentFile(raw);
  } catch (cause) {
    tellWriter(notices, docPath, `the front matter of “${node.title}” cannot be read (${(cause as FrontMatterError).message}); its body is kept and the manifest’s details are used`, {
      id: 'store.load.unreadableFrontMatter',
      message:
        'The details at the top of “{title}” could not be read. Its text is kept, and the project’s own details for it are used.',
      values: { title: node.title },
    });
    keepWhole();
    return;
  }

  const { frontMatter } = parsedDoc;
  // The manifest wins on metadata. A divergence is worth surfacing — it means
  // somebody edited a file by hand or a write was interrupted — but it is not
  // a reason to refuse the project.
  const divergences: string[] = DIVERGENCE_FIELDS.filter((field) => frontMatter[field] !== node[field]);
  if (frontMatter.keywords.length !== node.keywords.length || frontMatter.keywords.some((k, i) => k !== node.keywords[i])) {
    divergences.push('keywords');
  }
  if (divergences.length > 0) {
    // The id is not a detail the writer sees, so a file that differs only there is said without naming a field.
    const named = divergences.filter((field) => field !== 'id');
    const which = named.length === 0 ? 'its details' : `its ${joinWords(named)}`;
    tellWriter(notices, docPath, `the front matter of “${node.title}” differs from the manifest (${divergences.join(', ')}); the manifest’s details are kept`, {
      id: 'store.load.frontMatterDiverged',
      message: 'The file for “{title}” disagrees with the project about {which}. The project’s details are kept.',
      values: { title: node.title, which },
    });
  }
  state.documents.set(node.id, { id: node.id, body: parsedDoc.body, revision: 0 });
}

/** A sidecar reader's notices, on the load's channel. */
function pushNotices(notices: LoadNotice[], read: readonly { readonly path: string; readonly message: string; readonly say: string }[]): void {
  for (const { path, message, say } of read) notices.push({ path, message, say });
}

/**
 * Reads the project's carried extensions into the state (carried-extensions-fs.ts, extensions.md §7). A folder over the caps is named in
 * a notice and left on disk, and the state does not hold it, so a save neither rewrites nor removes it.
 */
export async function importCarried(fs: ArtifactFs, state: ProjectState, notices: LoadNotice[]): Promise<void> {
  const read = await readCarried(fs);
  for (const [name, files] of read.extensions) state.carriedExtensions.set(name, files);
  pushNotices(notices, read.notices);
}

/**
 * Reads the project's skills into the state (skills-fs.ts). A folder the load cannot take is named in a notice and left on disk, and the
 * state does not hold it, so a save neither rewrites nor removes it.
 */
export async function importSkills(fs: ArtifactFs, state: ProjectState, notices: LoadNotice[]): Promise<void> {
  const read = await readSkills(fs);
  for (const [folder, files] of read.skills) state.skills.set(folder, files);
  pushNotices(notices, read.notices);
}

/**
 * Reads the project's agent files into the state (agent-files-fs.ts). A file whose bytes are not UTF-8 is held back whole, named in a notice
 * and on the encoding report, and stays on disk as it is.
 */
export async function importAgentFiles(fs: ArtifactFs, state: ProjectState, notices: LoadNotice[], encodingIssues: EncodingIssue[] = []): Promise<void> {
  const read = await readAgentFiles(fs);
  state.agentFiles = read.files;
  pushNotices(notices, read.notices);
  for (const file of read.held) recordEncodingIssue(encodingIssues, file.path, 'agent', file.bytes);
}

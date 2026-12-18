/**
 * Load-time validation — [project-format.md §2 "Validation (load-time, in order)"](docs/architecture/project-format.md).
 *
 * The order is load-bearing and reproduced exactly:
 *   1. parse → hard fail "not a Caotang project" if app !== "caotang"
 *   2. formatVersion > current → refuse (never guess-upgrade); < current → migrate
 *   3. per-field schema validation, first violation reported with node id + field path
 *   4. referential integrity: parents resolve, ids unique, document ids have files
 *
 * Step 2's migration (§6's registry, `migrations.ts`) runs before step 3, which can only judge a manifest at the version this build
 * understands. The effective manifest — the input, or its in-memory upgrade — is what steps 3 and 4 see, and it is handed back on
 * the report so the loader builds state from the object that was validated.
 *
 * Step 3's sections live beside this file: `validate-project.ts`, `validate-tree.ts`, `validate-codex.ts` and
 * `validate-furniture.ts`. Orphan `docs/*.md` files are imported as "Recovered" documents, never deleted; unknown statuses, labels
 * and node types are kept and surfaced, never dropped.
 */

import { isRecord } from '@caotang/ids';
import { APP_ID, type Manifest, type TreeNode } from './manifest.js';
import {
  FIRST_FORMAT_VERSION,
  migrationTarget,
  PRODUCTION_FORMAT,
  runMigrations,
  type AppliedMigration,
  type FormatContext,
} from './migrations.js';
import { bodyNamesOf, isBodyType } from './paths.js';
import { validateCodex, validateCodexDetailFields } from './validate-codex.js';
import { validateAgent, validateFilters, validateGoals, validateMacros, validatePictures } from './validate-furniture.js';
import { validateProject } from './validate-project.js';
import type { Sink } from './validate-shared.js';
import { validateDerived, validateTree, validateVocabulary } from './validate-tree.js';

export interface ValidationError {
  /** e.g. `tree[4].order` — node id and field path, per §2.3 */
  path: string;
  message: string;
  /** true when the load cannot proceed at all (vs. a warning) */
  fatal: boolean;
}

export interface ValidationReport {
  ok: boolean;
  errors: ValidationError[];
  warnings: ValidationError[];
  /** orphan docs/*.md with no tree entry — imported as "Recovered", never deleted */
  orphans: string[];
  /**
   * §6 steps that ran, in order. Empty unless the manifest arrived at an older
   * `formatVersion` — which cannot happen until format v2 exists.
   */
  migrations: readonly AppliedMigration[];
  /**
   * The manifest steps 3–4 actually judged: the input, or its in-memory upgrade
   * per {@link migrations}. Absent only when step 1 or 2 failed outright. The
   * loader builds its state from this, so the validated object and the loaded
   * object can never be two different manifests.
   */
  manifest?: Manifest;
}

interface FieldsResult {
  manifest?: Manifest;
  errors: ValidationError[];
  migrations: readonly AppliedMigration[];
}

/** Step 2's refusals, or `undefined` when the version is one this build reads. */
function versionProblem(version: unknown, format: FormatContext): string | undefined {
  if (typeof version !== 'number' || !Number.isInteger(version)) return `expected integer ≥ ${FIRST_FORMAT_VERSION}`;
  // §2 bounds `formatVersion` at "integer ≥ 1" and §6 calls v1 the first stable format, so the space below it never named a format.
  if (version < FIRST_FORMAT_VERSION) {
    return `formatVersion ${version} is below v${FIRST_FORMAT_VERSION}, the first Caotang format; the version space starts at v${FIRST_FORMAT_VERSION}`;
  }
  if (version > format.current) {
    return `formatVersion ${version} is newer than this build (${format.current}); refusing to guess-upgrade`;
  }
  return undefined;
}

/** Steps 1–3: parse, version gate, field schema. */
function validateFields(input: unknown, format: FormatContext): FieldsResult {
  const errors: ValidationError[] = [];
  const sink: Sink = {
    fatal: (path, message) => errors.push({ path, message, fatal: true }),
    warn: (path, message) => errors.push({ path, message, fatal: false }),
  };
  const refuse = (path: string, message: string): FieldsResult => {
    sink.fatal(path, message);
    return { errors, migrations: [] };
  };

  if (!isRecord(input)) return refuse('$', 'not a Caotang project: manifest is not an object');
  if (input['app'] !== APP_ID) {
    return refuse('app', `not a Caotang project: expected app "${APP_ID}", got ${JSON.stringify(input['app'])}`);
  }
  // Step 2 — the version gate, in three parts. Only the middle one migrates.
  const version = input['formatVersion'];
  const versionRefusal = versionProblem(version, format);
  if (versionRefusal !== undefined) return refuse('formatVersion', versionRefusal);

  // Below current → §6's in-memory upgrade. A `MigrationError` thrown from here
  // propagates on purpose: §6 says a migration failure "aborts the open with the
  // project untouched", which is an abort rather than a field complaint.
  let source: Record<string, unknown> = input;
  let migrations: readonly AppliedMigration[] = [];
  const target = migrationTarget(format);
  if ((version as number) < target) {
    const result = runMigrations(format.registry, input, target);
    source = result.manifest;
    migrations = result.applied;
  }
  const done = (): FieldsResult => ({ manifest: source as unknown as Manifest, errors, migrations });

  if (!validateProject(source, sink)) return done();
  const tree = source['tree'];
  // Step 3 — tree
  if (!Array.isArray(tree)) {
    sink.fatal('tree', 'expected array');
    return done();
  }
  // Read off `source`, not `input`: after a migration the nodes come from the upgraded tree (test/migration-path.test.ts).
  validateTree(tree, validateVocabulary(source, sink.warn), sink);
  // Step 3 — codex[]. Additive in v1: absent = empty codex, so absence is
  // fine and only a *present but wrong* shape is fatal, mirroring the `tree`
  // branch above. Without the shape check every contract below would be
  // reachable only through a hand-built `CodexEntry`, which is not how a
  // manifest arrives — it arrives as JSON.
  // **The two referential contracts (`attachments`, `sources[].docId`) are
  // deliberately NOT done here**, and the reason is an ordering fact rather than
  // a tidiness one: step 4 imports orphan `docs/*.md` as Recovered documents
  // *after* this returns, so an attachment naming a document that exists only as
  // a file is dangling here and resolved two steps later. Dropping it here would
  // delete exactly the link §2 step 4 exists to preserve — and `read.ts`'s
  // `dropDanglingAttachments` already runs over the whole codex once, after the
  // imports, which is the only point at which the answer is knowable. One
  // implementation, in the one place the question has an answer.
  const detailFields = validateCodexDetailFields(source, sink.warn);
  validateCodex(source['codex'], sink, new Set(detailFields.map((field) => field.type)));

  // The goals' and rules' node ids come from the tree above, so one whose folder is gone can be kept and flagged.
  // Step 3 — the furniture the author's own saved work lives in: `filters[]`
  // (binder-filters §4) and `goals[]` (goals-progress §2.2/§3). Both are
  // additive, both are the author's, and both are dropped entry by entry when
  // they cannot be read — a broken saved query or goal must never block a
  // project load. The goal's node ids come from the tree above, so a goal whose
  // folder is gone can be kept and flagged rather than refused.
  const nodeIds = new Set<string>();
  for (const raw of tree as unknown[]) {
    if (isRecord(raw) && typeof raw['id'] === 'string') nodeIds.add(raw['id']);
  }
  validateFilters(source, sink.warn);
  validateGoals(source, nodeIds, sink.warn);
  validateMacros(source, sink.warn);
  validateAgent(source, nodeIds, sink.warn);
  validatePictures(source, nodeIds, sink.warn);
  validateDerived(source, sink.warn);
  return done();
}

/** Step 4: referential integrity. */
function validateReferences(
  manifest: Manifest,
  docFiles: readonly string[],
): { errors: ValidationError[]; orphans: string[] } {
  const errors: ValidationError[] = [];
  const fatal = (path: string, message: string): void => {
    errors.push({ path, message, fatal: true });
  };
  const tree = manifest.tree;

  const seen = new Set<string>();
  tree.forEach((node, i) => {
    if (seen.has(node.id)) fatal(`tree[${i}].id`, `duplicate id "${node.id}"`);
    seen.add(node.id);
  });

  tree.forEach((node, i) => {
    if (node.parentId !== null && !seen.has(node.parentId)) {
      fatal(`tree[${i}].parentId`, `parent "${node.parentId}" does not resolve`);
    }
  });

  // Cycle detection: a parent walk from any node must terminate at a null parent.
  for (const [i, node] of tree.entries()) {
    const seenOnPath = new Set<string>([node.id]);
    let cursor: TreeNode | undefined = node;
    while (cursor?.parentId) {
      if (seenOnPath.has(cursor.parentId)) {
        fatal(`tree[${i}].parentId`, `cycle through "${cursor.parentId}"`);
        break;
      }
      seenOnPath.add(cursor.parentId);
      cursor = tree.find((n) => n.id === cursor?.parentId);
    }
  }

  // A body node must have its file in docs/: the name its kind gives, or the `.md` a save wrote before the kind had
  // one (dual read, project-format.md §3 and the media-track note).
  const files = new Set(docFiles);
  tree.forEach((node, i) => {
    if (!isBodyType(node.type)) return;
    const names = bodyNamesOf(node);
    if (!names.some((name) => files.has(name))) {
      fatal(`tree[${i}].id`, `document "${node.id}" has no docs/${names[0]}`);
    }
  });

  // orphan files are imported as "Recovered", never deleted. A file is owned when some body node names it.
  const owned = new Set(tree.filter((n) => isBodyType(n.type)).flatMap((n) => bodyNamesOf(n)));
  const orphans = [...files].filter((file) => !owned.has(file));
  return { errors, orphans };
}

export interface ValidateOptions {
  /** `docs/*.md` basenames present on disk — needed for step 4. */
  docFiles?: readonly string[];
  /**
   * Which steps this build knows, and which version it is at. Defaults to
   * {@link PRODUCTION_FORMAT}; the substitution exists so §6's migration branch
   * can be reached in a test without changing what production accepts.
   */
  format?: FormatContext;
}

/**
 * Full load-time validation. Returns a report; `ok` is false when any *fatal*
 * error was found. Warnings never block a load.
 *
 * Throws `MigrationError` — and only that — when §6's registry cannot carry a
 * manifest to the current version. Every other failure is collected, so a caller
 * that only reads the report still sees one and only one reason a load stopped.
 */
export function validateManifest(input: unknown, options: ValidateOptions = {}): ValidationReport {
  const { manifest, errors: fieldErrors, migrations } = validateFields(input, options.format ?? PRODUCTION_FORMAT);
  if (!manifest) {
    return { ok: false, errors: fieldErrors, warnings: [], orphans: [], migrations };
  }

  const ref = validateReferences(manifest, options.docFiles ?? []);
  const all = [...fieldErrors, ...ref.errors];
  const errors = all.filter((e) => e.fatal);
  const warnings = all.filter((e) => !e.fatal);

  return { ok: errors.length === 0, errors, warnings, orphans: ref.orphans, migrations, manifest };
}

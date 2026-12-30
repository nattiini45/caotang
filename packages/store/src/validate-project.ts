/**
 * Step 3's project identity and the additive top-level slots beside it — [project-format.md §2](docs/architecture/project-format.md):
 * epub-metadata.md's fields, extensibility.md §10's `disabledSkills`, halls.md §4.1's hall and codex labels, timeline.md §3.8's
 * lens and calendar, and exporter.md §2's recipes.
 *
 * Only a broken identity is fatal. Every other malformed value is dropped with a warning and the project still opens, falling back
 * to the value it would derive; it is removed from the manifest so the next save does not write back what the load rejected.
 */

import {
  CALENDAR_JSON_MAX_CHARS,
  CHAR_LIMIT_MAX,
  EPUB_IMAGE_MAX_PX_MAX,
  EPUB_IMAGE_MAX_PX_MIN,
  PICTURE_MODES,
  RECIPE_SCRIPT_FONTS,
  SCENE_NUMBER_OPTIONS,
  isCitationStyleId,
} from '@caotang/bus';
import { isGeneratedId, isRecord, unknownKeys } from '@caotang/ids';
import { readEntry } from '@caotang/review';
import { CODEX_TYPES } from './codex-fields.js';
import { jsonValueProblem } from './json-value.js';
import type { ExportRecipeOptions } from './manifest.js';
import { dropInvalid, isBoolean, isIsoDate, isString, isStringList, oneOf, wholeIn, type Report, type Sink } from './validate-shared.js';

/**
 * exporter.md §2's recipe options, in the order the serializer writes them, each with the check its value must pass. The load drops
 * a recipe's options when one fails, and the writer writes only a value that passes, so neither can let through what the other
 * refuses. The sets are the bus's own exports, so a value the bus gains is kept and written, not dropped.
 */
export const RECIPE_OPTION_CHECKS: ReadonlyArray<readonly [keyof ExportRecipeOptions, (value: unknown) => boolean]> = [
  ['titlePage', isBoolean],
  ['toc', isBoolean],
  ['author', isString],
  ['institution', isString],
  ['course', isString],
  ['supervisor', isString],
  ['subjectSemester', isString],
  ['module', isString],
  ['semester', isString],
  ['matriculationNumber', isString],
  ['abstract', isString],
  ['abbreviations', isString],
  ['appendix', isString],
  ['declaration', isString],
  ['declarationHeading', isString],
  ['listOfFigures', isBoolean],
  ['listOfTables', isBoolean],
  ['declarationPage', isBoolean],
  ['pageNumbering', oneOf(['roman-arabic'])],
  // dialogue-narrative.md §4: the bound `recipe.save` checks.
  ['charLimit', wholeIn(1, CHAR_LIMIT_MAX)],
  ['sceneNumbers', oneOf(SCENE_NUMBER_OPTIONS)],
  ['continued', isBoolean],
  ['pageSize', oneOf(['A4', 'Letter'])],
  ['scriptFont', oneOf(RECIPE_SCRIPT_FONTS)],
  ['paperFrames', isBoolean],
  ['bleed', isBoolean],
  ['cropMarks', isBoolean],
  ['contentsLabel', isString],
  ['pictures', oneOf(PICTURE_MODES)],
  ['epubImageMaxPx', wholeIn(EPUB_IMAGE_MAX_PX_MIN, EPUB_IMAGE_MAX_PX_MAX)],
  ['epubKeepWebp', isBoolean],
  ['keepPictureMetadata', isBoolean],
  ['timelinePictures', isBoolean],
  ['colourEmoji', isBoolean],
  ['notes', oneOf(['footnote', 'endnote'])],
  ['teleprompterWidth', wholeIn(1, Number.MAX_SAFE_INTEGER)],
  ['frontMatter', isBoolean],
  ['htmlMode', oneOf(['standalone', 'fragment'])],
  ['css', isString],
  ['siteUrl', isString],
  ['pdfProfile', oneOf(['pdfa-2u'])],
  ['citationStyle', isCitationStyleId],
];

/** exporter.md §2 options: every key optional, and each one the type it names when present. */
function isRecipeOptions(v: unknown): boolean {
  return isRecord(v) && RECIPE_OPTION_CHECKS.every(([key, ok]) => v[key] === undefined || ok(v[key]));
}

/** exporter.md §2's recipe shape, the three fields a recipe cannot do without. */
function isExportRecipe(v: unknown): v is Record<string, unknown> {
  return (
    isRecord(v) &&
    typeof v['name'] === 'string' &&
    v['name'] !== '' &&
    isStringList(v['includeRootIds']) &&
    typeof v['format'] === 'string' &&
    v['format'] !== '' &&
    (v['templateId'] === undefined || typeof v['templateId'] === 'string')
  );
}

/** epub-metadata.md: a block with a uuid string keeps that uuid, so a book's identity never changes on a bad ISBN. */
function hasIdentifierUuid(v: unknown): boolean {
  return isRecord(v) && typeof v['uuid'] === 'string' && v['uuid'].trim() !== '';
}

/**
 * Why a stored calendar cannot be kept, or `undefined` when it can. The store checks what any JSON holds (an object, a version number,
 * plain data, a bounded size) and leaves the calendar's own rules to `@caotang/timeline`, which sits above it.
 */
function calendarProblem(calendar: unknown): string | undefined {
  if (!isRecord(calendar)) return 'expected a calendar object';
  if (typeof calendar['version'] !== 'number' || !Number.isSafeInteger(calendar['version'])) return 'expected a calendar with a whole-number version';
  if (jsonValueProblem(calendar) !== undefined) return 'the calendar holds a value JSON cannot write';
  if (JSON.stringify(calendar).length > CALENDAR_JSON_MAX_CHARS) return `the calendar is longer than ${CALENDAR_JSON_MAX_CHARS.toLocaleString('en-US')} characters`;
  return undefined;
}

/** `false` when there is no project object, which ends step 3. */
export function validateProject(source: Record<string, unknown>, { fatal, warn }: Sink): boolean {
  // epub-metadata.md's additive slots and exporter.md's recipes. A malformed one is
  // dropped with a warning and never refused: the project still opens, and the export
  // falls back to the value it would derive. Removed from `source` so the next save
  // does not write back what the load rejected.
  const project = source['project'];
  if (!isRecord(project)) {
    fatal('project', 'expected object');
    return false;
  }
  if (typeof project['id'] !== 'string' || !isGeneratedId(project['id'])) {
    fatal('project.id', 'expected "p_" + 10 Crockford base32 chars');
  }
  if (typeof project['name'] !== 'string' || project['name'].length === 0) {
    fatal('project.name', 'expected non-empty string');
  }
  if (!isIsoDate(project['createdAt'])) fatal('project.createdAt', 'expected ISO-8601 date string');
  if (!isIsoDate(project['modifiedAt'])) fatal('project.modifiedAt', 'expected ISO-8601 date string');

  dropInvalid(project, 'language', (v) => isString(v) && v !== '', 'project.language', 'expected a non-empty BCP-47 tag; dropped, and the export derives one from the app locale', warn);
  // Only a block with no uuid at all is dropped, and the open then makes one (project-identity.ts).
  const identifier = project['identifier'];
  if (
    !dropInvalid(project, 'identifier', hasIdentifierUuid, 'project.identifier', 'expected { uuid: "urn:uuid:…" }; dropped, and a new identifier is made for the project on open', warn) &&
    isRecord(identifier)
  ) {
    dropInvalid(identifier, 'isbn', (v) => v === null || isString(v), 'project.identifier.isbn', 'expected an ISBN string or null; dropped, and the identifier is kept', warn);
  }
  dropInvalid(project, 'coverAssetId', (v) => v === null || isString(v), 'project.coverAssetId', 'expected an asset id or null; dropped, and the export carries no cover', warn);
  dropInvalid(project, 'author', isString, 'project.author', 'expected a string; dropped, and the exports carry no byline', warn);
  // extensibility.md §10: a dropped list turns every skill on again, and a skill that is on still waits for the writer's review.
  dropInvalid(source, 'disabledSkills', isStringList, 'disabledSkills', 'expected a list of skill names; dropped, and every skill is on', warn);
  validateHall(source, warn);
  validateCodexTypeLabels(source, warn);
  validateReview(source, warn);
  validateTimeline(source, warn);
  validateRecipes(source, warn);
  return true;
}

const HALL_KEYS = ['id', 'version', 'starter'] as const;

/** halls.md §4.1: display and provenance only, so never refused. An unknown hall id or starter is kept. */
function validateHall(source: Record<string, unknown>, warn: Report): void {
  const hall = source['hall'];
  const idOk = (v: unknown): boolean => isRecord(v) && typeof v['id'] === 'string' && /^[a-z][a-z0-9-]{1,39}$/.test(v['id']);
  if (dropInvalid(source, 'hall', idOk, 'hall', 'expected { id, version, starter? } with an id of 2–40 lowercase letters, digits or hyphens; dropped, and the project has no hall', warn)) return;
  if (!isRecord(hall)) return;
  const version = hall['version'];
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    warn('hall.version', 'expected a whole number of at least 1; dropped, and the project has no hall');
    delete source['hall'];
    return;
  }
  dropInvalid(hall, 'starter', (v) => isString(v) && v.length >= 1 && v.length <= 40, 'hall.starter', 'expected a string of 1–40 characters; dropped, and the hall is kept', warn);
  for (const name of unknownKeys(hall, HALL_KEYS)) {
    warn(`hall.${name}`, 'unknown field; dropped on next save');
    delete hall[name];
  }
}

/**
 * review.md: each document's pending review, by document id. An entry this build cannot read is dropped with a warning, as
 * an unknown codex type label is, and the project still opens; what the reader keeps is what the manifest holds, so the next
 * save writes back exactly what the load accepted. An id that is not a document is kept as written — nothing here resolves
 * the tree, and an entry for a node a later command removes is that command's to drop.
 */
function validateReview(source: Record<string, unknown>, warn: Report): void {
  const review = source['review'];
  if (dropInvalid(source, 'review', isRecord, 'review', 'expected an object of document id to pending review; dropped, and nothing is pending', warn)) return;
  if (!isRecord(review)) return;
  for (const [docId, value] of Object.entries(review)) {
    const entry = readEntry(value);
    if (entry === null) {
      warn(`review.${docId}`, 'not a pending review this build can read; dropped, and the document shows nothing pending');
      delete review[docId];
      continue;
    }
    review[docId] = entry;
  }
  if (Object.keys(review).length === 0) delete source['review'];
}

function validateCodexTypeLabels(source: Record<string, unknown>, warn: Report): void {
  const labels = source['codexTypeLabels'];
  if (dropInvalid(source, 'codexTypeLabels', isRecord, 'codexTypeLabels', 'expected an object of codex type to label; dropped, and every type shows its own name', warn)) return;
  if (!isRecord(labels)) return;
  for (const [type, label] of Object.entries(labels)) {
    if (!(CODEX_TYPES as readonly string[]).includes(type)) {
      warn(`codexTypeLabels.${type}`, 'not a codex type; dropped on next save');
      delete labels[type];
    } else if (typeof label !== 'string' || label.trim().length < 1 || label.length > 40) {
      warn(`codexTypeLabels.${type}`, 'expected a label of 1–40 characters; dropped, and the type shows its own name');
      delete labels[type];
    }
  }
  if (Object.keys(labels).length === 0) delete source['codexTypeLabels'];
}

/**
 * timeline.md §3.8. Anything malformed is dropped and the day lens is used. A calendar of a later version is kept whole: this build
 * cannot read it, but the next save must not delete a calendar a newer build wrote.
 */
function validateTimeline(source: Record<string, unknown>, warn: Report): void {
  // timeline.md §3.8: the lens choice and the custom calendar. Anything malformed is dropped with a warning and the day lens is used, so a
  // bad setting never blocks a project from opening. A definition of a later version is kept whole: this build cannot read it, and the
  // timeline falls back to the day lens, but the next save must not delete a calendar a newer build wrote.
  const timeline = source['timeline'];
  if (dropInvalid(source, 'timeline', isRecord, 'timeline', 'expected an object with a lens and a calendar; dropped, and the timeline uses the day lens', warn)) return;
  if (!isRecord(timeline)) return;
  for (const name of unknownKeys(timeline, ['lens', 'calendar'])) {
    warn(`timeline.${name}`, 'unknown field; dropped on next save');
    delete timeline[name];
  }
  dropInvalid(timeline, 'lens', oneOf(['day', 'calendar']), 'timeline.lens', 'expected "day" or "calendar"; dropped, and the timeline uses the calendar when there is one', warn);
  const calendar = timeline['calendar'];
  const reason = calendar === undefined ? undefined : calendarProblem(calendar);
  if (reason !== undefined) {
    warn('timeline.calendar', `${reason}; dropped, and the timeline uses the day lens`);
    delete timeline['calendar'];
    if (timeline['lens'] === 'calendar') delete timeline['lens'];
  }
  if (Object.keys(timeline).length === 0) delete source['timeline'];
}

function validateRecipes(source: Record<string, unknown>, warn: Report): void {
  const recipes = source['recipes'];
  if (dropInvalid(source, 'recipes', Array.isArray, 'recipes', 'expected an array of export recipes; dropped', warn)) return;
  if (!Array.isArray(recipes)) return;
  source['recipes'] = recipes.filter((recipe, i) => {
    if (!isExportRecipe(recipe)) {
      warn(`recipes[${i}]`, 'not an export recipe (name, includeRootIds, format); dropped');
      return false;
    }
    // Malformed options cost the recipe only its options: it is still a saved selection, and the template's defaults apply.
    dropInvalid(
      recipe,
      'options',
      isRecipeOptions,
      `recipes[${i}].options`,
      'not a set of recipe options (titlePage, toc, author, institution, course, supervisor, subjectSemester, module, semester, matriculationNumber, abstract, abbreviations, appendix, declaration, declarationHeading, listOfFigures, listOfTables, declarationPage, pageNumbering, charLimit, sceneNumbers, continued, pageSize, scriptFont, paperFrames, colourEmoji, bleed, cropMarks, contentsLabel, pictures, epubImageMaxPx, epubKeepWebp, keepPictureMetadata, timelinePictures, notes, teleprompterWidth); dropped, and the recipe uses the template defaults',
      warn,
    );
    return true;
  });
}

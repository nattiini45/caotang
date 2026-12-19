/**
 * The yWriter `.yw7` project reader (#291): one XML file, UTF-8 or UTF-16 (the mobile app writes UTF-16), read by the
 * shared namespace-aware reader. Written from the file format only — the upstream application is GPL, so nothing of
 * its code is consulted or copied.
 *
 * The reader is a sequence of named steps over the modules beside it: the codex sections first (a scene's cast resolves
 * to their names), then the scenes, the chapters and parts that order them, and the project's own metadata and notes.
 * The tree: `YWRITER7 > CHAPTERS > CHAPTER` holds `Scenes > ScID` references into `SCENES > SCENE`; a `SectionStart`
 * chapter opens a part. `Type` non-zero (notes, to-do, unused) chapters and `PROJECTNOTES` become Research. A scene's
 * `Desc` is its synopsis, `SceneContent` its text with `[i]`/`[b]`/`[h1]`-`[h3]` markup, `Status` 1-5 a status word,
 * `Characters`/`Items` its expected cast and `Locations` its scene attachments (the first character is the point of
 * view), `Goal`/`Conflict`/`Outcome` and `Notes` its notes, `Tags` keywords, `Unused` an "unused" keyword with the
 * compile-exclusion approximation named in the losses, `Day` the day offset and `LastsDays` the duration.
 * `CHARACTERS`, `LOCATIONS` and `ITEMS` become codex rows with a details page.
 */

import { readXml } from '@caotang/import-read/xml';

import { readChapters } from './chapters.js';
import { readCodex } from './codex.js';
import { readMarkup, readPlainMarkup, sceneMarkup } from './markup.js';
import { projectResearch, readProject, readProjectNotes } from './project.js';
import { readScenes } from './scene.js';
import { DEFAULT_YW7_STATUS, type Yw7Loss, type Yw7ReadOptions, type Yw7Research, type Yw7Result } from './types.js';

export { DEFAULT_YW7_STATUS, sceneMarkup };
export type {
  Yw7Chapter,
  Yw7CodexRow,
  Yw7Error,
  Yw7Import,
  Yw7Labels,
  Yw7Loss,
  Yw7Part,
  Yw7Project,
  Yw7ReadOptions,
  Yw7Research,
  Yw7Result,
  Yw7Scene,
} from './types.js';

export function readYw7(bytes: Uint8Array, options: Yw7ReadOptions = {}): Yw7Result {
  const parsed = readXml(bytes);
  if (!parsed.ok) {
    return parsed.error.code === 'too-large'
      ? { ok: false, error: { kind: 'too-large', bytes: bytes.length } }
      : { ok: false, error: { kind: 'bad-xml', message: parsed.error.message } };
  }
  const root = parsed.document.root;
  if (root.local !== 'YWRITER7' && root.local !== 'YW7') return { ok: false, error: { kind: 'not-yw7' } };

  const losses: Yw7Loss[] = [];
  let underlinedMarkup = 0;
  let unknownMarkup = 0;
  const markup = (text: string): string => {
    const read = readMarkup(text);
    underlinedMarkup += read.underlined;
    unknownMarkup += read.unknown;
    return read.text;
  };
  const markupPlain = (text: string): string => {
    const read = readPlainMarkup(text);
    underlinedMarkup += read.underlined;
    unknownMarkup += read.unknown;
    return read.text;
  };

  // Codex first: a scene's declared cast resolves to entry names.
  const { codex, namesBySection } = readCodex(root, losses, markup);
  const scenesById = readScenes(root, { namesBySection, losses, markup, markupPlain, ...(options.labels === undefined ? {} : { labels: options.labels }) });
  const { parts, research: chapterResearch } = readChapters(root, scenesById, { losses, markup, markupPlain });

  const research: Yw7Research[] = [...chapterResearch, ...readProjectNotes(root, markup)];
  const project = readProject(root);
  const projectDoc = projectResearch(project);
  if (projectDoc !== null) research.push(projectDoc);

  if (underlinedMarkup > 0) losses.push({ code: 'markup-underline', message: 'Underlined yWriter text kept its words but not its underline.', count: underlinedMarkup });
  if (unknownMarkup > 0) losses.push({ code: 'markup-tag', message: 'Unknown yWriter markup kept its words but not its formatting.', count: unknownMarkup });
  if (parts.length === 0 && codex.length === 0 && research.length === 0) return { ok: false, error: { kind: 'empty' } };
  return { ok: true, value: { project, parts, codex, research, losses } };
}

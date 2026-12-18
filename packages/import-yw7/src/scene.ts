/**
 * The yWriter scene reader (#291): every `SCENES > SCENE` read into a scene — its title, synopsis (in plain text),
 * body (as Markdown), keywords and notes, its cast and locations resolved to codex names, its day offset, date and
 * duration, and the losses each unkept detail is named by. The chapter reader then places the same scene objects
 * under their chapters in document order.
 */

import { childElements, firstChild, textOf, type XmlElement } from '@caotang/import-read/xml';

import type { Yw7NameMaps } from './codex.js';
import { specificDate } from './dates.js';
import { BODY_CHARS, cutReported, cutTitle, field, int, NOTE_CHARS, SYNOPSIS_CHARS } from './fields.js';
import { DEFAULT_YW7_STATUS, type Yw7Labels, type Yw7Loss, type Yw7Scene } from './types.js';

/** What the scene reader shares with the reader's markup tally and loss list. */
export interface Yw7SceneContext {
  readonly namesBySection: Yw7NameMaps;
  readonly losses: Yw7Loss[];
  readonly markup: (text: string) => string;
  readonly markupPlain: (text: string) => string;
  readonly labels?: Yw7Labels;
}

/** A `Type` field on `Fields`: 1 is a notes scene, 2 a to-do scene. */
const SCENE_KINDS = new Map<string, string>([['1', 'notes'], ['2', 'to-do']]);

/** The status word of a `Status` code 1-5, from the caller's labels else the default names. */
function statusName(raw: string | undefined, labels: Yw7Labels | undefined): string | undefined {
  const code = int(raw);
  if (code === undefined || code < 1 || code > 5) return undefined;
  return [labels?.status1, labels?.status2, labels?.status3, labels?.status4, labels?.status5][code - 1] ?? DEFAULT_YW7_STATUS[code - 1];
}

/** Read every `SCENES > SCENE` in document order, keyed by its id. */
export function readScenes(root: XmlElement, context: Yw7SceneContext): Map<string, Yw7Scene> {
  const { namesBySection, losses, markup, markupPlain, labels } = context;
  const scenesById = new Map<string, Yw7Scene>();
  const scenesEl = firstChild(root, 'SCENES');
  if (scenesEl === undefined) return scenesById;
  for (const scene of childElements(scenesEl, 'SCENE')) {
    const id = field(scene, 'ID') ?? `scene-${scenesById.size + 1}`;
    const title = cutTitle(field(scene, 'Title') || `Scene ${id}`, losses);
    const desc = field(scene, 'Desc');
    const content = markup(field(scene, 'SceneContent') ?? '');
    const keywords: string[] = [];
    const notes: string[] = [];
    const tags = field(scene, 'Tags');
    if (tags !== undefined) {
      for (const name of tags.split(';').map((item) => item.trim()).filter((item) => item !== '').slice(0, 32)) keywords.push(name.slice(0, 64));
    }
    const sceneFields = firstChild(scene, 'Fields');
    const sceneType = sceneFields === undefined ? undefined : field(sceneFields, 'Field_SceneType');
    const sceneKind = (sceneType === undefined ? undefined : SCENE_KINDS.get(sceneType)) ?? (firstChild(scene, 'Unused') === undefined ? undefined : 'unused');
    if (sceneKind !== undefined) {
      keywords.push(sceneKind);
      losses.push({ code: 'field', subject: 'unused-scene', title, detail: sceneKind, message: `"${title}" is a yWriter ${sceneKind} scene. It stays in the manuscript with the ${sceneKind} keyword; Caotang has no compile exclusion for it.` });
    }
    for (const key of ['Goal', 'Conflict', 'Outcome', 'Notes'] as const) {
      const value = field(scene, key);
      if (value !== undefined && value !== '') notes.push(`${key === 'Notes' ? '' : `${key}: `}${cutReported(markup(value), NOTE_CHARS, losses, title, key.toLowerCase())}`);
    }
    const cast = new Set<string>();
    const locations = new Set<string>();
    let pov: string | undefined;
    const characters = firstChild(scene, 'Characters');
    if (characters !== undefined) {
      for (const ref of childElements(characters, 'CharID')) {
        const name = namesBySection.CHARACTERS.get(textOf(ref).trim());
        if (name === undefined) continue;
        if (pov === undefined) pov = name;
        cast.add(name);
      }
    }
    const locationRefs = firstChild(scene, 'Locations');
    if (locationRefs !== undefined) {
      for (const ref of childElements(locationRefs, 'LocID')) {
        const name = namesBySection.LOCATIONS.get(textOf(ref).trim());
        if (name !== undefined) locations.add(name);
      }
    }
    const itemRefs = firstChild(scene, 'Items');
    if (itemRefs !== undefined) {
      for (const ref of [...childElements(itemRefs, 'ItmID'), ...childElements(itemRefs, 'ItemID')]) {
        const name = namesBySection.ITEMS.get(textOf(ref).trim());
        if (name !== undefined) cast.add(name);
      }
    }
    const specificEl = firstChild(scene, 'SpecificDateTime');
    const specificText = specificEl === undefined ? undefined : textOf(specificEl).trim();
    const specific = specificText === undefined || specificText === '' ? undefined : specificDate(specificText);
    const legacyWhen = specificEl === undefined && field(scene, 'Date') !== undefined ? `${field(scene, 'Date')} ${field(scene, 'Time') ?? ''}`.trim() : undefined;
    const legacy = legacyWhen === undefined || legacyWhen === '' ? undefined : specificDate(legacyWhen);
    const absolute = specific ?? legacy;
    const when = specificText ?? legacyWhen;
    const day = specificEl === undefined && specificText === undefined ? int(field(scene, 'Day')) : undefined;
    const hour = specificEl === undefined ? int(field(scene, 'Hour')) : undefined;
    const minute = specificEl === undefined ? int(field(scene, 'Minute')) : undefined;
    if (hour !== undefined || minute !== undefined) {
      losses.push({ code: 'clock-time', title, message: `The clock time of "${title}" sits in its notes: the timeline counts days.` });
      notes.push(`Time of day: ${hour ?? 0} h ${minute ?? 0} min`);
    }
    if (when !== undefined && when !== '') {
      losses.push({ code: 'calendar-date', title, value: when, message: `The date "${when}" of "${title}" is re-anchored to a story day; its exact date sits in its notes.` });
      notes.push(`When: ${when}`);
      const clock = absolute?.time;
      if (clock !== undefined && clock !== '00:00' && clock !== '00:00:00') {
        losses.push({ code: 'clock-time', title, message: `The clock time of "${title}" sits in its notes: the timeline counts days.` });
      }
      if (absolute === undefined) losses.push({ code: 'field', subject: 'invalid-date', title, value: when, message: `The date "${when}" of "${title}" could not be read as a calendar date.` });
    }
    const lastsDays = int(field(scene, 'LastsDays'));
    const lastsHours = int(field(scene, 'LastsHours'));
    const lastsMinutes = int(field(scene, 'LastsMinutes'));
    if ((lastsHours !== undefined && lastsHours > 0) || (lastsMinutes !== undefined && lastsMinutes > 0)) {
      losses.push({ code: 'sub-day-duration', title, message: `The sub-day duration of "${title}" sits in its notes: durations are whole days.` });
      notes.push(`Lasts: ${[lastsHours !== undefined && lastsHours > 0 ? `${lastsHours} h` : '', lastsMinutes !== undefined && lastsMinutes > 0 ? `${lastsMinutes} min` : ''].filter((part) => part !== '').join(', ')}`);
    }
    const status = statusName(field(scene, 'Status'), labels);
    if (content.length > BODY_CHARS) losses.push({ code: 'field', subject: 'truncated-body', title, message: `"${title}" is longer than one scene can hold; text after ${BODY_CHARS} characters is left out.` });
    scenesById.set(id, {
      id,
      title,
      synopsis: desc === undefined ? '' : cutReported(markupPlain(desc), SYNOPSIS_CHARS, losses, title, 'synopsis'),
      body: content.slice(0, BODY_CHARS),
      keywords,
      notes,
      ...(status === undefined ? {} : { status }),
      ...(pov === undefined ? {} : { pov }),
      expectedPresent: [...cast],
      locations: [...locations],
      ...(day === undefined ? {} : { dayOffset: day }),
      ...(absolute === undefined ? {} : { absoluteDay: absolute.day }),
      ...(lastsDays === undefined || lastsDays < 0 ? {} : { durationDays: lastsDays }),
    });
  }
  return scenesById;
}

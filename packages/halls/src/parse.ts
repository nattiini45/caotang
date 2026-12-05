import { CRITERIA_KEYS, EXPORT_FORMATS, HOOKS_MAX, INSTRUCTIONS_MAX_CHARS, readHook } from '@caotang/bus';
import { CODEX_TYPES } from '@caotang/store';

import type {
  HallDefinition,
  HallIndexEntry,
  HallNewKind,
  HallView,
  HallResult,
  HallTitle,
  Localized,
  Prominence,
  SkeletonNode,
  Starter,
  StarterTerm,
} from './model.js';

/** The definition format this build reads. A newer `hallVersion` is refused by name, never read as this one. */
export const HALL_VERSION = 1;

/** The caps, quoted from the features a hall writes through, so a hall never asks for what the command would refuse (halls.md §4.2). */
export const HALL_CAPS = {
  hooks: HOOKS_MAX,
  filters: 50,
  instructions: INSTRUCTIONS_MAX_CHARS,
  vocabularyName: 40,
  codexLabel: 40,
  skills: 50,
  checks: 20,
  starters: 12,
  skeletonNodes: 200,
  skeletonDepth: 4,
  title: 120,
  blurb: 300,
  startHereBody: 20_000,
  codexEntries: 50,
  recipes: 20,
} as const;

const ID = /^[a-z][a-z0-9-]{1,39}$/;
const COLOR = /^#[0-9a-f]{6}$/i;
/** A deterministic check id: lower-case words joined by dots and hyphens, as `coherence.md`'s registry spells them. */
const CHECK_ID = /^[a-z][a-z0-9]*\.[a-z0-9-]+$/;
const LANGUAGE = /^[a-z]{2,3}$/;
const VIEWS = ['write', 'board', 'timeline', 'codex', 'pictures'];
const NEW_KINDS = ['scene', 'chapter', 'screenplay', 'dialogue', 'storyboard', 'comic'];

class Refused extends Error {
  constructor(readonly path: string, message: string) {
    super(message);
  }
}

function refuse(path: string, message: string): never {
  throw new Refused(path, message);
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function object(v: unknown, path: string, keys: readonly string[], required: readonly string[] = []): Record<string, unknown> {
  if (!isObject(v)) refuse(path, 'expected an object');
  for (const key of Object.keys(v)) {
    if (!keys.includes(key)) refuse(`${path}.${key}`, `unknown field; a hall definition accepts only: ${keys.join(', ')}`);
  }
  for (const key of required) if (v[key] === undefined) refuse(`${path}.${key}`, 'is required');
  return v;
}

function array(v: unknown, path: string, max: number): unknown[] {
  if (!Array.isArray(v)) refuse(path, 'expected a list');
  if (v.length > max) refuse(path, `holds ${v.length} items; at most ${max}`);
  return v;
}

function text(v: unknown, path: string, max: number): string {
  if (typeof v !== 'string' || v.trim() === '') refuse(path, 'expected a non-empty string');
  if (v.length > max) refuse(path, `is ${v.length} characters; at most ${max}`);
  return v;
}

function id(v: unknown, path: string): string {
  if (typeof v !== 'string' || !ID.test(v)) refuse(path, 'expected an id of 2–40 lowercase letters, digits or hyphens, starting with a letter');
  return v;
}

function oneOf<T extends string>(v: unknown, path: string, values: readonly T[]): T {
  if (!(values as readonly unknown[]).includes(v)) refuse(path, `expected one of: ${values.join(', ')}`);
  return v as T;
}

function wholeNumber(v: unknown, path: string, min: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min) refuse(path, `expected a whole number of at least ${min}`);
  return v;
}

function languages<T>(v: unknown, path: string, read: (value: unknown, path: string) => T): Readonly<Record<string, T>> {
  if (!isObject(v)) refuse(path, 'expected an object keyed by language');
  if (v['en'] === undefined) refuse(`${path}.en`, 'is required: English is the fallback for every other language');
  const out: Record<string, T> = {};
  for (const [language, value] of Object.entries(v)) {
    if (!LANGUAGE.test(language)) refuse(`${path}.${language}`, 'expected a language subtag such as en or de');
    out[language] = read(value, `${path}.${language}`);
  }
  return out;
}

function localized(v: unknown, path: string, max: number): Localized {
  return languages(v, path, (value, at) => text(value, at, max));
}

function titles(v: unknown, path: string): Readonly<Record<string, HallTitle>> {
  return languages(v, path, (value, at) => {
    const o = object(value, at, ['name', 'blurb'], ['name', 'blurb']);
    return { name: text(o['name'], `${at}.name`, HALL_CAPS.title), blurb: text(o['blurb'], `${at}.blurb`, HALL_CAPS.blurb) };
  });
}

function orderList<T extends string>(v: unknown, path: string, values: readonly T[]): T[] {
  const list = array(v, path, values.length).map((item, i) => oneOf(item, `${path}[${i}]`, values));
  if (new Set(list).size !== list.length) refuse(path, 'names an entry twice');
  return list;
}

function prominence(v: unknown, path: string): Prominence {
  const o = object(v, path, ['views', 'newKinds', 'compileFormats']);
  return {
    ...(o['views'] !== undefined ? { views: orderList(o['views'], `${path}.views`, VIEWS as HallView[]) } : {}),
    ...(o['newKinds'] !== undefined ? { newKinds: orderList(o['newKinds'], `${path}.newKinds`, NEW_KINDS as HallNewKind[]) } : {}),
    ...(o['compileFormats'] !== undefined ? { compileFormats: orderList(o['compileFormats'], `${path}.compileFormats`, EXPORT_FORMATS) } : {}),
  };
}

function skeleton(v: unknown, path: string, depth: number, topLevel: boolean, count: { n: number }): SkeletonNode[] {
  if (depth > HALL_CAPS.skeletonDepth) refuse(path, `nests deeper than ${HALL_CAPS.skeletonDepth} levels`);
  return array(v, path, HALL_CAPS.skeletonNodes).map((raw, i) => {
    const at = `${path}[${i}]`;
    count.n += 1;
    if (count.n > HALL_CAPS.skeletonNodes) refuse(at, `the skeleton holds more than ${HALL_CAPS.skeletonNodes} nodes`);
    const o = object(raw, at, ['type', 'title', 'children', 'place'], ['type', 'title']);
    const type = oneOf(o['type'], `${at}.type`, ['folder', 'document'] as const);
    if (o['place'] !== undefined && !topLevel) refuse(`${at}.place`, 'only a top-level node says where it goes');
    const place = o['place'] === undefined ? undefined : oneOf(o['place'], `${at}.place`, ['manuscript', 'research'] as const);
    if (topLevel && type === 'document' && place !== 'research') {
      refuse(at, 'a document cannot sit directly under the manuscript; put it in a folder, or give it "place": "research"');
    }
    if (type === 'document' && o['children'] !== undefined) refuse(`${at}.children`, 'a document has no children');
    const children = o['children'] === undefined ? undefined : skeleton(o['children'], `${at}.children`, depth + 1, false, count);
    return {
      type,
      title: localized(o['title'], `${at}.title`, HALL_CAPS.title),
      ...(children !== undefined ? { children } : {}),
      ...(place !== undefined ? { place } : {}),
    };
  });
}

function terms(v: unknown, path: string): StarterTerm[] {
  const list = array(v, path, 50).map((raw, i) => {
    const at = `${path}[${i}]`;
    const o = object(raw, at, ['id', 'name', 'color'], ['id', 'name', 'color']);
    if (typeof o['color'] !== 'string' || !COLOR.test(o['color'])) refuse(`${at}.color`, 'expected a colour such as #4a90d9');
    return { id: id(o['id'], `${at}.id`), name: localized(o['name'], `${at}.name`, HALL_CAPS.vocabularyName), color: o['color'] };
  });
  if (new Set(list.map((t) => t.id)).size !== list.length) refuse(path, 'names an id twice');
  return list;
}

function codexType(v: unknown, path: string): string {
  return oneOf(v, path, CODEX_TYPES);
}

function starter(v: unknown, path: string): Starter {
  const o = object(
    v,
    path,
    ['id', 'titles', 'codexTypeLabels', 'skeleton', 'statuses', 'labels', 'recipes', 'instructions', 'hooks', 'rules', 'filters', 'goal', 'codex', 'skills', 'checks', 'startHere'],
    ['id', 'titles'],
  );
  const out: Record<string, unknown> = { id: id(o['id'], `${path}.id`), titles: titles(o['titles'], `${path}.titles`) };
  if (o['codexTypeLabels'] !== undefined) {
    const labels = object(o['codexTypeLabels'], `${path}.codexTypeLabels`, CODEX_TYPES);
    out['codexTypeLabels'] = Object.fromEntries(Object.entries(labels).map(([type, label]) => [type, text(label, `${path}.codexTypeLabels.${type}`, HALL_CAPS.codexLabel)]));
  }
  if (o['skeleton'] !== undefined) out['skeleton'] = skeleton(o['skeleton'], `${path}.skeleton`, 1, true, { n: 0 });
  if (o['statuses'] !== undefined) out['statuses'] = terms(o['statuses'], `${path}.statuses`);
  if (o['labels'] !== undefined) out['labels'] = terms(o['labels'], `${path}.labels`);
  if (o['recipes'] !== undefined) {
    out['recipes'] = array(o['recipes'], `${path}.recipes`, HALL_CAPS.recipes).map((raw, i) => {
      const at = `${path}.recipes[${i}]`;
      const r = object(raw, at, ['name', 'format', 'includeRootIds', 'templateId', 'options'], ['name', 'format', 'includeRootIds']);
      const roots = array(r['includeRootIds'], `${at}.includeRootIds`, 2).map((root, j) => oneOf(root, `${at}.includeRootIds[${j}]`, ['manuscript', 'research'] as const));
      if (r['options'] !== undefined && !isObject(r['options'])) refuse(`${at}.options`, 'expected an object');
      return {
        name: localized(r['name'], `${at}.name`, 80),
        format: oneOf(r['format'], `${at}.format`, EXPORT_FORMATS),
        includeRootIds: roots,
        ...(r['templateId'] !== undefined ? { templateId: id(r['templateId'], `${at}.templateId`) } : {}),
        ...(r['options'] !== undefined ? { options: r['options'] } : {}),
      };
    });
  }
  if (o['instructions'] !== undefined) out['instructions'] = localized(o['instructions'], `${path}.instructions`, HALL_CAPS.instructions);
  if (o['hooks'] !== undefined) {
    out['hooks'] = array(o['hooks'], `${path}.hooks`, HALL_CAPS.hooks).map((raw, i) => {
      const at = `${path}.hooks[${i}]`;
      if (isObject(raw) && raw['id'] !== undefined) refuse(`${at}.id`, 'a hall hook has no id; the apply mints one');
      const read = readHook(raw, false);
      if (!read.ok) refuse(at, read.error.message);
      return raw as Readonly<Record<string, unknown>>;
    });
  }
  if (o['rules'] !== undefined) {
    out['rules'] = array(o['rules'], `${path}.rules`, 20).map((raw, i) => {
      const at = `${path}.rules[${i}]`;
      const r = object(raw, at, ['effect', 'tool', 'note'], ['effect', 'tool']);
      return {
        effect: oneOf(r['effect'], `${at}.effect`, ['deny', 'ask'] as const),
        tool: text(r['tool'], `${at}.tool`, 200),
        ...(r['note'] !== undefined ? { note: text(r['note'], `${at}.note`, 300) } : {}),
      };
    });
  }
  if (o['filters'] !== undefined) {
    out['filters'] = array(o['filters'], `${path}.filters`, HALL_CAPS.filters).map((raw, i) => {
      const at = `${path}.filters[${i}]`;
      const f = object(raw, at, ['name', 'criteria'], ['name', 'criteria']);
      if (!isObject(f['criteria'])) refuse(`${at}.criteria`, 'expected an object');
      for (const key of Object.keys(f['criteria'])) if (!CRITERIA_KEYS.includes(key)) refuse(`${at}.criteria.${key}`, `unknown criterion; use one of: ${CRITERIA_KEYS.join(', ')}`);
      return { name: localized(f['name'], `${at}.name`, 80), criteria: f['criteria'] };
    });
  }
  if (o['goal'] !== undefined) {
    const g = object(o['goal'], `${path}.goal`, ['metric', 'comparator', 'target'], ['metric', 'comparator', 'target']);
    out['goal'] = {
      metric: oneOf(g['metric'], `${path}.goal.metric`, ['words', 'chars'] as const),
      comparator: oneOf(g['comparator'], `${path}.goal.comparator`, ['at-least', 'at-most', 'about'] as const),
      target: wholeNumber(g['target'], `${path}.goal.target`, 1),
    };
  }
  if (o['codex'] !== undefined) {
    out['codex'] = array(o['codex'], `${path}.codex`, HALL_CAPS.codexEntries).map((raw, i) => {
      const at = `${path}.codex[${i}]`;
      const c = object(raw, at, ['type', 'title', 'description'], ['type', 'title']);
      return {
        type: codexType(c['type'], `${at}.type`),
        title: localized(c['title'], `${at}.title`, HALL_CAPS.title),
        ...(c['description'] !== undefined ? { description: localized(c['description'], `${at}.description`, 2_000) } : {}),
      };
    });
  }
  if (o['skills'] !== undefined) {
    out['skills'] = array(o['skills'], `${path}.skills`, HALL_CAPS.skills).map((raw, i) => {
      const at = `${path}.skills[${i}]`;
      const s = object(raw, at, ['name', 'files'], ['name', 'files']);
      const files = array(s['files'], `${at}.files`, 20).map((file, j) => {
        const f = object(file, `${at}.files[${j}]`, ['path', 'text'], ['path', 'text']);
        return { path: text(f['path'], `${at}.files[${j}].path`, 200), text: text(f['text'], `${at}.files[${j}].text`, 100_000) };
      });
      return { name: id(s['name'], `${at}.name`), files };
    });
  }
  if (o['checks'] !== undefined) {
    // The id's shape only: which checks this build has is the coherence module's list, and a suggestion naming one it lost is dropped by the
    // app rather than refusing the whole hall, so a definition written for a later build still reads.
    const list = array(o['checks'], `${path}.checks`, HALL_CAPS.checks).map((v, i) => {
      if (typeof v !== 'string' || !CHECK_ID.test(v)) refuse(`${path}.checks[${i}]`, 'expected a check id such as codex.never-mentioned');
      return v as string;
    });
    if (new Set(list).size !== list.length) refuse(`${path}.checks`, 'names a check twice');
    if (list.length > 0) out['checks'] = list;
  }
  if (o['startHere'] !== undefined) {
    const s = object(o['startHere'], `${path}.startHere`, ['title', 'body'], ['title', 'body']);
    out['startHere'] = {
      title: localized(s['title'], `${path}.startHere.title`, HALL_CAPS.title),
      body: localized(s['body'], `${path}.startHere.body`, HALL_CAPS.startHereBody),
    };
  }
  return out as unknown as Starter;
}

function attempt<T>(read: () => T): HallResult<T> {
  try {
    return { ok: true, value: read() };
  } catch (error) {
    if (error instanceof Refused) return { ok: false, refusal: { path: error.path, message: error.message } };
    throw error;
  }
}

/**
 * Reads one `hall.json`. The field set is closed: an unknown key anywhere is a refusal naming it. A `hallVersion` newer than this
 * build is refused by name, so a later definition is never read as this one.
 */
export function parseHallDefinition(raw: unknown): HallResult<HallDefinition> {
  return attempt(() => {
    if (isObject(raw) && typeof raw['hallVersion'] === 'number' && raw['hallVersion'] > HALL_VERSION) {
      refuse('hallVersion', `this hall needs a newer Caotang: it is hall format ${raw['hallVersion']}, and this build reads ${HALL_VERSION}`);
    }
    const o = object(raw, 'hall', ['hallVersion', 'id', 'version', 'titles', 'prominence', 'starters'], ['hallVersion', 'id', 'version', 'titles', 'starters']);
    if (o['hallVersion'] !== HALL_VERSION) refuse('hallVersion', `expected ${HALL_VERSION}`);
    const starters = array(o['starters'], 'starters', HALL_CAPS.starters).map((s, i) => starter(s, `starters[${i}]`));
    if (starters.length === 0) refuse('starters', 'a hall has at least one starter');
    if (new Set(starters.map((s) => s.id)).size !== starters.length) refuse('starters', 'names a starter id twice');
    return {
      hallVersion: HALL_VERSION,
      id: id(o['id'], 'id'),
      version: wholeNumber(o['version'], 'version', 1),
      titles: titles(o['titles'], 'titles'),
      ...(o['prominence'] !== undefined ? { prominence: prominence(o['prominence'], 'prominence') } : {}),
      starters,
    };
  });
}

/** Reads `halls/index.json`: the chooser's list, read before any definition is fetched. */
export function parseHallIndex(raw: unknown): HallResult<HallIndexEntry[]> {
  return attempt(() => {
    const o = object(raw, 'index', ['hallVersion', 'halls'], ['hallVersion', 'halls']);
    if (typeof o['hallVersion'] === 'number' && o['hallVersion'] > HALL_VERSION) {
      refuse('hallVersion', `these halls need a newer Caotang: they are hall format ${o['hallVersion']}, and this build reads ${HALL_VERSION}`);
    }
    if (o['hallVersion'] !== HALL_VERSION) refuse('hallVersion', `expected ${HALL_VERSION}`);
    const halls = array(o['halls'], 'halls', 20).map((raw, i) => {
      const at = `halls[${i}]`;
      const h = object(raw, at, ['id', 'version', 'titles', 'starters', 'assetUrl'], ['id', 'version', 'titles', 'starters', 'assetUrl']);
      const url = h['assetUrl'];
      if (typeof url !== 'string' || !/^[a-z][a-z0-9-]*\.json$/.test(url)) refuse(`${at}.assetUrl`, 'expected a file name next to the index, such as study.json');
      return {
        id: id(h['id'], `${at}.id`),
        version: wholeNumber(h['version'], `${at}.version`, 1),
        titles: titles(h['titles'], `${at}.titles`),
        starters: array(h['starters'], `${at}.starters`, HALL_CAPS.starters).map((s, j) => {
          const so = object(s, `${at}.starters[${j}]`, ['id', 'titles'], ['id', 'titles']);
          return { id: id(so['id'], `${at}.starters[${j}].id`), titles: titles(so['titles'], `${at}.starters[${j}].titles`) };
        }),
        assetUrl: url,
      };
    });
    if (new Set(halls.map((h) => h.id)).size !== halls.length) refuse('halls', 'names a hall id twice');
    return halls;
  });
}

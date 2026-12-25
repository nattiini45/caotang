/**
 * Seeded 300k-word fixture project generator (#395).
 *
 * Writes a real Caotang project folder (project-format.md §1–§3: caotang.json, flat docs/,
 * codex/) deterministic from a seed:
 *
 *   - 300,000 prose words over 3 parts / 60 chapters / 300 scenes
 *   - 70% Latin, 20% Chinese, 5% Arabic/Hebrew, 5% emoji/markup, by both words and scenes
 *   - one 12,000-word scene
 *   - 400 codex entries, each with its codex/<id>.md redundancy file
 *   - a 110-page Fountain screenplay (kind: 'screenplay', docs/<id>.fountain)
 *   - one branching Ink container (type: 'dialogue', docs/<id>.ink) that compiles
 *
 * This file is self-contained (node builtins only) so it runs both under Vitest and as
 * `node tools/perf/make-fixture.ts` (Node 24; on Node 22.19 add --experimental-strip-types).
 * The generated folder is output, never committed. See tools/perf/README.md.
 */

import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FIXTURE_TOTAL_WORDS = 300_000;
export const FIXTURE_PARTS = 3;
export const FIXTURE_CHAPTERS = 60;
export const FIXTURE_SCENES = 300;
export const FIXTURE_CODEX_ENTRIES = 400;
export const FIXTURE_SCREENPLAY_PAGES = 110;
export const FIXTURE_LARGEST_SCENE_WORDS = 12_000;
export const FIXTURE_PROJECT_NAME = 'Caotang 300k Perf Fixture';
export const DEFAULT_SEED = 395;

export type FixtureScript = 'latin' | 'chinese' | 'rtl' | 'markup';

/** Words per script; the four sum to FIXTURE_TOTAL_WORDS. */
export const FIXTURE_WORDS_BY_SCRIPT: Readonly<Record<FixtureScript, number>> = {
  latin: 210_000,
  chinese: 60_000,
  rtl: 15_000,
  markup: 15_000,
};

/** Scenes per script; the same 70/20/5/5 split as the words. */
export const FIXTURE_SCENES_BY_SCRIPT: Readonly<Record<FixtureScript, number>> = {
  latin: 210,
  chinese: 60,
  rtl: 15,
  markup: 15,
};

export const FIXTURE_MIX: Readonly<Record<FixtureScript, number>> = {
  latin: 0.7,
  chinese: 0.2,
  rtl: 0.05,
  markup: 0.05,
};

const CHAPTERS_PER_PART = FIXTURE_CHAPTERS / FIXTURE_PARTS;
const SCENES_PER_CHAPTER = FIXTURE_SCENES / FIXTURE_CHAPTERS;
const LARGEST_SCENE_INDEX = 150;
const STAMP = '2026-01-01T00:00:00.000Z';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CROCKFORD_CHARS = [...CROCKFORD];

const STATUS_IDS = ['draft', 'revised', 'final'] as const;
const STATUSES = [
  { id: 'draft', name: 'Draft', color: '#8a8a8a' },
  { id: 'revised', name: 'Revised', color: '#4a90d9' },
  { id: 'final', name: 'Final', color: '#3fa66a' },
] as const;

const CODEX_TYPES_BUILT_IN = ['character', 'location', 'object', 'lore', 'subplot', 'other'] as const;
const INCLUDE_POLICIES = ['always', 'detected', 'manual', 'never'] as const;

const LATIN_WORDS = [
  'harbour', 'lighthouse', 'keeper', 'ferry', 'lantern', 'storm', 'water', 'stone', 'window', 'letter',
  'memory', 'harbour', 'shadow', 'morning', 'evening', 'silence', 'river', 'mountain', 'garden', 'footpath',
  'orchard', 'market', 'station', 'library', 'notebook', 'compass', 'anchor', 'sail', 'tide', 'shore',
  'gull', 'bell', 'tower', 'village', 'bridge', 'threshold', 'hearth', 'kettle', 'bread', 'salt',
  'thread', 'needle', 'pocket', 'watch', 'mirror', 'candle', 'curtain', 'stairway', 'cellar', 'attic',
  'rooftop', 'chimney', 'gutter', 'puddle', 'rainfall', 'snowfall', 'sunlight', 'moonlight', 'starlight', 'twilight',
  'courage', 'patience', 'sorrow', 'laughter', 'whisper', 'answer', 'question', 'promise', 'secret', 'story',
  'chapter', 'sentence', 'paragraph', 'inkwell', 'fountain', 'paper', 'cover', 'margin', 'bookmark', 'spine',
  'naïve', 'café', 'façade', 'résumé', 'élan', 'décor', 'cliché', 'protégé', 'soirée', 'crêpe',
] as const;

const HAN_CHARS = [
  ...'山水风云月天地人心灯火船窗门路桥岸海潮雨雪花草木石金土东西南北上下中大小长短高低明暗远近生死梦歌书纸笔墨乡城村屋塔星夜晨昏港湾声光影雾霜露泉溪江河松竹梅兰菊荷莲鸟鱼虫龙虎鹿燕鹤钟鼓琴笛棋画诗茶酒米麦豆瓜果菜',
];

const ARABIC_WORDS = [
  'البيت', 'البحر', 'الليل', 'النهار', 'القمر', 'الشمس', 'الريح', 'الماء', 'النار', 'الطريق',
  'المدينة', 'السماء', 'النجوم', 'الكتاب', 'القلم', 'الباب', 'النافذة', 'الحجر', 'الشجرة', 'الزهرة',
  'الطائر', 'السمك', 'السفينة', 'الرجل', 'المرأة', 'الطفل', 'الصوت', 'الصمت', 'الضوء', 'الظل',
  'الوقت', 'الذكرى', 'الحكاية', 'الكلمة', 'الرسالة', 'الحلم', 'الخوف', 'الأمل', 'الفرح', 'الحزن',
  'الصباح', 'المساء', 'الشتاء', 'الصيف', 'الربيع', 'الخريف', 'الجبال', 'الوادي', 'النهر', 'الجسر',
] as const;

const HEBREW_WORDS = [
  'הבית', 'הים', 'הלילה', 'היום', 'הירח', 'השמש', 'הרוח', 'המים', 'האש', 'הדרך',
  'העיר', 'השמיים', 'הכוכבים', 'הספר', 'העט', 'הדלת', 'החלון', 'האבן', 'העץ', 'הפרח',
  'הציפור', 'הדג', 'הספינה', 'האיש', 'האישה', 'הילד', 'הקול', 'השקט', 'האור', 'הצל',
  'הזמן', 'הזיכרון', 'הסיפור', 'המילה', 'המכתב', 'החלום', 'הפחד', 'התקווה', 'השמחה', 'העצב',
  'הלחם', 'המלח', 'השולחן', 'הכיסא', 'החדר', 'הבוקר', 'הערב', 'השנה', 'היד', 'העין',
] as const;

const EMOJIS = ['😀', '🚀', '🌊', '🔥', '✨', '📚', '🎭', '🧭', '🌙', '⭐'] as const;

const SCREENPLAY_LOCATIONS = [
  'HARBOUR', 'LIGHTHOUSE', 'KITCHEN', 'STATION', 'FOREST', 'ROOFTOP', 'CELLAR', 'GALLERY',
  'MARKET', 'BRIDGE', 'LIBRARY', 'GARDEN', 'HALLWAY', 'TERRACE', 'TUNNEL', 'ORCHARD',
] as const;
const SCREENPLAY_TIMES = ['DAY', 'NIGHT', 'DAWN', 'DUSK'] as const;
const SCREENPLAY_CHARACTERS = ['MARA', 'ELIAS', 'JONAS', 'IVY', 'THEO', 'NORA', 'SAM', 'LENA'] as const;

const CODEX_FIRST = [
  'Elena', 'Marek', 'Sofia', 'Tomas', 'Ines', 'Dario', 'Nadia', 'Oskar', 'Lina', 'Rafael',
  'Mira', 'Jonas', 'Clara', 'Victor', 'Amira', 'Yusuf', 'Hana', 'Noam', 'Talia', 'Erez',
] as const;
const CODEX_LAST = [
  'Voss', 'Keller', 'Marin', 'Orlov', 'Sato', 'Novak', 'Haddad', 'Brandt', 'Ferreira', 'Lindqvist',
  'Cohen', 'Aziz', 'Moreau', 'Tanaka', 'Silva', 'Kovac', 'Reyes', 'Bauer', 'Nakamura', 'Halevi',
] as const;

type Rng = () => number;

interface FixtureNode {
  id: string;
  parentId: string | null;
  type: string;
  title: string;
  order: number;
  status: string | null;
  label: string | null;
  keywords: string[];
  synopsis: string;
  notes: string;
  kind?: string;
  createdAt?: string;
  updatedAt?: string;
}

interface FixtureCodexEntry {
  id: string;
  name: string;
  aliases: string[];
  type: string;
  description: string;
  includePolicy: string;
  caseSensitive: boolean;
  exclude: string[];
  attachments: string[];
  keywords: string[];
  origin: string;
  sources: unknown[];
  createdAt: string;
  updatedAt: string;
}

export interface FixtureLargestScene {
  id: string;
  title: string;
  words: number;
}

export interface FixtureSummary {
  seed: string;
  projectId: string;
  totalWords: number;
  wordsByScript: Record<FixtureScript, number>;
  scenesByScript: Record<FixtureScript, number>;
  partCount: number;
  chapterCount: number;
  sceneCount: number;
  codexEntries: number;
  screenplayPages: number;
  screenplayId: string;
  inkContainerId: string;
  largestScene: FixtureLargestScene;
}

export interface GeneratedFixture {
  /** Project-relative POSIX path → UTF-8 file content. */
  files: Map<string, string>;
  summary: FixtureSummary;
}

function at<T>(values: readonly T[], index: number): T {
  const value = values[index];
  if (value === undefined) throw new Error(`fixture index ${index} is out of range (0..${values.length - 1})`);
  return value;
}

function seedToUint32(seed: string | number): number {
  const text = String(seed);
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** mulberry32: small, fast, deterministic, no dependencies. */
function makeRng(seed: string | number): Rng {
  let state = seedToUint32(seed) || 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng: Rng, minInclusive: number, maxInclusive: number): number {
  return minInclusive + Math.floor(rng() * (maxInclusive - minInclusive + 1));
}

function pick<T>(rng: Rng, values: readonly T[]): T {
  return at(values, Math.floor(rng() * values.length));
}

function capitalize(word: string): string {
  const first = word.slice(0, 1);
  return first.toUpperCase() + word.slice(1);
}

function mintId(rng: Rng, prefix: string, taken: Set<string>): string {
  for (;;) {
    let body = '';
    for (let i = 0; i < 10; i += 1) body += at(CROCKFORD_CHARS, Math.floor(rng() * CROCKFORD_CHARS.length));
    const id = `${prefix}_${body}`;
    if (!taken.has(id)) {
      taken.add(id);
      return id;
    }
  }
}

function mintUuid(rng: Rng): string {
  const bytes: number[] = [];
  for (let i = 0; i < 16; i += 1) bytes.push(Math.floor(rng() * 256));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.map((byte) => byte.toString(16).padStart(2, '0'));
  return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10, 16).join('')}`;
}

// --- The scene plan (which script, how many words) ---------------------------------------

function assignScripts(rng: Rng): FixtureScript[] {
  const scripts: FixtureScript[] = [];
  for (const script of ['latin', 'chinese', 'rtl', 'markup'] as const) {
    for (let i = 0; i < FIXTURE_SCENES_BY_SCRIPT[script]; i += 1) scripts.push(script);
  }
  for (let i = scripts.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const a = at(scripts, i);
    const b = at(scripts, j);
    scripts[i] = b;
    scripts[j] = a;
  }
  // The largest scene is always a Latin one, so its 12,000 words sit inside the 70% share.
  if (at(scripts, LARGEST_SCENE_INDEX) !== 'latin') {
    const latinIndex = scripts.findIndex((script) => script === 'latin');
    const displaced = at(scripts, LARGEST_SCENE_INDEX);
    scripts[latinIndex] = displaced;
    scripts[LARGEST_SCENE_INDEX] = 'latin';
  }
  return scripts;
}

/** Splits `total` over `count` scenes by seeded weights, each at least 1, summing exactly to total. */
function allocateWords(total: number, count: number, rng: Rng): number[] {
  if (count === 0) return [];
  const weights: number[] = [];
  let weightSum = 0;
  for (let i = 0; i < count; i += 1) {
    const weight = 0.55 + 0.9 * rng();
    weights.push(weight);
    weightSum += weight;
  }
  const shares = weights.map((weight) => (total * weight) / weightSum);
  const words = shares.map((share) => Math.floor(share));
  let remainder = total - words.reduce((sum, value) => sum + value, 0);
  const byFraction = shares
    .map((share, index) => ({ index, fraction: share - Math.floor(share) }))
    .sort((left, right) => right.fraction - left.fraction || left.index - right.index);
  for (let i = 0; i < byFraction.length && remainder > 0; i += 1) {
    const index = at(byFraction, i).index;
    words[index] = at(words, index) + 1;
    remainder -= 1;
  }
  if (words.some((value) => value < 1)) throw new Error('fixture word allocation produced an empty scene');
  if (words.reduce((sum, value) => sum + value, 0) !== total) throw new Error('fixture word allocation did not sum to its total');
  return words;
}

function planWords(scripts: readonly FixtureScript[], rng: Rng): number[] {
  const targets = new Array<number>(FIXTURE_SCENES).fill(0);
  const byScript: Record<FixtureScript, number[]> = { latin: [], chinese: [], rtl: [], markup: [] };
  scripts.forEach((script, index) => byScript[script].push(index));

  const latinOthers = byScript.latin.filter((index) => index !== LARGEST_SCENE_INDEX);
  const latinWords = allocateWords(FIXTURE_WORDS_BY_SCRIPT.latin - FIXTURE_LARGEST_SCENE_WORDS, latinOthers.length, rng);
  latinOthers.forEach((sceneIndex, i) => {
    targets[sceneIndex] = at(latinWords, i);
  });
  targets[LARGEST_SCENE_INDEX] = FIXTURE_LARGEST_SCENE_WORDS;

  for (const script of ['chinese', 'rtl', 'markup'] as const) {
    const indices = byScript[script];
    const words = allocateWords(FIXTURE_WORDS_BY_SCRIPT[script], indices.length, rng);
    indices.forEach((sceneIndex, i) => {
      targets[sceneIndex] = at(words, i);
    });
  }

  const total = targets.reduce((sum, value) => sum + value, 0);
  if (total !== FIXTURE_TOTAL_WORDS) throw new Error(`fixture scene plan totals ${total}, expected ${FIXTURE_TOTAL_WORDS}`);
  return targets;
}

// --- Body builders. Every body's words are its whitespace tokens: Latin, RTL and markup tokens count 1 each, and
// each Chinese token is one Han character (with any punctuation attached) which the store's rule segments to 1 word.

function buildLatinBody(target: number, rng: Rng): string {
  const tokens: string[] = [];
  for (let i = 0; i < target; i += 1) tokens.push(pick(rng, LATIN_WORDS));
  const paragraphs: string[] = [];
  let cursor = 0;
  let paragraph: string[] = [];
  let sentenceCount = 0;
  let sentencesTarget = randInt(rng, 2, 4);
  while (cursor < target) {
    const size = Math.min(target - cursor, randInt(rng, 6, 13));
    const sentence = tokens.slice(cursor, cursor + size);
    cursor += size;
    sentence[0] = capitalize(sentence[0] ?? '');
    const last = sentence.length - 1;
    sentence[last] = `${sentence[last] ?? ''}${pick(rng, ['.', '.', '.', '?', '!'])}`;
    paragraph.push(sentence.join(' '));
    sentenceCount += 1;
    if (sentenceCount >= sentencesTarget || cursor >= target) {
      paragraphs.push(paragraph.join(' '));
      paragraph = [];
      sentenceCount = 0;
      sentencesTarget = randInt(rng, 2, 4);
    }
  }
  return paragraphs.join('\n\n');
}

function buildChineseBody(target: number, rng: Rng): string {
  const tokens: string[] = [];
  for (let i = 0; i < target; i += 1) tokens.push(pick(rng, HAN_CHARS));
  const paragraphs: string[] = [];
  let cursor = 0;
  while (cursor < target) {
    const sentences: string[] = [];
    const sentenceCount = randInt(rng, 2, 4);
    for (let s = 0; s < sentenceCount && cursor < target; s += 1) {
      const clauses: string[] = [];
      const clauseCount = randInt(rng, 2, 4);
      for (let c = 0; c < clauseCount && cursor < target; c += 1) {
        const size = Math.min(target - cursor, randInt(rng, 4, 9));
        const clause = tokens.slice(cursor, cursor + size);
        cursor += size;
        const last = clause.length - 1;
        const endsSentence = c === clauseCount - 1 || cursor >= target;
        clause[last] = `${clause[last] ?? ''}${endsSentence ? '。' : '，'}`;
        clauses.push(clause.join(' '));
      }
      sentences.push(clauses.join(' '));
    }
    paragraphs.push(sentences.join(' '));
  }
  return paragraphs.join('\n\n');
}

function buildRtlBody(target: number, rng: Rng): string {
  const paragraphs: string[] = [];
  let cursor = 0;
  let language: 'arabic' | 'hebrew' = rng() < 0.5 ? 'arabic' : 'hebrew';
  let paragraph: string[] = [];
  let sentenceCount = 0;
  let sentencesTarget = randInt(rng, 2, 4);
  while (cursor < target) {
    const size = Math.min(target - cursor, randInt(rng, 5, 11));
    const words = language === 'arabic' ? ARABIC_WORDS : HEBREW_WORDS;
    const sentence: string[] = [];
    for (let i = 0; i < size; i += 1) sentence.push(pick(rng, words));
    const last = sentence.length - 1;
    const end = language === 'arabic' ? pick(rng, ['.', '.', '؟']) : '.';
    sentence[last] = `${sentence[last] ?? ''}${end}`;
    cursor += size;
    paragraph.push(sentence.join(' '));
    sentenceCount += 1;
    language = language === 'arabic' ? 'hebrew' : 'arabic';
    if (sentenceCount >= sentencesTarget || cursor >= target) {
      paragraphs.push(paragraph.join(' '));
      paragraph = [];
      sentenceCount = 0;
      sentencesTarget = randInt(rng, 2, 4);
    }
  }
  return paragraphs.join('\n\n');
}

function buildMarkupBody(target: number, rng: Rng): string {
  const paragraphs: string[] = [];
  let remaining = target;
  let style = randInt(rng, 0, 5);
  while (remaining > 0) {
    let size = Math.min(remaining, randInt(rng, 10, 26));
    if (remaining - size > 0 && remaining - size < 6) size = remaining;
    const tokens: string[] = [];
    if (style === 4) tokens.push('>');
    else if (style === 5) tokens.push('-');
    const wordSlots = size - tokens.length;
    const emojiSlot = Math.floor(rng() * wordSlots);
    const emoji = pick(rng, EMOJIS);
    let wrapSlot = -1;
    if (style >= 1 && style <= 3) {
      wrapSlot = (emojiSlot + 1 + Math.floor(rng() * Math.max(1, wordSlots - 1))) % wordSlots;
      if (wrapSlot === emojiSlot) wrapSlot = (emojiSlot + 1) % wordSlots;
    }
    for (let i = 0; i < wordSlots; i += 1) {
      if (i === emojiSlot) {
        tokens.push(emoji);
        continue;
      }
      let word: string = pick(rng, LATIN_WORDS);
      if (i === wrapSlot) {
        if (style === 1) word = `**${word}**`;
        else if (style === 2) word = `*${word}*`;
        else if (style === 3) word = `\`${word}\``;
      }
      tokens.push(word);
    }
    const last = tokens.length - 1;
    tokens[last] = `${tokens[last] ?? ''}${pick(rng, ['.', '.', '!', '?'])}`;
    paragraphs.push(tokens.join(' '));
    remaining -= size;
    style = (style + 1) % 6;
  }
  return paragraphs.join('\n\n');
}

function buildBody(script: FixtureScript, target: number, rng: Rng): string {
  switch (script) {
    case 'latin':
      return buildLatinBody(target, rng);
    case 'chinese':
      return buildChineseBody(target, rng);
    case 'rtl':
      return buildRtlBody(target, rng);
    case 'markup':
      return buildMarkupBody(target, rng);
  }
}

function buildScreenplayBody(rng: Rng): string {
  const blocks: string[] = [];
  for (let page = 1; page <= FIXTURE_SCREENPLAY_PAGES; page += 1) {
    const location = pick(rng, SCREENPLAY_LOCATIONS);
    const time = pick(rng, SCREENPLAY_TIMES);
    const actionWords: string[] = [];
    const actionCount = randInt(rng, 6, 11);
    for (let i = 0; i < actionCount; i += 1) actionWords.push(pick(rng, LATIN_WORDS));
    actionWords[0] = capitalize(actionWords[0] ?? '');
    const actionLast = actionWords.length - 1;
    actionWords[actionLast] = `${actionWords[actionLast] ?? ''}.`;
    const dialogueWords: string[] = [];
    const dialogueCount = randInt(rng, 6, 12);
    for (let i = 0; i < dialogueCount; i += 1) dialogueWords.push(pick(rng, LATIN_WORDS));
    dialogueWords[0] = capitalize(dialogueWords[0] ?? '');
    const dialogueLast = dialogueWords.length - 1;
    dialogueWords[dialogueLast] = `${dialogueWords[dialogueLast] ?? ''}${pick(rng, ['.', '.', '?', '!'])}`;
    blocks.push(
      [
        `INT. ${location} - ${time}`,
        '',
        actionWords.join(' '),
        '',
        pick(rng, SCREENPLAY_CHARACTERS),
        dialogueWords.join(' '),
      ].join('\n'),
    );
  }
  // One self-contained block per page, separated by Fountain's forced page break.
  return blocks.join('\n\n===\n\n');
}

function buildInkBody(rng: Rng): string {
  const line = (min: number, max: number): string => {
    const words: string[] = [];
    const count = randInt(rng, min, max);
    for (let i = 0; i < count; i += 1) words.push(pick(rng, LATIN_WORDS));
    words[0] = capitalize(words[0] ?? '');
    const last = words.length - 1;
    words[last] = `${words[last] ?? ''}.`;
    return words.join(' ');
  };
  return (
    [
      'VAR trust = 0',
      'VAR lamps = 0',
      '',
      '-> harbour',
      '',
      '=== harbour ===',
      line(6, 10),
      '* [Climb the stairs]',
      '    ~ trust = trust + 1',
      `    ${line(5, 8)}`,
      '    -> gallery',
      '* [Wait in the boat]',
      '    ~ lamps = lamps + 1',
      `    ${line(5, 8)}`,
      '    -> END',
      '',
      '=== gallery ===',
      line(6, 10),
      '* [Open the door]',
      '    ~ trust = trust + 1',
      `    ${line(5, 8)}`,
      '    -> cellar',
      '* [Turn back]',
      `    ${line(5, 8)}`,
      '    -> END',
      '',
      '=== cellar ===',
      line(6, 10),
      'Trust is {trust}.',
      '-> END',
      '',
    ].join('\n')
  );
}

// --- The project file codecs, matching the store's canonical bytes -------------------------

const NEEDS_QUOTING = /^[-?:,[\]{}#&*!|>'"%@`]|:\s|\s#|^\s|\s$|^$/;
const RESERVED_PLAIN = new Set(['null', '~', 'true', 'false', 'yes', 'no', 'on', 'off']);
const NUMBER_LIKE = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

function emitScalar(value: string | number | boolean | null): string {
  if (typeof value !== 'string') return String(value);
  if (NEEDS_QUOTING.test(value) || RESERVED_PLAIN.has(value) || NUMBER_LIKE.test(value)) return JSON.stringify(value);
  return value;
}

function emitFlowSequence(values: readonly string[]): string {
  if (values.length === 0) return '[]';
  return `[${values.map((value) => (NEEDS_QUOTING.test(value) ? JSON.stringify(value) : value)).join(', ')}]`;
}

function formatDocumentFrontMatter(node: FixtureNode): string {
  const lines: string[] = [
    `id: ${emitScalar(node.id)}`,
    `title: ${emitScalar(node.title)}`,
    `status: ${emitScalar(node.status)}`,
    `label: ${emitScalar(node.label)}`,
    `keywords: ${emitFlowSequence(node.keywords)}`,
  ];
  const synopsis = node.synopsis;
  if (synopsis === '') {
    lines.push("synopsis: ''");
  } else if (synopsis.includes('\n') || synopsis.includes('\r')) {
    lines.push('synopsis: |-');
    for (const piece of synopsis.split(/\r\n|\r|\n/)) lines.push(piece === '' ? '' : `  ${piece}`);
  } else if (synopsis !== synopsis.trim()) {
    lines.push('synopsis: |-', `  ${synopsis}`);
  } else {
    lines.push('synopsis: >-', `  ${synopsis}`);
  }
  return `---\n${lines.join('\n')}\n---\n`;
}

function documentFileText(node: FixtureNode, body: string): string {
  const block = formatDocumentFrontMatter(node);
  return body === '' ? block : `${block}\n${body}\n`;
}

function codexFileText(entry: FixtureCodexEntry): string {
  const lines: string[] = [
    `id: ${emitScalar(entry.id)}`,
    `name: ${emitScalar(entry.name)}`,
    `type: ${emitScalar(entry.type)}`,
    `includePolicy: ${emitScalar(entry.includePolicy)}`,
    `caseSensitive: ${emitScalar(entry.caseSensitive)}`,
    `aliases: ${emitFlowSequence(entry.aliases)}`,
    `exclude: ${emitFlowSequence(entry.exclude)}`,
    `attachments: ${emitFlowSequence(entry.attachments)}`,
    `keywords: ${emitFlowSequence(entry.keywords)}`,
    `origin: ${emitScalar(entry.origin)}`,
  ];
  const block = `---\n${lines.join('\n')}\n---\n`;
  return entry.description === '' ? block : `${block}\n${entry.description}\n`;
}

function jsonString(value: string): string {
  return JSON.stringify(value);
}

function inlineStrings(values: readonly string[]): string {
  if (values.length === 0) return '[]';
  return `[${values.map(jsonString).join(', ')}]`;
}

function oneLine(pairs: readonly [string, string][]): string {
  return `{ ${pairs.map(([key, value]) => `${jsonString(key)}: ${value}`).join(', ')} }`;
}

function objectArray(items: readonly string[], depth: number): string {
  if (items.length === 0) return '[]';
  const inner = '  '.repeat(depth + 1);
  return `[\n${items.map((item) => `${inner}${item}`).join(',\n')}\n${'  '.repeat(depth)}]`;
}

function objectBlock(members: readonly string[], depth: number): string {
  if (members.length === 0) return '{}';
  const inner = '  '.repeat(depth + 1);
  return `{\n${members.map((item) => `${inner}${item}`).join(',\n')}\n${'  '.repeat(depth)}}`;
}

function member(name: string, value: string): string {
  return `${jsonString(name)}: ${value}`;
}

function nodeLine(node: FixtureNode): string {
  const pairs: [string, string][] = [
    ['id', jsonString(node.id)],
    ['parentId', node.parentId === null ? 'null' : jsonString(node.parentId)],
    ['type', jsonString(node.type)],
    ['title', jsonString(node.title)],
    ['order', String(node.order)],
    ['status', node.status === null ? 'null' : jsonString(node.status)],
    ['label', node.label === null ? 'null' : jsonString(node.label)],
    ['keywords', inlineStrings(node.keywords)],
    ['synopsis', jsonString(node.synopsis)],
    ['notes', jsonString(node.notes)],
  ];
  if (node.kind !== undefined) pairs.push(['kind', jsonString(node.kind)]);
  if (node.createdAt !== undefined) pairs.push(['createdAt', jsonString(node.createdAt)]);
  if (node.updatedAt !== undefined) pairs.push(['updatedAt', jsonString(node.updatedAt)]);
  return oneLine(pairs);
}

function codexManifestLine(entry: FixtureCodexEntry): string {
  return oneLine([
    ['id', jsonString(entry.id)],
    ['name', jsonString(entry.name)],
    ['aliases', inlineStrings(entry.aliases)],
    ['type', jsonString(entry.type)],
    ['description', jsonString(entry.description)],
    ['includePolicy', jsonString(entry.includePolicy)],
    ['caseSensitive', String(entry.caseSensitive)],
    ['exclude', inlineStrings(entry.exclude)],
    ['attachments', inlineStrings(entry.attachments)],
    ['keywords', inlineStrings(entry.keywords)],
    ['origin', jsonString(entry.origin)],
    ['sources', '[]'],
    ['createdAt', jsonString(entry.createdAt)],
    ['updatedAt', jsonString(entry.updatedAt)],
  ]);
}

function manifestText(input: {
  projectId: string;
  uuid: string;
  tree: readonly FixtureNode[];
  wordCounts: Record<string, number>;
  codex: readonly FixtureCodexEntry[];
}): string {
  const termLine = (term: { id: string; name: string; color: string }): string =>
    oneLine([
      ['id', jsonString(term.id)],
      ['name', jsonString(term.name)],
      ['color', jsonString(term.color)],
    ]);
  const vocabulary = objectBlock(
    [
      member('statuses', objectArray(STATUSES.map(termLine), 2)),
      member('labels', '[]'),
    ],
    1,
  );
  const project = objectBlock(
    [
      member('id', jsonString(input.projectId)),
      member('name', jsonString(FIXTURE_PROJECT_NAME)),
      member('createdAt', jsonString(STAMP)),
      member('modifiedAt', jsonString(STAMP)),
      member('language', jsonString('en')),
      member('identifier', oneLine([['uuid', jsonString(`urn:uuid:${input.uuid}`)]])),
      member('author', jsonString('Caotang Perf Fixture')),
    ],
    1,
  );
  const sortedIds = Object.keys(input.wordCounts).sort();
  const countLines = sortedIds.map((id) => member(id, String(input.wordCounts[id] ?? 0)));
  const derived = objectBlock(
    [
      member('wordCounts', objectBlock(countLines, 2)),
      member('computedAt', jsonString(STAMP)),
      member('ruleVersion', '2'),
    ],
    1,
  );
  const recipe = oneLine([
    ['name', jsonString('Manuscript')],
    ['includeRootIds', `[${jsonString('manuscript')}]`],
    ['format', jsonString('docx')],
    ['templateId', jsonString('default')],
    ['options', '{}'],
  ]);
  return `${objectBlock(
    [
      member('app', jsonString('caotang')),
      member('formatVersion', '1'),
      member('project', project),
      member('vocabulary', vocabulary),
      member('tree', objectArray(input.tree.map(nodeLine), 1)),
      member('derived', derived),
      member('codex', objectArray(input.codex.map(codexManifestLine), 1)),
      member('recipes', objectArray([recipe], 1)),
    ],
    0,
  )}\n`;
}

function tokenCount(text: string): number {
  const trimmed = text.trim();
  return trimmed === '' ? 0 : trimmed.split(/\s+/).length;
}

// --- The generator ------------------------------------------------------------------------

function makeNode(
  id: string,
  parentId: string | null,
  type: string,
  title: string,
  order: number,
  extra: Partial<FixtureNode> = {},
): FixtureNode {
  return {
    id,
    parentId,
    type,
    title,
    order,
    status: null,
    label: null,
    keywords: [],
    synopsis: '',
    notes: '',
    ...extra,
  };
}

function buildCodex(
  rng: Rng,
  taken: Set<string>,
  sceneIds: readonly string[],
): FixtureCodexEntry[] {
  const entries: FixtureCodexEntry[] = [];
  for (let i = 0; i < FIXTURE_CODEX_ENTRIES; i += 1) {
    const id = mintId(rng, 'c', taken);
    const type = at(CODEX_TYPES_BUILT_IN, i % CODEX_TYPES_BUILT_IN.length);
    let name: string;
    if (i % 10 === 7) name = `人物 ${i + 1}号`;
    else if (i % 10 === 3) name = i % 2 === 0 ? `شخصية ${i + 1}` : `דמות ${i + 1}`;
    else name = `${at(CODEX_FIRST, i % CODEX_FIRST.length)} ${at(CODEX_LAST, (i * 7) % CODEX_LAST.length)} ${i + 1}`;
    const aliases = i < 40 ? [`Alias ${i + 1}`] : [];
    const attachments: string[] = [];
    const attachCount = Math.floor(rng() * 3);
    for (let k = 0; k < attachCount; k += 1) {
      const sceneId = pick(rng, sceneIds);
      if (!attachments.includes(sceneId)) attachments.push(sceneId);
    }
    const keywords = i % 5 === 0 ? ['fixture', type] : [];
    const descriptionWords: string[] = [];
    const descriptionCount = randInt(rng, 8, 16);
    for (let w = 0; w < descriptionCount; w += 1) descriptionWords.push(pick(rng, LATIN_WORDS));
    descriptionWords[0] = capitalize(descriptionWords[0] ?? '');
    const descriptionLast = descriptionWords.length - 1;
    descriptionWords[descriptionLast] = `${descriptionWords[descriptionLast] ?? ''}.`;
    const description = `${name} is one of the fixture's ${type} entries. ${descriptionWords.join(' ')}`;
    entries.push({
      id,
      name,
      aliases,
      type,
      description,
      includePolicy: pick(rng, INCLUDE_POLICIES),
      caseSensitive: false,
      exclude: [],
      attachments,
      keywords,
      origin: 'manual',
      sources: [],
      createdAt: STAMP,
      updatedAt: STAMP,
    });
  }
  return entries;
}

export function generateFixture(seed: string | number = DEFAULT_SEED): GeneratedFixture {
  const rng = makeRng(seed);
  const taken = new Set<string>(['root', 'manuscript', 'research']);
  const projectId = mintId(rng, 'p', taken);
  const uuid = mintUuid(rng);
  const scripts = assignScripts(rng);
  const targets = planWords(scripts, rng);

  const files = new Map<string, string>();
  const tree: FixtureNode[] = [
    makeNode('root', null, 'root', FIXTURE_PROJECT_NAME, 0),
    makeNode('manuscript', 'root', 'folder', 'Manuscript', 10),
    makeNode('research', 'root', 'folder', 'Research', 20),
  ];
  const documents: { node: FixtureNode; body: string; extension: 'md' | 'fountain' | 'ink' }[] = [];
  const wordCounts: Record<string, number> = {};
  const sceneIds: string[] = [];

  let sceneIndex = 0;
  let chapterNumber = 0;
  for (let partIndex = 0; partIndex < FIXTURE_PARTS; partIndex += 1) {
    const partId = mintId(rng, 'n', taken);
    tree.push(
      makeNode(partId, 'manuscript', 'folder', `Part ${partIndex + 1}`, (partIndex + 1) * 10, {
        createdAt: STAMP,
        updatedAt: STAMP,
      }),
    );
    for (let chapterIndex = 0; chapterIndex < CHAPTERS_PER_PART; chapterIndex += 1) {
      chapterNumber += 1;
      const chapterId = mintId(rng, 'n', taken);
      tree.push(
        makeNode(chapterId, partId, 'folder', `Chapter ${chapterNumber}`, (chapterIndex + 1) * 10, {
          createdAt: STAMP,
          updatedAt: STAMP,
        }),
      );
      for (let sceneInChapter = 0; sceneInChapter < SCENES_PER_CHAPTER; sceneInChapter += 1) {
        const index = sceneIndex;
        sceneIndex += 1;
        const script = at(scripts, index);
        const target = at(targets, index);
        const id = mintId(rng, 'n', taken);
        sceneIds.push(id);
        const body = buildBody(script, target, rng);
        const node = makeNode(id, chapterId, 'document', `Scene ${index + 1}`, (sceneInChapter + 1) * 10, {
          status: pick(rng, STATUS_IDS),
          synopsis: `Generated ${script} scene ${index + 1}.`,
          createdAt: STAMP,
          updatedAt: STAMP,
        });
        tree.push(node);
        documents.push({ node, body, extension: 'md' });
      }
    }
  }

  const screenplayId = mintId(rng, 'n', taken);
  const screenplayBody = buildScreenplayBody(rng);
  const screenplayNode = makeNode(screenplayId, 'manuscript', 'document', 'Screenplay', 40, {
    status: pick(rng, STATUS_IDS),
    synopsis: `Generated ${FIXTURE_SCREENPLAY_PAGES}-page screenplay.`,
    kind: 'screenplay',
    createdAt: STAMP,
    updatedAt: STAMP,
  });
  tree.push(screenplayNode);
  documents.push({ node: screenplayNode, body: screenplayBody, extension: 'fountain' });

  const inkContainerId = mintId(rng, 'n', taken);
  const inkBody = buildInkBody(rng);
  const inkNode = makeNode(inkContainerId, 'manuscript', 'dialogue', 'Branching Dialogue', 50, {
    synopsis: 'Generated Ink container.',
    kind: 'branching',
    createdAt: STAMP,
    updatedAt: STAMP,
  });
  tree.push(inkNode);
  documents.push({ node: inkNode, body: inkBody, extension: 'ink' });

  for (const document of documents) {
    files.set(
      `docs/${document.node.id}.${document.extension}`,
      document.extension === 'ink' ? document.body : documentFileText(document.node, document.body),
    );
    wordCounts[document.node.id] = tokenCount(document.body);
  }

  const codex = buildCodex(rng, taken, sceneIds);
  for (const entry of codex) files.set(`codex/${entry.id}.md`, codexFileText(entry));

  files.set(
    'caotang.json',
    manifestText({ projectId, uuid, tree, wordCounts, codex }),
  );

  const wordsByScript: Record<FixtureScript, number> = { latin: 0, chinese: 0, rtl: 0, markup: 0 };
  const scenesByScript: Record<FixtureScript, number> = { latin: 0, chinese: 0, rtl: 0, markup: 0 };
  scripts.forEach((script, index) => {
    wordsByScript[script] += at(targets, index);
    scenesByScript[script] += 1;
  });
  const largestScene: FixtureLargestScene = {
    id: at(sceneIds, LARGEST_SCENE_INDEX),
    title: `Scene ${LARGEST_SCENE_INDEX + 1}`,
    words: FIXTURE_LARGEST_SCENE_WORDS,
  };
  const summary: FixtureSummary = {
    seed: String(seed),
    projectId,
    totalWords: FIXTURE_TOTAL_WORDS,
    wordsByScript,
    scenesByScript,
    partCount: FIXTURE_PARTS,
    chapterCount: FIXTURE_CHAPTERS,
    sceneCount: FIXTURE_SCENES,
    codexEntries: FIXTURE_CODEX_ENTRIES,
    screenplayPages: FIXTURE_SCREENPLAY_PAGES,
    screenplayId,
    inkContainerId,
    largestScene,
  };
  return { files, summary };
}

export interface WriteFixtureOptions {
  /** Replace an existing folder instead of refusing a non-empty one. */
  force?: boolean;
}

/** Writes the generated project folder to `outDir` (created if absent). */
export function writeFixture(
  outDir: string,
  seed: string | number = DEFAULT_SEED,
  options: WriteFixtureOptions = {},
): FixtureSummary {
  const out = resolve(outDir);
  if (existsSync(out)) {
    if (!statSync(out).isDirectory()) throw new Error(`${out} is a file, not a folder`);
    if (readdirSync(out).length > 0) {
      if (options.force !== true) {
        throw new Error(`refusing to write into the non-empty folder ${out}; choose an empty folder or pass --force`);
      }
      rmSync(out, { recursive: true, force: true });
      mkdirSync(out, { recursive: true });
    }
  } else {
    mkdirSync(out, { recursive: true });
  }
  const { files, summary } = generateFixture(seed);
  for (const [relativePath, content] of files) {
    const target = join(out, ...relativePath.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
  }
  return summary;
}

const USAGE = `Usage: node tools/perf/make-fixture.ts --out <empty-folder> [--seed 395] [--force]

Writes the seeded 300k-word Caotang fixture project folder (#395):
  300,000 prose words over 3 parts / 60 chapters / 300 scenes,
  70% Latin, 20% Chinese, 5% Arabic/Hebrew, 5% emoji/markup,
  400 codex entries, a 110-page screenplay, an Ink container,
  largest scene 12,000 words.

--out <folder>  where to write the project (required; generated data is never committed)
--seed <value>  seed string or number (default 395)
--force         replace an existing non-empty folder
`;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function main(): void {
  const args = process.argv.slice(2);
  let seed: string = String(DEFAULT_SEED);
  let out: string | undefined;
  let force = false;
  let help = false;
  try {
    for (let i = 0; i < args.length; i += 1) {
      const arg = at(args, i);
      if (arg === '--seed') {
        const next = args[i + 1];
        if (next === undefined) throw new Error('--seed needs a value');
        seed = next;
        i += 1;
      } else if (arg.startsWith('--seed=')) {
        seed = arg.slice('--seed='.length);
      } else if (arg === '--out') {
        const next = args[i + 1];
        if (next === undefined) throw new Error('--out needs a value');
        out = next;
        i += 1;
      } else if (arg.startsWith('--out=')) {
        out = arg.slice('--out='.length);
      } else if (arg === '--force') {
        force = true;
      } else if (arg === '--help' || arg === '-h') {
        help = true;
      } else {
        throw new Error(`unknown argument ${arg}`);
      }
    }
  } catch (error) {
    process.stderr.write(`${messageOf(error)}\n\n${USAGE}`);
    process.exitCode = 1;
    return;
  }
  if (help) {
    process.stdout.write(USAGE);
    return;
  }
  if (out === undefined || out === '') {
    process.stderr.write(`--out is required; generated data is never written into the repository by default.\n\n${USAGE}`);
    process.exitCode = 1;
    return;
  }
  try {
    const summary = writeFixture(out, seed, { force });
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`make-fixture: ${messageOf(error)}\n`);
    process.exitCode = 1;
  }
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && resolve(invokedPath) === fileURLToPath(import.meta.url)) main();

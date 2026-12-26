/**
 * Seeded 300k-word fixture project generator (#395).
 *
 * Writes a real Caotang project folder (project-format.md §1–§3: caotang.json, flat docs/,
 * codex/) deterministic from a seed:
 *
 *   - 300,000 prose words over 3 parts / 60 chapters / 300 scenes
 *   - 70% Latin, 20% Chinese, 5% Arabic/Hebrew, 5% emoji/markup, by both words and scenes
 *   - one 12,000-word scene
 *   - 400 codex entries, each with its codex/<id>.md redundancy file, and every scene mentions
 *     a few of its attached entries by name and alias (some in the same paragraph)
 *   - ordinary unspaced Chinese prose, varied Latin sentence lengths, Arabic/Hebrew mixed RTL
 *   - a 110-page Fountain screenplay (kind: 'screenplay', docs/<id>.fountain)
 *   - one branching Ink container (type: 'dialogue', docs/<id>.ink) that compiles
 *   - a root marker file (.caotang-perf-fixture.json) that --force checks before replacing a folder
 *
 * This file is self-contained (node builtins only) so it runs both under Vitest and as
 * 'node tools/perf/make-fixture.ts' (Node 24 runs it as is; type stripping is on by default
 * from Node 22.18, so Node 22.19 needs no flag).
 * The generated folder is output, never committed. See tools/perf/README.md.
 */

import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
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
export const FIXTURE_MARKER_FILE = '.caotang-perf-fixture.json';
export const DEFAULT_SEED = 395;

const FIXTURE_MARKER_TEXT = '{\n  "generator": "tools/perf/make-fixture.ts",\n  "format": 1\n}\n';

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

/** Ordinary unspaced Chinese words and short phrases for sentence building. */
const CHINESE_WORDS = [
  '港口', '灯塔', '海风', '潮水', '月光', '石阶', '木船', '远山', '薄雾', '清晨', '黄昏', '雨声',
  '渔火', '老街', '白墙', '黑瓦', '钟声', '归途', '帆影', '浪花', '星光', '夜空', '村庄', '茶馆',
  '渡口', '书信', '纸伞', '长街', '小巷', '河水', '山坡', '田野', '稻田', '松林', '石桥', '屋檐',
  '窗台', '炉火', '炊烟', '饭香', '笑声', '脚步', '回忆', '故事', '沉默', '等待', '希望', '风铃',
  '门环', '石墙', '沙岸', '礁石', '海鸟', '码头', '船桨', '缆绳', '灯塔的光', '港口的夜', '雨后的路',
  '远方的船', '旧时的歌', '安静的水', '清晨的雾', '回家的人', '窗外的雨', '灯下的信', '海上的星',
  '山间的风', '夜里的灯', '风中的帆', '水边的城', '童年的梦', '沉默的岸', '慢慢', '轻轻', '静静',
  '忽然', '依旧', '已经', '仍然', '仿佛', '穿过', '落在', '停在', '望着', '听见', '记得', '忘记',
  '我们', '他们', '老人', '孩子', '女人', '男人', '熟悉的', '陌生的', '安静的', '明亮的', '远处的',
  '旧旧的', '温暖的', '潮湿的', '细小的', '长长的', '走进', '离开', '守望', '回到', '想起',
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
const NICKNAMES = [
  'Lena', 'Mara', 'Sofi', 'Tom', 'Nadia', 'Daro', 'Rafa', 'Mira', 'Jo', 'Vic',
  'Amir', 'Yus', 'Hana', 'Noam', 'Tali', 'Erez', 'Kai', 'Rin', 'Ada', 'Noor',
] as const;

/** Sentence token counts: short and long, so Latin and RTL prose is not one uniform length. */
const LATIN_SENTENCE_SIZES = [3, 4, 4, 5, 5, 6, 6, 7, 8, 9, 10, 11, 12, 14, 16, 19, 23, 28] as const;
const RTL_SENTENCE_SIZES = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 18] as const;

type Rng = () => number;
type MentionScript = 'latin' | 'chinese' | 'rtl';
type MentionLanguage = 'arabic' | 'hebrew';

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

interface Mention {
  entryId: string;
  kind: 'name' | 'alias';
  text: string;
  tokens: string[];
  script: MentionScript;
  language?: MentionLanguage;
}

interface ScenePlan {
  id: string;
  index: number;
  script: FixtureScript;
  target: number;
  node: FixtureNode;
}

interface CodexWeaveItem {
  entryId: string;
  name: string;
  alias: string;
  script: MentionScript;
  language?: MentionLanguage;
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
  if (value === undefined) throw new Error('fixture index ' + index + ' is out of range (0..' + (values.length - 1) + ')');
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

function shuffleInPlace<T>(values: T[], rng: Rng): void {
  for (let i = values.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const a = at(values, i);
    const b = at(values, j);
    values[i] = b;
    values[j] = a;
  }
}

function mintId(rng: Rng, prefix: string, taken: Set<string>): string {
  for (;;) {
    let body = '';
    for (let i = 0; i < 10; i += 1) body += at(CROCKFORD_CHARS, Math.floor(rng() * CROCKFORD_CHARS.length));
    const id = prefix + '_' + body;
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
  return [
    hex.slice(0, 4).join(''),
    hex.slice(4, 6).join(''),
    hex.slice(6, 8).join(''),
    hex.slice(8, 10).join(''),
    hex.slice(10, 16).join(''),
  ].join('-');
}

// --- The words rule, the one Intl.Segmenter path the store's countBody takes (store/src/word-count.ts).
// The fixture generator is self-contained, so this mirrors that rule; test/perf-fixture.test.ts checks
// the generated derived counts against the store's countBody for every document.

const UNSPACED = /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

let cachedSegmenter: { readonly ctor: unknown; readonly instance: Intl.Segmenter | undefined } | undefined;

function segmenter(): Intl.Segmenter | undefined {
  const ctor: unknown = typeof Intl === 'undefined' ? undefined : (Intl as { Segmenter?: unknown }).Segmenter;
  if (cachedSegmenter !== undefined && cachedSegmenter.ctor === ctor) return cachedSegmenter.instance;
  let instance: Intl.Segmenter | undefined;
  if (typeof ctor === 'function') {
    try {
      instance = new Intl.Segmenter('und', { granularity: 'word' });
    } catch {
      instance = undefined;
    }
  }
  cachedSegmenter = { ctor, instance };
  return instance;
}

function countWords(body: string): number {
  const trimmed = body.trim();
  if (trimmed.length === 0) return 0;
  const tokens = trimmed.split(/\s+/);
  if (!UNSPACED.test(trimmed)) return tokens.length;
  const seg = segmenter();
  let words = 0;
  for (const token of tokens) {
    if (!UNSPACED.test(token)) {
      words += 1;
      continue;
    }
    if (seg !== undefined) {
      for (const part of seg.segment(token)) if (part.isWordLike) words += 1;
      continue;
    }
    let inRun = false;
    for (const ch of token) {
      if (UNSPACED.test(ch)) {
        words += 1;
        inRun = false;
      } else if (!inRun) {
        words += 1;
        inRun = true;
      }
    }
  }
  return words;
}

// --- The scene plan (which script, how many words) ---------------------------------------

function assignScripts(rng: Rng): FixtureScript[] {
  const scripts: FixtureScript[] = [];
  for (const script of ['latin', 'chinese', 'rtl', 'markup'] as const) {
    for (let i = 0; i < FIXTURE_SCENES_BY_SCRIPT[script]; i += 1) scripts.push(script);
  }
  shuffleInPlace(scripts, rng);
  // The largest scene is always a Latin one, so its 12,000 words sit inside the 70% share.
  if (at(scripts, LARGEST_SCENE_INDEX) !== 'latin') {
    const latinIndex = scripts.findIndex((script) => script === 'latin');
    const displaced = at(scripts, LARGEST_SCENE_INDEX);
    scripts[latinIndex] = displaced;
    scripts[LARGEST_SCENE_INDEX] = 'latin';
  }
  return scripts;
}

/** Splits 'total' over 'count' scenes by seeded weights, each at least 1, summing exactly to total. */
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
  if (total !== FIXTURE_TOTAL_WORDS) throw new Error('fixture scene plan totals ' + total + ', expected ' + FIXTURE_TOTAL_WORDS);
  return targets;
}

// --- Codex mentions woven through the prose ------------------------------------------------

function mentionTokens(text: string, script: MentionScript): string[] {
  return script === 'chinese' ? [text] : text.split(' ');
}

function aliasFlags(count: number, rng: Rng): boolean[] {
  const firstIsAlias = rng() < 0.5;
  const flags = [firstIsAlias, !firstIsAlias];
  for (let i = 2; i < count; i += 1) flags.push(rng() < 0.5);
  return flags;
}

function assignMentions(
  rng: Rng,
  scenes: readonly ScenePlan[],
  weave: readonly CodexWeaveItem[],
  entryById: ReadonlyMap<string, FixtureCodexEntry>,
): Mention[][] {
  type PoolName = 'latin' | 'chinese' | 'arabic' | 'hebrew';
  const pools: Record<PoolName, CodexWeaveItem[]> = {
    latin: weave.filter((item) => item.script === 'latin').map((item) => item),
    chinese: weave.filter((item) => item.script === 'chinese').map((item) => item),
    arabic: weave.filter((item) => item.script === 'rtl' && item.language === 'arabic').map((item) => item),
    hebrew: weave.filter((item) => item.script === 'rtl' && item.language === 'hebrew').map((item) => item),
  };
  const cursors: Record<PoolName, number> = { latin: 0, chinese: 0, arabic: 0, hebrew: 0 };
  for (const name of ['latin', 'chinese', 'arabic', 'hebrew'] as const) shuffleInPlace(pools[name], rng);

  const next = (name: PoolName): CodexWeaveItem => {
    if (cursors[name] >= pools[name].length) {
      shuffleInPlace(pools[name], rng);
      cursors[name] = 0;
    }
    const item = at(pools[name], cursors[name]);
    cursors[name] += 1;
    return item;
  };
  const takeUnique = (name: PoolName, usedIds: Set<string>): CodexWeaveItem => {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const item = next(name);
      if (!usedIds.has(item.entryId)) {
        usedIds.add(item.entryId);
        return item;
      }
    }
    for (const item of pools[name]) {
      if (!usedIds.has(item.entryId)) {
        usedIds.add(item.entryId);
        return item;
      }
    }
    throw new Error('fixture mention pool exhausted for ' + name);
  };

  const result: Mention[][] = [];
  for (const scene of scenes) {
    const items: CodexWeaveItem[] = [];
    let flags: boolean[];
    const usedIds = new Set<string>();
    if (scene.script === 'rtl') {
      const arabicAliasFirst = rng() < 0.5;
      const hebrewAliasFirst = rng() < 0.5;
      items.push(takeUnique('arabic', usedIds), takeUnique('hebrew', usedIds), takeUnique('arabic', usedIds), takeUnique('hebrew', usedIds));
      flags = [arabicAliasFirst, hebrewAliasFirst, !arabicAliasFirst, !hebrewAliasFirst];
    } else {
      const count = randInt(rng, 2, 4);
      const poolName: PoolName = scene.script === 'chinese' ? 'chinese' : 'latin';
      for (let i = 0; i < count; i += 1) items.push(takeUnique(poolName, usedIds));
      flags = aliasFlags(count, rng);
    }
    const mentions: Mention[] = items.map((item, index) => {
      const alias = at(flags, index);
      const text = alias ? item.alias : item.name;
      const mention: Mention = {
        entryId: item.entryId,
        kind: alias ? 'alias' : 'name',
        text,
        tokens: mentionTokens(text, item.script),
        script: item.script,
        ...(item.language !== undefined ? { language: item.language } : {}),
      };
      const entry = entryById.get(item.entryId);
      if (entry !== undefined && !entry.attachments.includes(scene.id)) entry.attachments.push(scene.id);
      return mention;
    });
    result.push(mentions);
  }
  return result;
}

// --- Body builders -------------------------------------------------------------------------

function injectLatinMentions(paragraphs: string[][][], mentions: readonly Mention[], rng: Rng): void {
  if (mentions.length === 0) return;
  const used = new Set<string>();
  const place = (mention: Mention, p: number, s: number): void => {
    const tokens = at(at(paragraphs, p), s);
    const k = mention.tokens.length;
    const start = randInt(rng, 0, tokens.length - k);
    for (let i = 0; i < k; i += 1) tokens[start + i] = at(mention.tokens, i);
    used.add(p + ':' + s);
  };
  const findInParagraph = (p: number, minLen: number, excludeS?: number): number | undefined => {
    const sentences = at(paragraphs, p);
    for (let s = 0; s < sentences.length; s += 1) {
      if (excludeS !== undefined && s === excludeS) continue;
      if (used.has(p + ':' + s)) continue;
      if (at(sentences, s).length >= minLen) return s;
    }
    return undefined;
  };
  let index = 0;
  if (mentions.length >= 2) {
    const first = at(mentions, 0);
    const second = at(mentions, 1);
    for (let p = 0; p < paragraphs.length; p += 1) {
      const s0 = findInParagraph(p, first.tokens.length);
      if (s0 === undefined) continue;
      const s1 = findInParagraph(p, second.tokens.length, s0);
      if (s1 === undefined) continue;
      place(first, p, s0);
      place(second, p, s1);
      index = 2;
      break;
    }
  }
  for (; index < mentions.length; index += 1) {
    const mention = at(mentions, index);
    const candidates: Array<{ p: number; s: number }> = [];
    paragraphs.forEach((sentences, p) => {
      sentences.forEach((tokens, s) => {
        if (!used.has(p + ':' + s) && tokens.length >= mention.tokens.length) candidates.push({ p, s });
      });
    });
    if (candidates.length === 0) continue;
    const chosen = pick(rng, candidates);
    place(mention, chosen.p, chosen.s);
  }
}

function buildLatinBody(target: number, rng: Rng, mentions: readonly Mention[]): string {
  const paragraphs: string[][][] = [];
  let remaining = target;
  while (remaining > 0) {
    const sentenceCount = randInt(rng, 2, 5);
    const sentences: string[][] = [];
    for (let s = 0; s < sentenceCount && remaining > 0; s += 1) {
      const size = Math.min(remaining, pick(rng, LATIN_SENTENCE_SIZES));
      const tokens: string[] = [];
      for (let i = 0; i < size; i += 1) tokens.push(pick(rng, LATIN_WORDS));
      remaining -= size;
      sentences.push(tokens);
    }
    paragraphs.push(sentences);
  }
  injectLatinMentions(paragraphs, mentions, rng);
  return paragraphs
    .map((sentences) =>
      sentences
        .map((tokens) => {
          tokens[0] = capitalize(tokens[0] ?? '');
          const last = tokens.length - 1;
          tokens[last] = (tokens[last] ?? '') + pick(rng, ['.', '.', '.', '?', '!']);
          return tokens.join(' ');
        })
        .join(' '),
    )
    .join('\n\n');
}

function buildChineseBody(target: number, rng: Rng, mentions: readonly Mention[]): string {
  const paragraphs: string[][] = [];
  let current: string[] = [];
  let sentencesInParagraph = 0;
  let paragraphTarget = randInt(rng, 2, 4);
  let total = 0;
  let mentionIndex = 0;
  const closeParagraph = (): void => {
    if (current.length > 0) {
      paragraphs.push(current);
      current = [];
      sentencesInParagraph = 0;
      paragraphTarget = randInt(rng, 2, 4);
    }
  };
  let guard = 0;
  while (total < target) {
    const remaining = target - total;
    const mention = mentionIndex < mentions.length ? at(mentions, mentionIndex) : undefined;
    const clauseCount = remaining <= 10 ? 1 : randInt(rng, 1, 3);
    const clauses: string[] = [];
    for (let c = 0; c < clauseCount; c += 1) {
      const clauseTarget = remaining <= 8 ? randInt(rng, 1, 3) : randInt(rng, 3, 7);
      const words: string[] = [];
      if (c === 0 && mention !== undefined) words.push(mention.text);
      const extra = Math.max(1, clauseTarget - words.length);
      for (let w = 0; w < extra; w += 1) words.push(pick(rng, CHINESE_WORDS));
      clauses.push(words.join(''));
    }
    const sentence = clauses.join('，') + '。';
    const words = countWords(sentence);
    if (words <= remaining) {
      current.push(sentence);
      sentencesInParagraph += 1;
      total += words;
      if (mention !== undefined) mentionIndex += 1;
      if (sentencesInParagraph >= paragraphTarget) closeParagraph();
    } else {
      // Ordinary prose stops just short of the target; fill the last few words with a short
      // comma-separated list of single Han characters (each one is one word).
      if (remaining > 0) {
        const fillChars: string[] = [];
        for (let i = 0; i < remaining; i += 1) fillChars.push(pick(rng, HAN_CHARS));
        const filler = fillChars.join('，') + '。';
        current.push(filler);
        total += countWords(filler);
      }
      break;
    }
    guard += 1;
    if (guard > target + 1000) throw new Error('chinese builder did not converge');
  }
  if (mentionIndex < mentions.length) throw new Error('chinese builder did not place every mention');
  closeParagraph();
  const body = paragraphs.map((sentences) => sentences.join('')).join('\n\n');
  const actual = countWords(body);
  if (actual !== target) throw new Error('chinese body counted ' + actual + ', expected ' + target);
  return body;
}

interface RtlSentence {
  tokens: string[];
  language: MentionLanguage;
}

function injectRtlMentions(paragraphs: RtlSentence[][], mentions: readonly Mention[], rng: Rng): void {
  if (mentions.length === 0) return;
  const used = new Set<string>();
  const place = (mention: Mention, p: number, s: number): void => {
    const sentence = at(at(paragraphs, p), s);
    const k = mention.tokens.length;
    const start = randInt(rng, 0, sentence.tokens.length - k);
    for (let i = 0; i < k; i += 1) sentence.tokens[start + i] = at(mention.tokens, i);
    used.add(p + ':' + s);
  };
  const findMatching = (p: number, mention: Mention, excludeS?: number): number | undefined => {
    const sentences = at(paragraphs, p);
    for (let s = 0; s < sentences.length; s += 1) {
      if (excludeS !== undefined && s === excludeS) continue;
      if (used.has(p + ':' + s)) continue;
      const sentence = at(sentences, s);
      if (sentence.language !== mention.language) continue;
      if (sentence.tokens.length < mention.tokens.length) continue;
      return s;
    }
    return undefined;
  };
  const arabicMentions = mentions.filter((mention) => mention.language === 'arabic');
  const hebrewMentions = mentions.filter((mention) => mention.language === 'hebrew');
  let placedArabic = 0;
  let placedHebrew = 0;
  if (arabicMentions.length > 0 && hebrewMentions.length > 0) {
    const arabic = at(arabicMentions, 0);
    const hebrew = at(hebrewMentions, 0);
    for (let p = 0; p < paragraphs.length; p += 1) {
      const sArabic = findMatching(p, arabic);
      const sHebrew = findMatching(p, hebrew);
      if (sArabic !== undefined && sHebrew !== undefined) {
        place(arabic, p, sArabic);
        place(hebrew, p, sHebrew);
        placedArabic = 1;
        placedHebrew = 1;
        break;
      }
    }
  }
  const rest = [...arabicMentions.slice(placedArabic), ...hebrewMentions.slice(placedHebrew)];
  for (const mention of rest) {
    const candidates: Array<{ p: number; s: number }> = [];
    paragraphs.forEach((sentences, p) => {
      sentences.forEach((sentence, s) => {
        if (used.has(p + ':' + s)) return;
        if (sentence.language !== mention.language) return;
        if (sentence.tokens.length < mention.tokens.length) return;
        candidates.push({ p, s });
      });
    });
    if (candidates.length === 0) continue;
    const chosen = pick(rng, candidates);
    place(mention, chosen.p, chosen.s);
  }
}

function buildRtlBody(target: number, rng: Rng, mentions: readonly Mention[]): string {
  const paragraphs: RtlSentence[][] = [];
  let remaining = target;
  let language: MentionLanguage = rng() < 0.5 ? 'arabic' : 'hebrew';
  while (remaining > 0) {
    const sentenceCount = randInt(rng, 2, 4);
    const sentences: RtlSentence[] = [];
    for (let s = 0; s < sentenceCount && remaining > 0; s += 1) {
      const size = Math.min(remaining, pick(rng, RTL_SENTENCE_SIZES));
      const words = language === 'arabic' ? ARABIC_WORDS : HEBREW_WORDS;
      const tokens: string[] = [];
      for (let i = 0; i < size; i += 1) tokens.push(pick(rng, words));
      remaining -= size;
      sentences.push({ tokens, language });
      language = language === 'arabic' ? 'hebrew' : 'arabic';
    }
    paragraphs.push(sentences);
  }
  injectRtlMentions(paragraphs, mentions, rng);
  return paragraphs
    .map((sentences) =>
      sentences
        .map((sentence) => {
          const tokens = sentence.tokens;
          const last = tokens.length - 1;
          const end = sentence.language === 'arabic' ? pick(rng, ['.', '.', '؟']) : '.';
          tokens[last] = (tokens[last] ?? '') + end;
          return tokens.join(' ');
        })
        .join(' '),
    )
    .join('\n\n');
}

function buildMarkupBody(target: number, rng: Rng, mentions: readonly Mention[]): string {
  const paragraphs: string[] = [];
  let remaining = target;
  let style = randInt(rng, 0, 5);
  let paragraphIndex = 0;
  while (remaining > 0) {
    const slice = paragraphIndex === 0 ? mentions.slice(0, 2) : paragraphIndex === 1 ? mentions.slice(2) : [];
    const markerCount = style === 4 || style === 5 ? 1 : 0;
    const wrapNeeded = style >= 1 && style <= 3 ? 1 : 0;
    const mentionTokens = slice.reduce((sum, mention) => sum + mention.tokens.length, 0);
    const minSize = markerCount + mentionTokens + 1 + wrapNeeded + 1;
    let size = Math.min(remaining, Math.max(randInt(rng, 10, 28), minSize));
    if (remaining - size > 0 && remaining - size < 6) size = remaining;
    const slots: Array<string | null> = new Array(size - markerCount).fill(null);
    let cursor = 0;
    for (const mention of slice) {
      for (const token of mention.tokens) {
        if (cursor < slots.length) slots[cursor] = token;
        cursor += 1;
      }
    }
    const nullIndices: number[] = [];
    for (let i = 0; i < slots.length; i += 1) if (slots[i] === null) nullIndices.push(i);
    const emojiIndex = at(nullIndices, Math.floor(rng() * nullIndices.length));
    slots[emojiIndex] = pick(rng, EMOJIS);
    let wrapIndex = -1;
    if (wrapNeeded) {
      const otherNulls = nullIndices.filter((index) => index !== emojiIndex);
      wrapIndex = pick(rng, otherNulls);
    }
    for (let i = 0; i < slots.length; i += 1) {
      if (slots[i] !== null) continue;
      let word = pick(rng, LATIN_WORDS);
      if (i === wrapIndex) {
        if (style === 1) word = '**' + word + '**';
        else if (style === 2) word = '*' + word + '*';
        else word = '`' + word + '`';
      }
      slots[i] = word;
    }
    const tokens: string[] = [];
    if (style === 4) tokens.push('>');
    else if (style === 5) tokens.push('-');
    for (const slot of slots) tokens.push(slot ?? '');
    const last = tokens.length - 1;
    tokens[last] = (tokens[last] ?? '') + pick(rng, ['.', '.', '!', '?']);
    paragraphs.push(tokens.join(' '));
    remaining -= size;
    style = (style + 1) % 6;
    paragraphIndex += 1;
  }
  return paragraphs.join('\n\n');
}

function buildBody(script: FixtureScript, target: number, rng: Rng, mentions: readonly Mention[]): string {
  switch (script) {
    case 'latin':
      return buildLatinBody(target, rng, mentions);
    case 'chinese':
      return buildChineseBody(target, rng, mentions);
    case 'rtl':
      return buildRtlBody(target, rng, mentions);
    case 'markup':
      return buildMarkupBody(target, rng, mentions);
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
    actionWords[actionLast] = (actionWords[actionLast] ?? '') + '.';
    const dialogueWords: string[] = [];
    const dialogueCount = randInt(rng, 6, 12);
    for (let i = 0; i < dialogueCount; i += 1) dialogueWords.push(pick(rng, LATIN_WORDS));
    dialogueWords[0] = capitalize(dialogueWords[0] ?? '');
    const dialogueLast = dialogueWords.length - 1;
    dialogueWords[dialogueLast] = (dialogueWords[dialogueLast] ?? '') + pick(rng, ['.', '.', '?', '!']);
    blocks.push(
      [
        'INT. ' + location + ' - ' + time,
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
    words[last] = (words[last] ?? '') + '.';
    return words.join(' ');
  };
  return [
    'VAR trust = 0',
    'VAR lamps = 0',
    '',
    '-> harbour',
    '',
    '=== harbour ===',
    line(6, 10),
    '* [Climb the stairs]',
    '    ~ trust = trust + 1',
    '    ' + line(5, 8),
    '    -> gallery',
    '* [Wait in the boat]',
    '    ~ lamps = lamps + 1',
    '    ' + line(5, 8),
    '    -> END',
    '',
    '=== gallery ===',
    line(6, 10),
    '* [Open the door]',
    '    ~ trust = trust + 1',
    '    ' + line(5, 8),
    '    -> cellar',
    '* [Turn back]',
    '    ' + line(5, 8),
    '    -> END',
    '',
    '=== cellar ===',
    line(6, 10),
    'Trust is {trust}.',
    '-> END',
    '',
  ].join('\n');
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
  return '[' + values.map((value) => (NEEDS_QUOTING.test(value) ? JSON.stringify(value) : value)).join(', ') + ']';
}

function formatDocumentFrontMatter(node: FixtureNode): string {
  const lines: string[] = [
    'id: ' + emitScalar(node.id),
    'title: ' + emitScalar(node.title),
    'status: ' + emitScalar(node.status),
    'label: ' + emitScalar(node.label),
    'keywords: ' + emitFlowSequence(node.keywords),
  ];
  const synopsis = node.synopsis;
  if (synopsis === '') {
    lines.push("synopsis: ''");
  } else if (synopsis.includes('\n') || synopsis.includes('\r')) {
    lines.push('synopsis: |-');
    for (const piece of synopsis.split(/\r\n|\r|\n/)) lines.push(piece === '' ? '' : '  ' + piece);
  } else if (synopsis !== synopsis.trim()) {
    lines.push('synopsis: |-', '  ' + synopsis);
  } else {
    lines.push('synopsis: >-', '  ' + synopsis);
  }
  return '---\n' + lines.join('\n') + '\n---\n';
}

function documentFileText(node: FixtureNode, body: string): string {
  const block = formatDocumentFrontMatter(node);
  return body === '' ? block : block + '\n' + body + '\n';
}

function codexFileText(entry: FixtureCodexEntry): string {
  const lines: string[] = [
    'id: ' + emitScalar(entry.id),
    'name: ' + emitScalar(entry.name),
    'type: ' + emitScalar(entry.type),
    'includePolicy: ' + emitScalar(entry.includePolicy),
    'caseSensitive: ' + emitScalar(entry.caseSensitive),
    'aliases: ' + emitFlowSequence(entry.aliases),
    'exclude: ' + emitFlowSequence(entry.exclude),
    'attachments: ' + emitFlowSequence(entry.attachments),
    'keywords: ' + emitFlowSequence(entry.keywords),
    'origin: ' + emitScalar(entry.origin),
  ];
  const block = '---\n' + lines.join('\n') + '\n---\n';
  return entry.description === '' ? block : block + '\n' + entry.description + '\n';
}

function jsonString(value: string): string {
  return JSON.stringify(value);
}

function inlineStrings(values: readonly string[]): string {
  if (values.length === 0) return '[]';
  return '[' + values.map(jsonString).join(', ') + ']';
}

function oneLine(pairs: readonly [string, string][]): string {
  return '{ ' + pairs.map(([key, value]) => jsonString(key) + ': ' + value).join(', ') + ' }';
}

function objectArray(items: readonly string[], depth: number): string {
  if (items.length === 0) return '[]';
  const inner = '  '.repeat(depth + 1);
  return '[\n' + items.map((item) => inner + item).join(',\n') + '\n' + '  '.repeat(depth) + ']';
}

function objectBlock(members: readonly string[], depth: number): string {
  if (members.length === 0) return '{}';
  const inner = '  '.repeat(depth + 1);
  return '{\n' + members.map((item) => inner + item).join(',\n') + '\n' + '  '.repeat(depth) + '}';
}

function member(name: string, value: string): string {
  return jsonString(name) + ': ' + value;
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
      member('identifier', oneLine([['uuid', jsonString('urn:uuid:' + input.uuid)]])),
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
    ['includeRootIds', '[' + jsonString('manuscript') + ']'],
    ['format', jsonString('docx')],
    ['templateId', jsonString('default')],
    ['options', '{}'],
  ]);
  return (
    objectBlock(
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
    ) + '\n'
  );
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

function buildCodex(rng: Rng, taken: Set<string>): { entries: FixtureCodexEntry[]; weave: CodexWeaveItem[] } {
  const entries: FixtureCodexEntry[] = [];
  const weave: CodexWeaveItem[] = [];
  for (let i = 0; i < FIXTURE_CODEX_ENTRIES; i += 1) {
    const id = mintId(rng, 'c', taken);
    const type = at(CODEX_TYPES_BUILT_IN, i % CODEX_TYPES_BUILT_IN.length);
    let script: MentionScript = 'latin';
    let language: MentionLanguage | undefined;
    let name: string;
    let alias: string;
    if (i % 10 === 7) {
      script = 'chinese';
      name = '人物' + (i + 1) + '号';
      alias = '别名' + (i + 1) + '号';
    } else if (i % 10 === 3) {
      script = 'rtl';
      language = ((i - 3) / 10) % 2 === 0 ? 'arabic' : 'hebrew';
      name = language === 'arabic' ? 'شخصية ' + (i + 1) : 'דמות ' + (i + 1);
      alias = language === 'arabic' ? 'كنية ' + (i + 1) : 'כינוי ' + (i + 1);
    } else {
      name = at(CODEX_FIRST, i % CODEX_FIRST.length) + ' ' + at(CODEX_LAST, (i * 7) % CODEX_LAST.length) + ' ' + (i + 1);
      alias = at(NICKNAMES, i % NICKNAMES.length) + ' ' + (i + 1);
    }
    const descriptionWords: string[] = [];
    const descriptionCount = randInt(rng, 8, 16);
    for (let w = 0; w < descriptionCount; w += 1) descriptionWords.push(pick(rng, LATIN_WORDS));
    descriptionWords[0] = capitalize(descriptionWords[0] ?? '');
    const descriptionLast = descriptionWords.length - 1;
    descriptionWords[descriptionLast] = (descriptionWords[descriptionLast] ?? '') + '.';
    const description = name + " is one of the fixture's " + type + ' entries. ' + descriptionWords.join(' ');
    entries.push({
      id,
      name,
      aliases: [alias],
      type,
      description,
      includePolicy: pick(rng, INCLUDE_POLICIES),
      caseSensitive: false,
      exclude: [],
      attachments: [],
      keywords: i % 5 === 0 ? ['fixture', type] : [],
      origin: 'manual',
      sources: [],
      createdAt: STAMP,
      updatedAt: STAMP,
    });
    weave.push({ entryId: id, name, alias, script, ...(language !== undefined ? { language } : {}) });
  }
  return { entries, weave };
}

function isFixtureFolder(dir: string): boolean {
  const markerPath = join(dir, FIXTURE_MARKER_FILE);
  const noFollow = constants.O_NOFOLLOW ?? 0;
  const nonBlock = constants.O_NONBLOCK ?? 0;
  let fd: number;
  try {
    fd = openSync(markerPath, constants.O_RDONLY | noFollow | nonBlock);
  } catch {
    return false;
  }
  try {
    if (!fstatSync(fd).isFile()) return false;
    if (noFollow === 0 && !lstatSync(markerPath).isFile()) return false;
    const parsed: unknown = JSON.parse(readFileSync(fd, 'utf8'));
    if (typeof parsed !== 'object' || parsed === null) return false;
    const record = parsed as Record<string, unknown>;
    return record['generator'] === 'tools/perf/make-fixture.ts' && record['format'] === 1;
  } catch {
    return false;
  } finally {
    closeSync(fd);
  }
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
  const scenes: ScenePlan[] = [];
  const sceneIds: string[] = [];

  let sceneIndex = 0;
  let chapterNumber = 0;
  for (let partIndex = 0; partIndex < FIXTURE_PARTS; partIndex += 1) {
    const partId = mintId(rng, 'n', taken);
    tree.push(
      makeNode(partId, 'manuscript', 'folder', 'Part ' + (partIndex + 1), (partIndex + 1) * 10, {
        createdAt: STAMP,
        updatedAt: STAMP,
      }),
    );
    for (let chapterIndex = 0; chapterIndex < CHAPTERS_PER_PART; chapterIndex += 1) {
      chapterNumber += 1;
      const chapterId = mintId(rng, 'n', taken);
      tree.push(
        makeNode(chapterId, partId, 'folder', 'Chapter ' + chapterNumber, (chapterIndex + 1) * 10, {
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
        const node = makeNode(id, chapterId, 'document', 'Scene ' + (index + 1), (sceneInChapter + 1) * 10, {
          status: pick(rng, STATUS_IDS),
          synopsis: 'Generated ' + script + ' scene ' + (index + 1) + '.',
          createdAt: STAMP,
          updatedAt: STAMP,
        });
        tree.push(node);
        scenes.push({ id, index, script, target, node });
      }
    }
  }

  const screenplayId = mintId(rng, 'n', taken);
  const screenplayNode = makeNode(screenplayId, 'manuscript', 'document', 'Screenplay', 40, {
    status: pick(rng, STATUS_IDS),
    synopsis: 'Generated ' + FIXTURE_SCREENPLAY_PAGES + '-page screenplay.',
    kind: 'screenplay',
    createdAt: STAMP,
    updatedAt: STAMP,
  });
  tree.push(screenplayNode);

  const inkContainerId = mintId(rng, 'n', taken);
  const inkNode = makeNode(inkContainerId, 'manuscript', 'dialogue', 'Branching Dialogue', 50, {
    synopsis: 'Generated Ink container.',
    kind: 'branching',
    createdAt: STAMP,
    updatedAt: STAMP,
  });
  tree.push(inkNode);

  const codexBuild = buildCodex(rng, taken);
  const codex = codexBuild.entries;
  const entryById = new Map(codex.map((entry) => [entry.id, entry]));
  const mentionsByScene = assignMentions(rng, scenes, codexBuild.weave, entryById);

  const documents: Array<{ node: FixtureNode; body: string; extension: 'md' | 'fountain' | 'ink' }> = [];
  const wordCounts: Record<string, number> = {};
  for (const scene of scenes) {
    const mentions = at(mentionsByScene, scene.index);
    const body = buildBody(scene.script, scene.target, rng, mentions);
    const counted = countWords(body);
    if (counted !== scene.target) throw new Error('scene ' + (scene.index + 1) + ' (' + scene.script + ') counted ' + counted + ', expected ' + scene.target);
    wordCounts[scene.id] = counted;
    documents.push({ node: scene.node, body, extension: 'md' });
  }

  const screenplayBody = buildScreenplayBody(rng);
  wordCounts[screenplayId] = countWords(screenplayBody);
  documents.push({ node: screenplayNode, body: screenplayBody, extension: 'fountain' });

  const inkBody = buildInkBody(rng);
  wordCounts[inkContainerId] = countWords(inkBody);
  documents.push({ node: inkNode, body: inkBody, extension: 'ink' });

  for (const document of documents) {
    files.set(
      'docs/' + document.node.id + '.' + document.extension,
      document.extension === 'ink' ? document.body : documentFileText(document.node, document.body),
    );
  }

  for (const entry of codex) files.set('codex/' + entry.id + '.md', codexFileText(entry));

  files.set('caotang.json', manifestText({ projectId, uuid, tree, wordCounts, codex }));
  files.set(FIXTURE_MARKER_FILE, FIXTURE_MARKER_TEXT);

  const wordsByScript: Record<FixtureScript, number> = { latin: 0, chinese: 0, rtl: 0, markup: 0 };
  const scenesByScript: Record<FixtureScript, number> = { latin: 0, chinese: 0, rtl: 0, markup: 0 };
  scripts.forEach((script, index) => {
    wordsByScript[script] += at(targets, index);
    scenesByScript[script] += 1;
  });
  const largestScene: FixtureLargestScene = {
    id: at(sceneIds, LARGEST_SCENE_INDEX),
    title: 'Scene ' + (LARGEST_SCENE_INDEX + 1),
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
  /** Replace an existing folder written by this generator (it must carry the fixture marker). */
  force?: boolean;
}

function writeFixtureFiles(root: string, files: ReadonlyMap<string, string>): void {
  for (const [relativePath, content] of files) {
    const target = join(root, ...relativePath.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
  }
}

/** Writes the generated project folder to 'outDir' (created if absent). */
export function writeFixture(
  outDir: string,
  seed: string | number = DEFAULT_SEED,
  options: WriteFixtureOptions = {},
): FixtureSummary {
  const out = resolve(outDir);
  try {
    if (lstatSync(out).isSymbolicLink()) throw new Error(out + ' is a symbolic link; choose the folder it points to');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  let entries: string[] | null;
  try {
    entries = readdirSync(out);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') entries = null;
    else if (code === 'ENOTDIR') throw new Error(out + ' is a file, not a folder');
    else throw error;
  }
  const replacing = entries !== null && entries.length > 0;
  let validated: { dev: bigint; ino: bigint } | undefined;
  if (replacing) {
    if (options.force !== true) {
      throw new Error('refusing to write into the non-empty folder ' + out + '; choose an empty folder or pass --force');
    }
    if (!isFixtureFolder(out)) {
      throw new Error(
        'refusing to replace ' + out + ': it is not empty and has no valid ' + FIXTURE_MARKER_FILE +
          ' marker, so make-fixture.ts did not write it. Remove it yourself or choose an empty folder.',
      );
    }
    const info = lstatSync(out, { bigint: true });
    validated = { dev: info.dev, ino: info.ino };
  }
  const { files, summary } = generateFixture(seed);
  const parent = dirname(out);
  mkdirSync(parent, { recursive: true });
  const staging = mkdtempSync(join(parent, '.make-fixture-'));
  try {
    writeFixtureFiles(staging, files);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  const backup = staging + '-old';
  let movedOld = false;
  try {
    if (replacing) {
      renameSync(out, backup);
      movedOld = true;
      if (validated === undefined) throw new Error('the fixture folder was not validated before staging');
      const moved = lstatSync(backup, { bigint: true });
      if (moved.dev !== validated.dev || moved.ino !== validated.ino || !isFixtureFolder(backup)) {
        throw new Error('the folder moved aside for --force is not the validated fixture');
      }
    } else if (entries !== null) {
      rmdirSync(out);
    }
    renameSync(staging, out);
  } catch (error) {
    const notes = ['could not publish the fixture to ' + out + ': ' + messageOf(error)];
    if (movedOld) notes.push('the folder moved aside is at ' + backup);
    notes.push('the written fixture files are at ' + staging);
    throw new Error(notes.join('; '));
  }
  if (movedOld) {
    try {
      rmSync(backup, { recursive: true, force: true });
    } catch (error) {
      process.stderr.write('the previous fixture could not be removed and is at ' + backup + ': ' + messageOf(error) + '\n');
    }
  }
  return summary;
}

const USAGE =
  'Usage: node tools/perf/make-fixture.ts --out <empty-folder> [--seed 395] [--force]\n\n' +
  'Writes the seeded 300k-word Caotang fixture project folder (#395):\n' +
  '  300,000 prose words over 3 parts / 60 chapters / 300 scenes,\n' +
  '  70% Latin, 20% Chinese, 5% Arabic/Hebrew, 5% emoji/markup,\n' +
  '  400 codex entries woven through the prose, a 110-page screenplay,\n' +
  '  an Ink container, largest scene 12,000 words.\n\n' +
  '--out <folder>  where to write the project (required; generated data is never committed)\n' +
  '--seed <value>  seed string or number (default 395)\n' +
  '--force         replace a folder carrying the fixture marker (the old folder and everything in it is removed)\n';

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function optionValue(name: string, args: string[], index: number): string {
  const next = args[index + 1];
  if (next === undefined || next.startsWith('--') || next === '-h') throw new Error(name + ' needs a value');
  return next;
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
        seed = optionValue('--seed', args, i);
        i += 1;
      } else if (arg.startsWith('--seed=')) {
        seed = arg.slice('--seed='.length);
      } else if (arg === '--out') {
        out = optionValue('--out', args, i);
        i += 1;
      } else if (arg.startsWith('--out=')) {
        out = arg.slice('--out='.length);
      } else if (arg === '--force') {
        force = true;
      } else if (arg === '--help' || arg === '-h') {
        help = true;
      } else {
        throw new Error('unknown argument ' + arg);
      }
    }
  } catch (error) {
    process.stderr.write(messageOf(error) + '\n\n' + USAGE);
    process.exitCode = 1;
    return;
  }
  if (help) {
    process.stdout.write(USAGE);
    return;
  }
  if (out === undefined || out === '') {
    process.stderr.write('--out is required; generated data is never written into the repository by default.\n\n' + USAGE);
    process.exitCode = 1;
    return;
  }
  try {
    const summary = writeFixture(out, seed, { force });
    process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
  } catch (error) {
    process.stderr.write('make-fixture: ' + messageOf(error) + '\n');
    process.exitCode = 1;
  }
}

function isInvokedAsScript(invokedPath: string | undefined): boolean {
  if (invokedPath === undefined) return false;
  try {
    return realpathSync(invokedPath) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isInvokedAsScript(process.argv[1])) main();

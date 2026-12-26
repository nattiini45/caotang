/**
 * The scripted input-method corpus for e2e/ime-composition.spec.ts (#397).
 *
 * Pure and browser-free: 500 compositions, a third pinyin, a third kana and a third Hangul, spread evenly over the nine
 * surfaces the suite drives in the live editor. A script is the preedit the input method shows (one CDP Input.imeSetComposition
 * call per step) and the candidate it commits (CDP Input.insertText). No committed candidate holds a Latin letter, so Latin
 * text left in a block after a commit is stray preedit; Hangul scripts leave a compatibility jamo behind the same way.
 */

/** The editor surfaces the suite covers. Tables have no node in the editor (editor-engine D2, §3.3): a GFM table loads as one
 * paragraph per row, and 'table-row' is that degraded row paragraph — where Caotang can hold a table at all. */
export const IME_SURFACES = [
  'paragraph',
  'heading-1',
  'heading-2',
  'bullet-list',
  'ordered-list',
  'blockquote',
  'table-row',
  'stored-bold',
  'stored-italic',
] as const;

export type ImeSurface = (typeof IME_SURFACES)[number];
export type ImeLanguage = 'pinyin' | 'kana' | 'hangul';

export interface CompositionScript {
  readonly id: number;
  readonly language: ImeLanguage;
  readonly surface: ImeSurface;
  /** The composing text shown before the commit; one Input.imeSetComposition update per step. */
  readonly preedit: readonly string[];
  /** The candidate the input method commits through Input.insertText. */
  readonly commit: string;
}

export const TOTAL_COMPOSITIONS = 500;

/** A pinyin reading and the Hanzi the input method commits for it. */
const PINYIN: readonly (readonly [reading: string, commit: string])[] = [
  ['ni', '你'], ['hao', '好'], ['nihao', '你好'], ['zhongguo', '中国'], ['ren', '人'], ['shi', '是'],
  ['de', '的'], ['le', '了'], ['ma', '吗'], ['ne', '呢'], ['xuexi', '学习'], ['tianqi', '天气'],
  ['shu', '书'], ['hua', '话'], ['wenzi', '文字'], ['yuyan', '语言'], ['pengyou', '朋友'], ['laoshi', '老师'],
  ['xuesheng', '学生'], ['chengshi', '城市'], ['shijie', '世界'], ['chuntian', '春天'], ['heliu', '河流'], ['shanshui', '山水'],
  ['xingguang', '星光'], ['yueliang', '月亮'], ['taiyang', '太阳'], ['feng', '风'], ['yu', '雨'], ['xue', '雪'],
  ['niao', '鸟'], ['meigui', '玫瑰'], ['meng', '梦'], ['xin', '心'], ['shijian', '时间'], ['gushi', '故事'],
  ['xiaoshuo', '小说'], ['wenxue', '文学'], ['haiyang', '海洋'], ['senlin', '森林'],
];

/** A Japanese romaji reading and the kana or kanji the input method commits for it. */
const KANA: readonly (readonly [reading: string, commit: string])[] = [
  ['kanji', '漢字'], ['kana', '仮名'], ['hiragana', 'ひらがな'], ['katakana', 'カタカナ'], ['nihon', '日本'], ['sakura', '桜'],
  ['koohii', 'コーヒー'], ['raamen', 'ラーメン'], ['yamato', '大和'], ['tegami', '手紙'], ['tomodachi', '友達'],
  ['gakusei', '学生'], ['sensei', '先生'], ['densha', '電車'], ['hoshi', '星'], ['tsuki', '月'], ['umi', '海'],
  ['yama', '山'], ['kawa', '川'], ['sora', '空'], ['ame', '雨'], ['yuki', '雪'], ['hana', '花'], ['neko', '猫'],
  ['inu', '犬'], ['tori', '鳥'], ['uta', '歌'], ['kotoba', '言葉'], ['bunshou', '文章'], ['monogatari', '物語'],
  ['shizuka', '静か'], ['hayashi', '林'], ['mori', '森'], ['kaze', '風'], ['machi', '町'], ['ie', '家'],
  ['mizu', '水'], ['hi', '火'], ['kin', '金'], ['tsuchi', '土'],
];

/** Partial syllable and jamo steps, then the Hangul word the input method commits. */
const HANGUL: readonly { readonly preedit: readonly string[]; readonly commit: string }[] = [
  { preedit: ['ㅎ', '하', '한', '한ㄱ', '한그'], commit: '한글' },
  { preedit: ['ㅅ', '서', '서우'], commit: '서울' },
  { preedit: ['ㅎ', '하', '한', '한ㄱ'], commit: '한국' },
  { preedit: ['ㅅ', '사'], commit: '사랑' },
  { preedit: ['ㅊ', '치', '친', '친ㄱ'], commit: '친구' },
  { preedit: ['ㅎ', '하', '학', '학ㄱ'], commit: '학교' },
  { preedit: ['ㅎ', '하', '학', '학ㅅ'], commit: '학생' },
  { preedit: ['ㅅ', '서', '선', '선ㅅ'], commit: '선생님' },
  { preedit: ['ㅂ', '바'], commit: '바다' },
  { preedit: ['ㅎ', '하', '하ㄴ'], commit: '하늘' },
  { preedit: ['ㅂ', '벼', '별', '별ㅂ'], commit: '별빛' },
  { preedit: ['ㅂ', '보', '봄', '봄ㄴ'], commit: '봄날' },
  { preedit: ['ㅊ', '채', '책', '책ㅂ'], commit: '책방' },
  { preedit: ['ㅇ', '이', '이야'], commit: '이야기' },
  { preedit: ['ㅁ', '무', '문', '문ㅈ'], commit: '문장' },
  { preedit: ['ㅅ', '소'], commit: '소설' },
  { preedit: ['ㅈ', '자', '작', '작ㄱ'], commit: '작가' },
  { preedit: ['ㄷ', '도', '독', '독ㅈ'], commit: '독자' },
  { preedit: ['ㅅ', '시', '시ㄱ'], commit: '시간' },
  { preedit: ['ㅁ', '마', '마ㅇ'], commit: '마음' },
  { preedit: ['ㄲ', '꾸'], commit: '꿈' },
  { preedit: ['ㄱ', '기'], commit: '길' },
  { preedit: ['ㅅ', '사'], commit: '산' },
  { preedit: ['ㄱ', '가'], commit: '강' },
  { preedit: ['ㄲ', '꼬'], commit: '꽃' },
  { preedit: ['ㄴ', '나', '나ㅁ'], commit: '나무' },
  { preedit: ['ㅅ'], commit: '새' },
  { preedit: ['ㅂ', '벼'], commit: '별' },
  { preedit: ['ㄷ', '다'], commit: '달' },
  { preedit: ['ㅎ', '해', '햇', '햇ㅅ'], commit: '햇살' },
  { preedit: ['ㅇ', '아', '아ㅊ'], commit: '아침' },
  { preedit: ['ㅈ', '저', '저ㄴ'], commit: '저녁' },
];

/** Prefixes of a reading at growing lengths: how a pinyin or romaji input method shows a candidate while it is typed. */
function prefixes(reading: string): readonly string[] {
  const length = reading.length;
  const cuts = [...new Set([1, Math.ceil(length / 3), Math.ceil((2 * length) / 3), length])]
    .filter((cut) => cut >= 1 && cut <= length)
    .sort((a, b) => a - b);
  return cuts.map((cut) => reading.slice(0, cut));
}

const LANGUAGES: readonly ImeLanguage[] = ['pinyin', 'kana', 'hangul'];

/** The number of distinct words each language's table holds; the corpus must commit every one of them. */
export const WORD_TABLE_SIZES: Readonly<Record<ImeLanguage, number>> = {
  pinyin: PINYIN.length,
  kana: KANA.length,
  hangul: HANGUL.length,
};

function build(): readonly CompositionScript[] {
  const scripts: CompositionScript[] = [];
  for (let id = 0; id < TOTAL_COMPOSITIONS; id += 1) {
    const language = LANGUAGES[id % LANGUAGES.length] ?? 'pinyin';
    const surface = IME_SURFACES[Math.floor(id / LANGUAGES.length) % IME_SURFACES.length] ?? 'paragraph';
    // The script's ordinal in its own language, used directly as the word index: each language has more scripts than its table
    // has words (167, 167 and 166 against 40, 40 and 32), so a direct index reaches every word and stays deterministic.
    const word = Math.floor(id / LANGUAGES.length);
    if (language === 'hangul') {
      const entry = HANGUL[word % HANGUL.length] ?? HANGUL[0]!;
      scripts.push({ id, language, surface, preedit: entry.preedit, commit: entry.commit });
    } else {
      const table = language === 'pinyin' ? PINYIN : KANA;
      const pair = table[word % table.length] ?? table[0]!;
      scripts.push({ id, language, surface, preedit: prefixes(pair[0]), commit: pair[1] });
    }
  }
  return scripts;
}

export const COMPOSITION_SCRIPTS: readonly CompositionScript[] = build();

/** The scripts one editor surface carries. */
export function scriptsFor(surface: ImeSurface): readonly CompositionScript[] {
  return COMPOSITION_SCRIPTS.filter((script) => script.surface === surface);
}

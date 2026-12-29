/**
 * The words the exporter writes into a document, in the project's language (i18n.md §7.1). They are content, not
 * interface: they follow `project.language`, never the interface language, and a recipe can override the contents heading.
 * Screenplay continuation marks stay `(MORE)` and `(CONT'D)`, and the coherence report follows the interface language.
 *
 * A word here is written only where the writer wrote none: the heading of a folder the writer left untitled, the title of an
 * empty scene, the file name of a book with no title. A title the writer typed is never replaced.
 */

/** The words the front and back matter pages print (exporter.md §2, Front and back matter). */
export interface MatterWords {
  readonly abstract: string;
  readonly listOfFigures: string;
  readonly listOfTables: string;
  readonly abbreviations: string;
  readonly appendix: string;
  readonly declaration: string;
  readonly signature: string;
}

export interface Boilerplate {
  /** The heading of the contents list: the DOCX field and heading, the EPUB navigation, the Markdown list, and the `toc` landmark. */
  readonly contents: string;
  /** A chapter heading for a folder the writer left untitled, with `{number}` where the language puts it: "Chapter 1", "1章". */
  readonly chapter: string;
  /** A title the writer left empty: a scene's, or the project's in a file name ("Untitled", "Ohne Titel", "無題"). */
  readonly untitled: string;
  /** The hidden landmarks navigation's heading. */
  readonly landmarks: string;
  /** The `bodymatter` landmark's label: where the text begins. */
  readonly beginReading: string;
  /** The `cover` landmark's label. */
  readonly cover: string;
  /** The heading of a notes section: plain text's `NOTES` line and the EPUB endnotes file's title. */
  readonly notes: string;
  /** The heading a compile writes over the bibliography its citations produce (csl.md §14). */
  readonly bibliography: string;
  /** The word a labelled figure is numbered under (`Figure 3`) and the identifier its DOCX SEQ field carries. */
  readonly figure: string;
  /** The word a labelled table is numbered under (`Table 2`) and the identifier its DOCX SEQ field carries. */
  readonly table: string;
  /** The word a labelled clause heading's reference reads (`Clause 14.2`). */
  readonly clause: string;
  /** The word a labelled section heading's reference reads (`Section 14.2`). */
  readonly section: string;
  /** The heading over the list of figures a compile appends. */
  readonly listOfFigures: string;
  /** The heading over the list of tables a compile appends. */
  readonly listOfTables: string;
  /** The front and back matter words, in the project's language (exporter.md §2). */
  readonly matter?: MatterWords;
}

const MATTER: Readonly<Record<'en' | 'de', MatterWords>> = {
  en: {
    abstract: 'Abstract',
    listOfFigures: 'List of Figures',
    listOfTables: 'List of Tables',
    abbreviations: 'Abbreviations',
    appendix: 'Appendix',
    declaration: 'Declaration',
    signature: 'Signature',
  },
  de: {
    abstract: 'Zusammenfassung',
    listOfFigures: 'Abbildungsverzeichnis',
    listOfTables: 'Tabellenverzeichnis',
    abbreviations: 'Abkürzungsverzeichnis',
    appendix: 'Anhang',
    declaration: 'Eigenständigkeitserklärung',
    signature: 'Unterschrift',
  },
};

/** The front and back matter words for a project language; a language without a row reads English. */
export function matterWordsFor(language: string | undefined): MatterWords {
  return keyOf(language ?? 'en') === 'de' ? MATTER.de : MATTER.en;
}

const ENGLISH: Boilerplate = {
  contents: 'Contents',
  chapter: 'Chapter {number}',
  untitled: 'Untitled',
  landmarks: 'Landmarks',
  beginReading: 'Begin Reading',
  cover: 'Cover',
  notes: 'Notes',
  bibliography: 'Bibliography',
  figure: 'Figure',
  table: 'Table',
  clause: 'Clause',
  section: 'Section',
  listOfFigures: 'List of Figures',
  listOfTables: 'List of Tables',
};

/**
 * By language subtag, or by subtag and script where the script changes the word (`zh-Hant`). Anything absent reads as English.
 * `untitled` repeats the word `default-title.ts` writes into a new document; `boilerplate.test.ts` holds the two together.
 */
const TABLE: Readonly<Record<string, Boilerplate>> = {
  en: ENGLISH,
  de: {
    contents: 'Inhalt',
    chapter: 'Kapitel {number}',
    untitled: 'Ohne Titel',
    landmarks: 'Orientierungspunkte',
    beginReading: 'Textbeginn',
    cover: 'Umschlag',
    notes: 'Anmerkungen',
    bibliography: 'Literaturverzeichnis',
    figure: 'Abbildung',
    table: 'Tabelle',
    clause: 'Klausel',
    section: 'Abschnitt',
    listOfFigures: 'Abbildungsverzeichnis',
    listOfTables: 'Tabellenverzeichnis',
  },
  fr: {
    contents: 'Table des matières',
    chapter: 'Chapitre {number}',
    untitled: 'Sans titre',
    landmarks: 'Repères',
    beginReading: 'Commencer la lecture',
    cover: 'Couverture',
    notes: 'Notes',
    bibliography: 'Bibliographie',
    figure: 'Figure',
    table: 'Tableau',
    clause: 'Clause',
    section: 'Section',
    listOfFigures: 'Table des figures',
    listOfTables: 'Liste des tableaux',
  },
  es: {
    contents: 'Contenido',
    chapter: 'Capítulo {number}',
    untitled: 'Sin título',
    landmarks: 'Puntos de referencia',
    beginReading: 'Empezar a leer',
    cover: 'Portada',
    notes: 'Notas',
    bibliography: 'Bibliografía',
    figure: 'Figura',
    table: 'Tabla',
    clause: 'Cláusula',
    section: 'Sección',
    listOfFigures: 'Índice de figuras',
    listOfTables: 'Índice de tablas',
  },
  it: {
    contents: 'Indice',
    chapter: 'Capitolo {number}',
    untitled: 'Senza titolo',
    landmarks: 'Punti di riferimento',
    beginReading: 'Inizia a leggere',
    cover: 'Copertina',
    notes: 'Note',
    bibliography: 'Bibliografia',
    figure: 'Figura',
    table: 'Tabella',
    clause: 'Clausola',
    section: 'Sezione',
    listOfFigures: 'Elenco delle figure',
    listOfTables: 'Elenco delle tabelle',
  },
  pt: {
    contents: 'Conteúdo',
    chapter: 'Capítulo {number}',
    untitled: 'Sem título',
    landmarks: 'Pontos de referência',
    beginReading: 'Começar a ler',
    cover: 'Capa',
    notes: 'Notas',
    bibliography: 'Bibliografia',
    figure: 'Figura',
    table: 'Tabela',
    clause: 'Cláusula',
    section: 'Seção',
    listOfFigures: 'Lista de figuras',
    listOfTables: 'Lista de tabelas',
  },
  nl: {
    contents: 'Inhoud',
    chapter: 'Hoofdstuk {number}',
    untitled: 'Zonder titel',
    landmarks: 'Oriëntatiepunten',
    beginReading: 'Begin met lezen',
    cover: 'Omslag',
    notes: 'Notities',
    bibliography: 'Bibliografie',
    figure: 'Figuur',
    table: 'Tabel',
    clause: 'Clausule',
    section: 'Sectie',
    listOfFigures: 'Lijst van figuren',
    listOfTables: 'Lijst van tabellen',
  },
  sv: {
    contents: 'Innehåll',
    chapter: 'Kapitel {number}',
    untitled: 'Utan titel',
    landmarks: 'Hållpunkter',
    beginReading: 'Börja läsa',
    cover: 'Omslag',
    notes: 'Noter',
    bibliography: 'Litteraturförteckning',
    figure: 'Figur',
    table: 'Tabell',
    clause: 'Klausul',
    section: 'Avsnitt',
    listOfFigures: 'Figurförteckning',
    listOfTables: 'Tabellförteckning',
  },
  pl: {
    contents: 'Spis treści',
    chapter: 'Rozdział {number}',
    untitled: 'Bez tytułu',
    landmarks: 'Punkty orientacyjne',
    beginReading: 'Zacznij czytać',
    cover: 'Okładka',
    notes: 'Przypisy',
    bibliography: 'Bibliografia',
    figure: 'Rysunek',
    table: 'Tabela',
    clause: 'Klauzula',
    section: 'Sekcja',
    listOfFigures: 'Spis rysunków',
    listOfTables: 'Spis tabel',
  },
  cs: {
    contents: 'Obsah',
    chapter: 'Kapitola {number}',
    untitled: 'Bez názvu',
    landmarks: 'Orientační body',
    beginReading: 'Začít číst',
    cover: 'Obálka',
    notes: 'Poznámky',
    bibliography: 'Bibliografie',
    figure: 'Obrázek',
    table: 'Tabulka',
    clause: 'Klauzule',
    section: 'Oddíl',
    listOfFigures: 'Seznam obrázků',
    listOfTables: 'Seznam tabulek',
  },
  tr: {
    contents: 'İçindekiler',
    chapter: 'Bölüm {number}',
    untitled: 'Başlıksız',
    landmarks: 'Yer imleri',
    beginReading: 'Okumaya başla',
    cover: 'Kapak',
    notes: 'Notlar',
    bibliography: 'Kaynakça',
    figure: 'Şekil',
    table: 'Tablo',
    clause: 'Madde',
    section: 'Bölüm',
    listOfFigures: 'Şekil Listesi',
    listOfTables: 'Tablo Listesi',
  },
  ru: {
    contents: 'Содержание',
    chapter: 'Глава {number}',
    untitled: 'Без названия',
    landmarks: 'Ориентиры',
    beginReading: 'Начать чтение',
    cover: 'Обложка',
    notes: 'Примечания',
    bibliography: 'Список литературы',
    figure: 'Рисунок',
    table: 'Таблица',
    clause: 'Пункт',
    section: 'Раздел',
    listOfFigures: 'Список иллюстраций',
    listOfTables: 'Список таблиц',
  },
  uk: {
    contents: 'Зміст',
    chapter: 'Розділ {number}',
    untitled: 'Без назви',
    landmarks: 'Орієнтири',
    beginReading: 'Почати читання',
    cover: 'Обкладинка',
    notes: 'Примітки',
    bibliography: 'Список літератури',
    figure: 'Рисунок',
    table: 'Таблиця',
    clause: 'Пункт',
    section: 'Розділ',
    listOfFigures: 'Список ілюстрацій',
    listOfTables: 'Список таблиць',
  },
  ja: {
    contents: '目次',
    chapter: '{number}章',
    untitled: '無題',
    landmarks: 'ランドマーク',
    beginReading: '本文へ',
    cover: '表紙',
    notes: '脚注',
    bibliography: '参考文献',
    figure: '図',
    table: '表',
    clause: '条',
    section: '節',
    listOfFigures: '図一覧',
    listOfTables: '表一覧',
  },
  ko: {
    contents: '목차',
    chapter: '{number}장',
    untitled: '제목 없음',
    landmarks: '랜드마크',
    beginReading: '본문으로',
    cover: '표지',
    notes: '각주',
    bibliography: '참고 문헌',
    figure: '그림',
    table: '표',
    clause: '조항',
    section: '절',
    listOfFigures: '그림 목록',
    listOfTables: '표 목록',
  },
  zh: {
    contents: '目录',
    chapter: '第{number}章',
    untitled: '无题',
    landmarks: '地标',
    beginReading: '开始阅读',
    cover: '封面',
    notes: '注释',
    bibliography: '参考文献',
    figure: '图',
    table: '表',
    clause: '条',
    section: '节',
    listOfFigures: '图目录',
    listOfTables: '表目录',
  },
  'zh-hant': {
    contents: '目錄',
    chapter: '第{number}章',
    untitled: '無題',
    landmarks: '地標',
    beginReading: '開始閱讀',
    cover: '封面',
    notes: '註釋',
    bibliography: '參考文獻',
    figure: '圖',
    table: '表',
    clause: '條',
    section: '節',
    listOfFigures: '圖目錄',
    listOfTables: '表目錄',
  },
  ar: {
    contents: 'المحتويات',
    chapter: 'الفصل {number}',
    untitled: 'بلا عنوان',
    landmarks: 'معالم',
    beginReading: 'ابدأ القراءة',
    cover: 'الغلاف',
    notes: 'حواش',
    bibliography: 'المراجع',
    figure: 'شكل',
    table: 'جدول',
    clause: 'بند',
    section: 'قسم',
    listOfFigures: 'قائمة الأشكال',
    listOfTables: 'قائمة الجداول',
  },
  he: {
    contents: 'תוכן עניינים',
    chapter: 'פרק {number}',
    untitled: 'ללא כותרת',
    landmarks: 'ציוני דרך',
    beginReading: 'התחל לקרוא',
    cover: 'כריכה',
    notes: 'הערות שוליים',
    bibliography: 'ביבליוגרפיה',
    figure: 'איור',
    table: 'טבלה',
    clause: 'סעיף',
    section: 'פרק',
    listOfFigures: 'רשימת איורים',
    listOfTables: 'רשימת טבלאות',
  },
  hi: {
    contents: 'विषय-सूची',
    chapter: 'अध्याय {number}',
    untitled: 'बिना शीर्षक',
    landmarks: 'लैंडमार्क',
    beginReading: 'पढ़ना शुरू करें',
    cover: 'आवरण',
    notes: 'टिप्पणियाँ',
    bibliography: 'ग्रंथ-सूची',
    figure: 'चित्र',
    table: 'तालिका',
    clause: 'खंड',
    section: 'अनुभाग',
    listOfFigures: 'चित्र सूची',
    listOfTables: 'तालिका सूची',
  },
};

const TRADITIONAL_REGIONS: ReadonlySet<string> = new Set(['tw', 'hk', 'mo']);

/** The table's key for a BCP 47 tag: `zh-Hant` for Traditional Chinese by script or by region, else the language subtag. */
function keyOf(tag: string): string {
  const parts = tag.trim().toLowerCase().split(/[-_]/);
  const [language = '', ...rest] = parts;
  if (language === 'zh' && (rest.includes('hant') || rest.some((part) => TRADITIONAL_REGIONS.has(part)))) return 'zh-hant';
  return language;
}

/** The boilerplate for a project language, with a recipe's own contents heading over it. A blank override is no override. */
export function boilerplateFor(language: string | undefined, overrides?: { readonly contents?: string }): Boilerplate {
  const base = TABLE[keyOf(language ?? 'en')] ?? ENGLISH;
  const matter = matterWordsFor(language);
  const contents = overrides?.contents?.trim() ?? '';
  return contents === '' ? { ...base, matter } : { ...base, matter, contents };
}

/** The heading a bibliography is written under, in the project language (csl.md §14). */
export function bibliographyHeading(boilerplate: Boilerplate): string {
  return boilerplate.bibliography;
}

/** A chapter heading for a folder with no title, from the language's pattern: "Kapitel 3", "第3章". */
export function generatedChapterHeading(boilerplate: Boilerplate, number: number): string {
  return boilerplate.chapter.replace('{number}', String(number));
}

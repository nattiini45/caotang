/** The contact sheet's page sizes and layout constants — [storyboard.md](../../../docs/architecture/storyboard.md) §6. */

/** Page sizes in points: A4 and US Letter. */
export const PAGE_SIZES = {
  A4: { width: 595.28, height: 841.89 },
  Letter: { width: 612, height: 792 },
} as const;

export type PageSize = keyof typeof PAGE_SIZES;

/** The layout constants. Exported so a test, or a later layout, reads the numbers the plan was built from. */
export const SHEET_LAYOUT = {
  margin: 36,
  headerHeight: 36,
  gutter: 12,
  columns: 3,
  /** Image height over width: 16:9 landscape cards, the shape a storyboard frame has. */
  imageAspect: 9 / 16,
  /** Text lines of action each card shows. The spec's "action line" is one line; two lines keep a useful excerpt. */
  actionLines: 2,
  /**
   * Text lines of the spec row each card shows. The row is the shot editor's words, about a third longer than the tokens, so it takes
   * two lines at {@link specFontSize}; the longest all-set row fits them on A4 and Letter.
   */
  specLines: 2,
  gap: 4,
  /** The space above the spec row and below the action. Smaller than {@link gap} so the second spec line leaves 15 cards on A4. */
  textGap: 3,
  lineHeight: 10,
  specLineHeight: 8.5,
  chipFontSize: 8,
  specFontSize: 7,
  actionFontSize: 8,
  headerFontSize: 11,
  /** The header's second line: the shot count and the animatic total. */
  summaryFontSize: 8,
  charWidthEm: 0.55,
  /** The width of a wide (East Asian) character, in em: the advance the PDF's CJK font gives it. */
  wideCharWidthEm: 1,
  /** The width of an emoji, however many code points it has, in em: the PDF's emoji font (Noto Emoji) draws it 2600/2048 em across. */
  emojiWidthEm: 1.3,
  /** The average advance of a letter of Noto Sans Arabic, and of Noto Sans Hebrew, in em. A mark of either adds none. */
  arabicCharWidthEm: 0.5,
  hebrewCharWidthEm: 0.55,
  /** The average advance of a consonant of Noto Sans Devanagari, in em. A combining mark of a Brahmic script adds none. */
  devanagariCharWidthEm: 0.63,
  chipHeight: 12,
} as const;

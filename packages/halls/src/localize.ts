import type { HallDefinition, Localized, Starter } from './model.js';

export interface LocalizedText {
  readonly text: string;
  /** The language the text is in: the project's, or `en` when the definition has no text in it. */
  readonly language: string;
  readonly fellBack: boolean;
}

/**
 * Hall content follows the project language (halls.md §4.2), matched by its primary subtag, and falls back to `en` once; the caller
 * says so in the preview rather than showing a half-translated skeleton silently.
 */
export function localize(text: Localized, projectLanguage: string): LocalizedText {
  const language = projectLanguage.toLowerCase().split('-')[0] ?? 'en';
  const own = text[language];
  if (own !== undefined) return { text: own, language, fellBack: false };
  return { text: text['en'] as string, language: 'en', fellBack: language !== 'en' };
}

/** A starter by id; no id is the hall's first starter, its default. */
export function starterOf(hall: HallDefinition, starterId?: string): Starter | undefined {
  if (starterId === undefined) return hall.starters[0];
  return hall.starters.find((s) => s.id === starterId);
}

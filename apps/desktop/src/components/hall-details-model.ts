/**
 * The hall card's words ([halls.md §5.2](../../../docs/architecture/halls.md)): a hall's own name in the project's language. Pure, so the card
 * and its test agree about a name without a browser.
 */

import type { HallDefinition } from '@caotang/halls';

/**
 * A hall's name in the writer's language, falling back to English once and then to its id: the same order `localize` gives content, so a
 * definition that is missing a language still names itself rather than showing an id to a writer.
 */
export function hallTitleOf(hall: Pick<HallDefinition, 'id' | 'titles'> | string, language: string): string {
  if (typeof hall === 'string') return hall;
  const primary = language.split('-')[0] ?? 'en';
  return hall.titles[primary]?.name ?? hall.titles['en']?.name ?? hall.id;
}

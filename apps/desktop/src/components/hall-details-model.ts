/**
 * The hall card's words ([halls.md §5.2](../../../docs/architecture/halls.md)): a hall's own name in the project's language. Pure, so the card
 * and its test agree about a name without a browser.
 */

import { isHookOrigin } from '@caotang/bus';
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

/**
 * The hall a hook's `origin` names (`hall:study@1` → `study`), or undefined for a hook the writer made or a tag this build cannot read.
 * The bus's own `isHookOrigin` decides what a valid tag looks like, so the card and the loader agree.
 */
export function hallOfHookOrigin(origin: string | undefined): string | undefined {
  if (!isHookOrigin(origin)) return undefined;
  return origin.slice('hall:'.length, origin.lastIndexOf('@'));
}

/**
 * The hooks to offer for removal, one at a time, in Project details ([halls.md §2, §5.2](docs/architecture/halls.md)): those another hall
 * tagged with its `origin`, not the project's current hall and never a hook the writer made. Absent a current hall (the hall was removed),
 * every hall-tagged hook is one from a previous hall. Kept by default: this only names them.
 */
export function previousHallHooks<T extends { readonly origin?: string }>(hooks: readonly T[], currentHallId: string | undefined): readonly T[] {
  return hooks.filter((hook) => {
    const hall = hallOfHookOrigin(hook.origin);
    return hall !== undefined && hall !== currentHallId;
  });
}

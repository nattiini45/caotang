/**
 * The names the catalogue runtime, the switcher and the models call for the app's locale decision ([i18n.md §4.1, §3.1](docs/architecture/i18n.md),
 * D3). **`locale.ts` is the single place the app decides** which locale the interface speaks and which formats it; this module only
 * names that decision for its callers.
 *
 * Models that format take a `locale` argument defaulting to {@link formatterLocale}, and components that format inline call
 * it; neither carries a literal `'en-US'`, `'en-GB'` or `undefined`. Nothing here reads `navigator` at module load.
 */

import { formatLocale } from '@caotang/i18n';

import { appFormatLocale, interfaceLocale } from './locale.js';
import { catalogueTags } from './catalogues.js';

/**
 * `uiLocale`: the catalogue the interface renders in (§3.1), the tag that is actually active. `setUiLocaleTag`: records the tag the
 * runtime activated, called by the switcher after `i18n.activate`, never before. `systemLanguages`: the browser's languages.
 */
export { interfaceLocale as uiLocale, setActivatedInterfaceLocale as setUiLocaleTag, systemLanguages } from './locale.js';

/** The interface catalogues this build ships to writers. Pseudo catalogues are dev/test only. */
export const SHIPPED_UI_LOCALES: readonly string[] = catalogueTags(false);

/**
 * The locale every formatter uses (§4.1, D3): the UI language plus the system's region when the languages match, else the
 * language's own default region. With no list this is `locale.ts`'s `appFormatLocale()` (which a unit spec may pin).
 */
export function formatterLocale(languages?: readonly string[]): string {
  return languages === undefined ? appFormatLocale() : formatLocale(interfaceLocale(), languages);
}

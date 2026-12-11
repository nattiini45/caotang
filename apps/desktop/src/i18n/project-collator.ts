/**
 * The collator for a project's writer content ([i18n.md §4.3](docs/architecture/i18n.md), decision D9): `locale.ts`'s `namesCollator`,
 * which sorts the writer's own names by the project language and, for a project that names none, by the interface's locale.
 */
export { namesCollator as projectCollator } from './locale.js';

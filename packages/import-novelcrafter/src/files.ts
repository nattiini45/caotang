/**
 * The names a NovelCrafter export is read by (#292, epic #263): the picture and Markdown extensions, the file that
 * marks a codex folder, and the front-matter keys that name an entry or map to a codex slot rather than a custom field.
 */

export const IMAGE_EXT = /\.(png|jpe?g|gif|svg|webp|bmp|avif|tiff?)$/i;
export const MARKDOWN_EXT = /\.(md|markdown|mdown|mkd|txt)$/i;
export const ENTRY_MD = /(^|\/)entry\.md$/i;
/** Front-matter keys that name the entry or map to a codex slot, rather than a custom field. */
export const KNOWN_ENTRY_KEYS = new Set(['name', 'title', 'aliases', 'tags', 'type', 'category', 'synopsis', 'summary', 'description']);

/** Which members of a Scrivener project the import may need. External media bytes are never read; the binder names them. */

const SCRIVENER_MEDIA = /\.(pdf|png|jpe?g|gif|webp|tiff?|heic|heif|mp3|m4a|wav|ogg|mp4|mov|webm|webarchive)$/i;

/** Whether a project member carries binder, text or metadata content. QuickLook, indexes, binder backups and media bytes stay unread. */
export function scrivenerMemberNeeded(path: string): boolean {
  const clean = path.replaceAll('\\', '/');
  const base = clean.slice(clean.lastIndexOf('/') + 1);
  if (/(^|\/)QuickLook\//i.test(clean)) return false;
  if (base === 'search.indexes' || /^binder\./i.test(base)) return false;
  return !SCRIVENER_MEDIA.test(base);
}

/** A Scrivener zip may be research-heavy. The archive cap is still finite; media members are omitted before the content caps count. */
export const SCRIVENER_ZIP_LIMITS = { maxArchiveBytes: 1024 * 1024 * 1024, maxEntries: 10_000 } as const;

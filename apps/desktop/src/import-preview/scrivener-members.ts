/** Which members of a Scrivener project the import may need. External media bytes are never read; the binder names them. */

/**
 * Whether a project member carries binder, text or metadata content. Scrivener keeps every research file, snapshot, comment
 * sidecar and index inside the project. This version reads the binder project file, each item's own prose/metadata/comment sidecar and its snapshot metadata/text; `writing.history` is kept as a named entry so the report can say it stayed out.
 */
export function scrivenerMemberNeeded(path: string): boolean {
  const clean = path.replaceAll('\\', '/');
  const base = clean.slice(clean.lastIndexOf('/') + 1);
  if (/\.(scrivx|scrivproj)$/i.test(base)) return true;
  if (/(^|\/)Files\/writing\.history(\.xml)?$/i.test(clean)) return true;
  return /(^|\/)Files\/Data\/[^/]+\/(synopsis\.txt|notes\.rtf|content\.rtf|content\.comments)$/i.test(clean)
    || /(^|\/)Files\/Data\/[^/]+\/snapshots\/[^/]+\.(rtf|xml|indexes)$/i.test(clean)
    || /(^|\/)Snapshots\/[^/]+(\.snapshots)?\/[^/]+\.(rtf|xml|indexes)$/i.test(clean);
}

/** A Scrivener zip may be research-heavy. The archive cap is still finite; media members are omitted before the content caps count. */
export const SCRIVENER_ZIP_LIMITS = { maxArchiveBytes: 1024 * 1024 * 1024, maxEntries: 10_000 } as const;

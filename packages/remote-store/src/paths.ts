import { joinPath } from '@caotang/store';

export function parentOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash < 0 ? '' : path.slice(0, slash);
}

/** The directory and every directory above it, outermost first; none for the project root. */
export function dirsOf(dir: string): string[] {
  const dirs: string[] = [];
  let cursor = '';
  for (const segment of dir.split('/').filter(Boolean)) {
    cursor = joinPath(cursor, segment);
    dirs.push(cursor);
  }
  return dirs;
}

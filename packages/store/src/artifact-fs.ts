/**
 * Artifact filesystem port — [project-format.md §1/§4](docs/architecture/project-format.md). The binding may be a real
 * directory, a staged zip or memory; the contract is fixed here: every write is atomic (temp name, then rename), paths are
 * project-root-relative, POSIX-separated and never escape the root, and readers ignore unknown files. There is no plain
 * `write`, so a torn write cannot be expressed.
 */

export class ArtifactNotFoundError extends Error {
  constructor(path: string) {
    super(`artifact path not found: ${path}`);
    this.name = 'ArtifactNotFoundError';
  }
}

export interface ArtifactFs {
  /** UTF-8 text read. Throws {@link ArtifactNotFoundError} when absent. */
  read(path: string): Promise<string>;
  /** Atomic write: a temp name in the same directory, then a rename over the target (§4). */
  writeAtomic(path: string, contents: string): Promise<void>;
  /** File basenames directly inside `dir` (not recursive, not directories). */
  listFiles(dir: string): Promise<string[]>;
  /** Directory basenames directly inside `dir` (not recursive, not files). */
  listDirs(dir: string): Promise<string[]>;
  exists(path: string): Promise<boolean>;
  ensureDir(dir: string): Promise<void>;
  /** Removes a file, text or binary. No-op when absent; refuses to remove directories. */
  remove(path: string): Promise<void>;
  /** Binary read. Throws {@link ArtifactNotFoundError} when absent. A text file reads back as its UTF-8 bytes. */
  readBytes(path: string): Promise<Uint8Array>;
  /** Atomic binary write, with the same contract as {@link writeAtomic}. */
  writeBytesAtomic(path: string, bytes: Uint8Array): Promise<void>;
}

export function joinPath(dir: string, name: string): string {
  if (dir === '' || dir === '.') return name;
  // A scan, not `/\/+$/`, which is quadratic on a long run of slashes.
  let end = dir.length;
  while (end > 0 && dir.charCodeAt(end - 1) === 47) end--;
  return `${dir.slice(0, end)}/${name}`;
}

/** Reject absolute paths and `..` escapes — a project root is the whole world. */
export function assertContained(path: string): void {
  if (path === '') return;
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path)) {
    throw new Error(`artifact path must be project-relative: ${path}`);
  }
  if (path.split('/').some((segment) => segment === '..')) {
    throw new Error(`artifact path must not escape the project root: ${path}`);
  }
}

/** In-memory artifact filesystem: the binding for tests, headless tools and §4's "assemble the full folder in memory" step. */
export class MemoryArtifactFs implements ArtifactFs {
  /** A text file is a string and a binary file is its bytes; one namespace, one path. */
  private readonly files = new Map<string, string | Uint8Array>();
  private readonly dirs = new Set<string>(['']);
  private tempCounter = 0;

  /** Path → text for every text file, sorted; binary files are {@link snapshotBytes}'s, so a parser is never handed bytes. */
  snapshot(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const key of [...this.files.keys()].sort()) {
      const value = this.files.get(key);
      if (typeof value === 'string') out[key] = value;
    }
    return out;
  }

  /** Path → bytes for every binary file, sorted. The binary counterpart of {@link snapshot}. */
  snapshotBytes(): Record<string, Uint8Array> {
    const out: Record<string, Uint8Array> = {};
    for (const key of [...this.files.keys()].sort()) {
      const value = this.files.get(key);
      if (value instanceof Uint8Array) out[key] = value.slice();
    }
    return out;
  }

  async read(path: string): Promise<string> {
    assertContained(path);
    const contents = this.files.get(path);
    if (contents === undefined) throw new ArtifactNotFoundError(path);
    // A binary file read as text must be valid UTF-8.
    return typeof contents === 'string' ? contents : new TextDecoder('utf-8', { fatal: true }).decode(contents);
  }

  async readBytes(path: string): Promise<Uint8Array> {
    assertContained(path);
    const contents = this.files.get(path);
    if (contents === undefined) throw new ArtifactNotFoundError(path);
    // A copy either way, so a caller that edits what it read cannot edit the artifact.
    return typeof contents === 'string' ? new TextEncoder().encode(contents) : contents.slice();
  }

  /** Temp name, then unlink-and-link over the target, as a rename does on a real file system. */
  private replace(path: string, contents: () => string | Uint8Array): void {
    assertContained(path);
    this.tempCounter += 1;
    const temp = `${path}.tmp-${this.tempCounter}`;
    this.files.set(temp, contents());
    this.files.delete(path);
    this.files.set(path, contents());
    this.files.delete(temp);
  }

  async writeAtomic(path: string, contents: string): Promise<void> {
    this.replace(path, () => contents);
  }

  async writeBytesAtomic(path: string, bytes: Uint8Array): Promise<void> {
    this.replace(path, () => bytes.slice());
  }

  async listFiles(dir: string): Promise<string[]> {
    return childNames(dir, this.files.keys());
  }

  async listDirs(dir: string): Promise<string[]> {
    const prefix = dir === '' ? '' : `${dir}/`;
    const names = new Set(childNames(dir, this.dirs));
    // A file written without `ensureDir` still has a directory, as it does on a real file system.
    for (const path of this.files.keys()) {
      if (!path.startsWith(prefix)) continue;
      const slash = path.indexOf('/', prefix.length);
      if (slash > prefix.length) names.add(path.slice(prefix.length, slash));
    }
    return [...names].sort();
  }

  async exists(path: string): Promise<boolean> {
    assertContained(path);
    if (this.files.has(path) || this.dirs.has(path)) return true;
    // A directory that holds a file exists, whether or not `ensureDir` was called for it.
    const prefix = `${path}/`;
    for (const key of this.files.keys()) if (key.startsWith(prefix)) return true;
    return false;
  }

  async ensureDir(dir: string): Promise<void> {
    assertContained(dir);
    let cursor = '';
    for (const segment of dir.split('/').filter(Boolean)) {
      cursor = joinPath(cursor, segment);
      this.dirs.add(cursor);
    }
  }

  async remove(path: string): Promise<void> {
    assertContained(path);
    if (this.dirs.has(path)) {
      throw new Error(`refusing to remove a directory through remove(): ${path}`);
    }
    this.files.delete(path);
  }

  /** Test seam: plant a file without going through the atomic write path. */
  putFile(path: string, contents: string): void {
    assertContained(path);
    this.files.set(path, contents);
  }
}

/** The sorted basenames directly inside `dir` among `paths`. */
function childNames(dir: string, paths: Iterable<string>): string[] {
  assertContained(dir);
  const prefix = dir === '' ? '' : `${dir}/`;
  const names = new Set<string>();
  for (const path of paths) {
    if (!path.startsWith(prefix)) continue;
    const rest = path.slice(prefix.length);
    if (rest !== '' && !rest.includes('/')) names.add(rest);
  }
  return [...names].sort();
}

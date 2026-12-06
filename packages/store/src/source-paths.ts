/** The project-relative paths the source shelf owns (sources-and-evidence.md §2.2), shared by the bundle and the folder digest. */

export const SOURCES_FILE_NAME = 'sources.json';
export const SOURCES_DIRECTORY = 'sources';
export const SOURCES_SNAPSHOT_COUNT = 3;

/** A saved source original or reading projection: flat, opaque-id, lower-case extension, with `.text.json` as the one compound suffix. */
const SOURCE_ARTIFACT_PATH = /^sources\/s_[0-9A-HJKMNP-TV-Z]{10}\.(?:text\.json|[a-z0-9]{1,12})$/;

export function isSourceArtifactPath(path: string): boolean {
  return SOURCE_ARTIFACT_PATH.test(path);
}

export function isSourceSnapshotPath(path: string): boolean {
  const match = /^sources\.json\.bak\.(\d+)$/.exec(path);
  if (match === null) return false;
  const generation = Number(match[1]);
  return match[1] === String(generation) && generation >= 1 && generation <= SOURCES_SNAPSHOT_COUNT;
}

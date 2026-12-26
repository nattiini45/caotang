/** The project-relative paths the source shelf owns (sources-and-evidence.md §2.2), shared by the bundle and the folder digest. */

export const SOURCES_FILE_NAME = 'sources.json';
/** The research record's own file beside the manifest (sources-and-evidence.md §2.2). */
export const RESEARCH_FILE_NAME = 'research.json';
export const SOURCES_DIRECTORY = 'sources';

/** A saved source original or reading projection: flat, opaque-id, lower-case extension, with `.text.json` as the one compound suffix. */
const SOURCE_ARTIFACT_PATH = /^sources\/s_[0-9A-HJKMNP-TV-Z]{10}\.(?:text(?:\.[0-9a-f]{64})?\.json|[a-z0-9]{1,12})$/;

export function isSourceArtifactPath(path: string): boolean {
  return SOURCE_ARTIFACT_PATH.test(path);
}

/** A re-extraction projection: the content-named artifact `source.retext` writes (sources-and-evidence.md §5.4). */
const SOURCE_RETEXT_PROJECTION_PATH = /^sources\/s_[0-9A-HJKMNP-TV-Z]{10}\.text\.[0-9a-f]{64}\.json$/;

export function isSourceRetextProjectionPath(path: string): boolean {
  return SOURCE_RETEXT_PROJECTION_PATH.test(path);
}

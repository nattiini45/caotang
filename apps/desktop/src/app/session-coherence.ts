/**
 * The session's findings file and its scans (coherence.md §3, §5–§8): the file the lifecycle attached, where it is saved, what the
 * Findings tab reads about it, and the deterministic scan, on the main thread or in the harness worker.
 *
 * The parts live in `session-coherence/`: `types` (the folder-write error, the port, the scan options and the host the
 * findings read), `findings` (the `SessionFindings` class) and `detector` (the mention counter a scan runs). This module
 * re-exports them as one findings owner.
 */

export { CoherenceFolderError } from './session-coherence/types.js';
export type { CoherencePort, CoherenceStatus, FindingsHost, ScanOptions } from './session-coherence/types.js';
export { SessionFindings } from './session-coherence/findings.js';

/**
 * The run log — agent-harness.md §5.1, "Durable runs and resume".
 *
 * A run is one agent turn. Its log is a list of events appended ahead of the work they describe, so a reload, a crashed renderer or a
 * laptop that slept leaves a record of how far the turn got. The log is advisory, never authority: a resumed turn goes back through
 * the same preflight, gate and bus as any turn, and `planResume` only decides whether resuming is safe to offer and what it would
 * do. Everything it reads from storage is untrusted, so every event is validated here and a row this build does not know is refused.
 *
 * This file holds the pieces that need no model: the event shapes, the port the store implements, an in-memory port, the writer
 * that serialises appends, and the pure `planResume`. `loop.ts` writes the events and rebuilds a turn from them.
 *
 * ## What an event may hold
 *
 * The chat messages the harness built (the writer's own text, the model's replies verbatim with their tool calls and reasoning
 * blocks), the plan a card shows with its drafts and the revisions they were drafted against, and the revisions a step started from
 * and left behind. Never a key, a header or a request body: the profile is an id.
 *
 * ## Where the rest lives
 *
 * The module's files live in `run-log/`: `events.ts` holds the event shapes, `port.ts` the port and session options,
 * `writer.ts` the append writer, `memory.ts` the in-memory port, `validate.ts` the untrusted-row checks, `replay.ts`
 * the fold into `RunReplay` and `resume.ts` `planResume`, `structureDigest` and the interrupted-run summary. This
 * file re-exports the module's public names, so every importer keeps the same path.
 */

export { RUN_LOG_VERSION, type OutsidePrompt, type Revisions, type RunAttachment, type RunEvent, type RunEventDraft, type RunRecord } from './run-log/events.js';
export { NOT_LOGGED_NOTICE, type RunLogOptions, type RunLogPort } from './run-log/port.js';
export { createRunWriter, newRunRecord, type RunWriter, type RunWriterOptions } from './run-log/writer.js';
export { createMemoryRunLog, type MemoryRunLog } from './run-log/memory.js';
export { parseRunEvents } from './run-log/validate.js';
export { type AppliedStep, type PendingStep, type ReplayCard, type RunReplay } from './run-log/replay.js';
export { outcomeOfTurn, planResume, statusOfTurn, structureDigest, summarizeRun, type ResumeVerdict, type ResumeView, type RunSummary } from './run-log/resume.js';

/**
 * Replay — agent-harness.md §8.1: a recorded model call, a recorded turn, or a recorded turn answered by its cassette, run
 * against another destination on a scratch copy of the project.
 *
 * Three modes share one engine and one rule: nothing reaches the writer's project. The scratch copy is `cloneProjectState` of a
 * pre-turn snapshot, so a replay's writes land in a state nobody else holds and the real project's bytes, undo store and activity
 * log gain nothing. Adopting a result is a later, ordinary turn through `submitPlan`, never something this module does.
 *
 * - **call**: one recorded request, its messages sent as they were recorded, to the target profile and model. No tool runs, so
 *   nothing outside the model can change. Tool definitions are not part of a recording (a trace names the tools it declared), so
 *   a call replay sends the messages and the response format and declares no tools; the spec says so.
 * - **turn**: the recording's intent through a fresh session pinned to the target, with the recorded card decisions re-applied
 *   where the new card matches. A card whose tools differ stops the replay for the caller to decide, and no MCP server is ever
 *   wired, so an external step is refused rather than repeated.
 * - **cassette**: the same turn, with the recorded responses answering through the mock provider, so a bug report reproduces
 *   without a key and a real turn becomes a regression test. A request that differs from the recording ends the turn with the
 *   first differing message named, the way a cassette miss does in the eval tooling (cassette.ts).
 *
 * The engine compares what a writer can act on: the steps, their params, the usage of both sides and the replay's own trace. Two
 * drafts' words are the dialog's to diff, because the original text lives in the panel and not in the engine's hands (§8.1).
 *
 * ## Where the rest lives
 *
 * The module's files live in `replay/`: `types.ts` holds the contract and the refusal, `recording.ts` reads a recording
 * back into calls and decisions, `estimate.ts` prices a replay before it runs, `compare.ts` diffs the two sides and
 * sums their usage, `cassette.ts` answers a recording as a mock script, and `engine.ts` runs the three modes on a
 * scratch copy. This file re-exports the module's public names, so every importer keeps the same path.
 */

export { indexTrace, recordedCalls, recordedDecisions } from './replay/recording.js';
export { estimateReplay, type ReplayEstimate, type ReplayEstimateRequest } from './replay/estimate.js';
export { draftDiffs, stepDiffs } from './replay/compare.js';
export { cassetteScripts } from './replay/cassette.js';
export { replay } from './replay/engine.js';
export { ReplayRefusal, type DraftDiff, type RecordedCall, type ReplayMode, type ReplayRefusalCode, type ReplayRequest, type ReplayResult, type ReplaySource, type ReplayStop, type ReplayTarget, type StepDiff, type UsageSummary } from './replay/types.js';

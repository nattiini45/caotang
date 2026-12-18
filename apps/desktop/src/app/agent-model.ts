/**
 * The agent panel's view of a turn, as data (agent-harness §8). The harness emits one ordered stream of events per turn;
 * `reduceTurn` folds each event into the turn's view, so the panel renders a value and two readers of one turn cannot
 * disagree about it. Nothing here touches the DOM, the store or the gateway.
 *
 * The parts live in `agent-model/`: `turn` (the turn shapes, constructors and reducer), `format` (phase, mode, spend and time
 * words), `cards` (progress and delegation views), `drafts` (scene references and the approval barrier) and `cache` (the
 * prompt-cache lines). This module re-exports them as one model.
 */

export { STREAM_TAIL_CHARS, newTurnRecord, newTurnView, reduceTurn } from './agent-model/turn.js';
export type { ContextView, DraftEvent, DraftReviewView, GhostView, LadderView, TurnRecord, TurnView } from './agent-model/turn.js';
export { MODE_HINTS, askBackOptions, elapsedOf, formatClock, formatElapsed, isSettled, phaseLabel, savesAsMacro, spendLine, stepMenuOf } from './agent-model/format.js';
export { delegationViewOf, progressViewOf, proposedByWords } from './agent-model/cards.js';
export type { DelegationCardView, ProgressCardView } from './agent-model/cards.js';
export { documentIdFor, draftCheckOf } from './agent-model/drafts.js';
export type { DraftCheck, DraftedStep, SceneRef } from './agent-model/drafts.js';
export { promptCacheLines } from './agent-model/cache.js';

/**
 * The closed registry of deterministic checks — [coherence.md §5.4](../../../../docs/architecture/coherence.md).
 * Adding a check is a spec change with fixtures, never a runtime plugin.
 */

import { cueFactsOfScenes } from '../cues.js';
import { DETERMINISTIC_CHECK_IDS, type DeterministicCheckId } from '../model.js';

import type { CheckInput, CheckOutput, DraftFinding, UnresolvedPosition } from './common.js';
import { checkAliasCollisions, checkNeverMentioned } from './codex.js';
import { checkPovCoverage, checkPresenceExpected } from './presence.js';
import { checkGap, checkOrderDrift, checkOverlap, checkRelation, checkWindow } from './timeline.js';
import { checkCueCollision, checkCueConsistency, checkShotCoverage } from './script.js';
import { checkBranch } from './branch.js';
import { checkUnresolvedThread } from './plot.js';
import { checkKnowledgeLeak } from './knowledge.js';
import { checkSpeakerParity } from './medium.js';
import { checkComicCoverage, checkComicLint } from './comic.js';
import { checkAvRuntimeOverrun, checkAvSpeakerUnknown, checkAvUntimedSegment } from './av.js';
import { checkCitationPinpointMissing, checkCitationQuoteMismatch, checkCitationUncited, checkCitationUnregistered } from './citations.js';
import { checkUnresolvedReference } from './reference.js';
import {
  checkTermCapitalisation,
  checkTermDefinedNotUsed,
  checkTermDefinedTwice,
  checkTermUsedBeforeDefinition,
  checkTermUsedNotDefined,
} from './terms.js';
import { checkPlaceholders } from './placeholders.js';

export type { CheckInput, CheckOutput, DialogueFacts, DialogueSpeaker, DraftFinding, UnresolvedPosition } from './common.js';
export { groupKey, pairKey, termsOf, resolveEntry, modeOf } from './common.js';

export const DETERMINISTIC_CHECKS: Readonly<Record<DeterministicCheckId, (input: CheckInput) => CheckOutput>> = {
  'codex.alias-collisions': checkAliasCollisions,
  'codex.never-mentioned': checkNeverMentioned,
  'timeline.order-drift': checkOrderDrift,
  'timeline.relation': checkRelation,
  'timeline.window': checkWindow,
  'timeline.overlap': checkOverlap,
  'pov.coverage': checkPovCoverage,
  'presence.expected': checkPresenceExpected,
  'script.cue-collision': checkCueCollision,
  'script.cue-consistency': checkCueConsistency,
  'script.shot-coverage': checkShotCoverage,
  'branch.loose-end': checkBranch('branch.loose-end'),
  'branch.dead-end': checkBranch('branch.dead-end'),
  'dialogue.speaker-unknown': checkBranch('dialogue.speaker-unknown'),
  'timeline.gap': checkGap,
  'plot.unresolved-thread': checkUnresolvedThread,
  'knowledge.leak': checkKnowledgeLeak,
  'medium.speaker-parity': checkSpeakerParity,
  'comic.balloon-density': checkComicLint('comic.balloon-density'),
  'comic.em-dash': checkComicLint('comic.em-dash'),
  'comic.caps-policy': checkComicLint('comic.caps-policy'),
  'comic.balloon-coverage': checkComicCoverage,
  'av.untimed-segment': checkAvUntimedSegment,
  'av.speaker-unknown': checkAvSpeakerUnknown,
  'av.runtime-overrun': checkAvRuntimeOverrun,
  'reference.unresolved': checkUnresolvedReference,
  'term.used-not-defined': checkTermUsedNotDefined,
  'term.defined-not-used': checkTermDefinedNotUsed,
  'term.defined-twice': checkTermDefinedTwice,
  'term.capitalisation': checkTermCapitalisation,
  'term.used-before-definition': checkTermUsedBeforeDefinition,
  'draft.placeholders': checkPlaceholders,
  'citation.unregistered': checkCitationUnregistered,
  'citation.uncited': checkCitationUncited,
  'citation.quote-mismatch': checkCitationQuoteMismatch,
  'citation.pinpoint-missing': checkCitationPinpointMissing,
};

/**
 * Runs the named checks, in registry order, so the same selection always yields
 * the same draft order. An unknown id is a caller bug and throws.
 *
 * The script checks read the same screenplay bodies, so a run that asks for one of them parses each body once and
 * shares the read between them.
 */
export function runChecks(input: CheckInput, ids: readonly DeterministicCheckId[]): CheckOutput {
  const wanted = new Set<string>(ids);
  for (const id of wanted) {
    if (!(DETERMINISTIC_CHECK_IDS as readonly string[]).includes(id)) {
      throw new Error(`unknown deterministic check "${id}"`);
    }
  }
  const shared: CheckInput =
    input.cueFacts === undefined && ids.some((id) => id.startsWith('script.'))
      ? { ...input, cueFacts: cueFactsOfScenes(input.scenes) }
      : input;
  const drafts: DraftFinding[] = [];
  const notes: string[] = [];
  const inconclusiveEntryIds: string[] = [];
  const unresolvedPositions: UnresolvedPosition[] = [];
  for (const id of DETERMINISTIC_CHECK_IDS) {
    if (!wanted.has(id)) continue;
    const output = DETERMINISTIC_CHECKS[id](shared);
    // Appended one by one: a check with many drafts (a high-cardinality citation scan) would overflow the call stack with a spread.
    for (const draft of output.drafts) drafts.push(draft);
    // Two timeline checks count the same unscheduled scenes; a note a run already holds is not said twice.
    for (const note of output.notes) if (!notes.includes(note)) notes.push(note);
    for (const entryId of output.inconclusiveEntryIds ?? []) if (!inconclusiveEntryIds.includes(entryId)) inconclusiveEntryIds.push(entryId);
    for (const position of output.unresolvedPositions ?? []) unresolvedPositions.push(position);
  }
  return {
    drafts,
    notes,
    ...(inconclusiveEntryIds.length === 0 ? {} : { inconclusiveEntryIds }),
    ...(unresolvedPositions.length === 0 ? {} : { unresolvedPositions }),
  };
}

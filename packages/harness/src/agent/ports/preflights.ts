/**
 * The state checks of the port tools, by name, and the draft placement and mode rule they share: run in a call after
 * the gate and in a plan's preflight, so a plan's preflight refuses exactly what its apply would refuse.
 */

import { err, ok, type CommandError, type Result } from '@caotang/bus';
import { dialogueDraftTool } from '@caotang/dialogue';
import { resolveAnchor, type TextAnchor } from '@caotang/editor';
import { getBody, getRevision, type ProjectState } from '@caotang/store';
import { DERIVE_FOLDER_SUFFIX, deriveShotsTool, type DerivePlan } from '@caotang/storyboard';

import { refusal } from '../../errors.js';
import { wordsOf } from '../drafting.js';
import { parseDeriveReply } from '../storyboard-model.js';
import type { CallParams, PortToolName } from '../../types.js';
import { docOf, modeOf } from './common.js';

/**
 * The mode rule of a draft, against the body it would land in (agent-harness §3): a draft replaces an empty body only, and a
 * body with text is refused with what the writer can do instead. One check serves the call (`sceneDraftPort`), a plan's
 * preflight (runtime.ts `prepareCall`) and the draft itself (loop.ts `draftStep`), so none of the three can disagree.
 */
export function draftModeRefusal(mode: string, body: string): CommandError | undefined {
  if (mode !== 'draft' || body.trim() === '') return undefined;
  return refusal('invalid-params', `mode draft needs an empty document, and this one already has ${wordsOf(body)} words, so nothing was written`, {
    correctiveHint: 'set mode to continue to add to the end, or select a passage to rewrite it',
    target: 'params.mode',
  });
}

/**
 * The state check of a `scene.draft` step: the mode rule against the document the step names. The rule depends on the body,
 * so a card made from the step's params alone would approve a step the apply refuses. A document that does not resolve is
 * named here, at preflight, so a plan card cannot promise a step the apply would refuse on its way out (bus-05-agent).
 */
export function sceneDraftPreflight(params: CallParams, state: ProjectState): CommandError | undefined {
  const node = docOf(state, params);
  if (!node.ok) return node.error;
  const mode = modeOf(params);
  return draftModeRefusal(mode, getBody(state, node.value.id));
}

/**
 * The state check of a `scene.apply` call: the mode rule of its draft, and for a rewrite the anchor, resolved against the body as it
 * stands. The reply is the host's, so the placement is the only part of the draft this can check before the writer is asked.
 */
export function sceneApplyPreflight(params: CallParams, state: ProjectState): CommandError | undefined {
  const refused = sceneDraftPreflight(params, state);
  if (refused !== undefined) return refused;
  const node = docOf(state, params);
  if (!node.ok) return node.error;
  const mode = modeOf(params);
  const placed = placement(mode, getBody(state, node.value.id), '', getRevision(state, node.value.id), params['selection'] as TextAnchor | undefined);
  return placed.ok ? undefined : placed.error;
}

/** The state check of a `dialogue.apply` call: the dialogue module's own check of the Ink against the container, as `dialogue.draft` runs it. */
export function dialogueApplyPreflight(params: CallParams, state: ProjectState): CommandError | undefined {
  const checked = dialogueDraftTool({ doc: params['doc'], fromBeats: params['fromBeats'] }, { state, proposal: { ink: String(params['ink'] ?? '').trim() } });
  return checked.ok ? undefined : checked.error;
}

/**
 * The derive a `shots.derive` step makes from its params and the proposal staged for it (storyboard.md §4): planned against the scene
 * as it stands, and changing nothing. Undefined while nothing is staged — that is "no proposal yet", not "the scene is gone";
 * a scene that does not resolve returns the not-found error here, at preflight, so a plan card never promises a derive the apply
 * would refuse on its way out (bus-05-agent). Shared by the preflight and the card's preview, so a card shows the plan the apply
 * would make, and no other.
 */
export function shotsPlanOf(params: CallParams, state: ProjectState, proposal: unknown): Result<DerivePlan, CommandError> | undefined {
  if (proposal === undefined) return undefined;
  const node = docOf(state, params);
  if (!node.ok) return err(node.error);
  const planned = deriveShotsTool({ ...params, doc: node.value.id }, { state, presentAssets: new Set(), proposal });
  return planned.ok ? ok(planned.value.plan) : err(planned.error);
}

/**
 * The state check of a `shots.derive` step: the proposal, planned against the scene it names. A proposal the storyboard module
 * refuses (a malformed shot, too many, a prose scene, an empty one, or a scene that is no longer there) is refused here, so the
 * card cannot approve a derive its apply would refuse (agent-harness §2, bus-05-agent). The check is pure, so the port runs it
 * again without a second write. The scene check (`shotsDeriveScenePreflight`) runs first, so a deleted scene is refused even
 * before the model has staged a proposal for it.
 */
function shotsDerivePreflight(params: CallParams, state: ProjectState, proposal?: unknown): CommandError | undefined {
  const sceneRefusal = shotsDeriveScenePreflight(params, state);
  if (sceneRefusal !== undefined) return sceneRefusal;
  const planned = shotsPlanOf(params, state, proposal);
  return planned === undefined || planned.ok ? undefined : planned.error;
}

/** The state check of a `shots.apply` call: the host reply parsed as the in-app derive reply, then planned against the scene. */
export function shotsApplyPreflight(params: CallParams, state: ProjectState): CommandError | undefined {
  const parsed = parseDeriveReply(String(params['reply'] ?? '').trim());
  if (!parsed.ok) {
    return refusal('invalid-params', parsed.message, { correctiveHint: 'send the JSON object the brief asks for, with a shots list', target: 'params.reply' });
  }
  const node = docOf(state, params);
  if (!node.ok) return node.error;
  const folderTitle = `${node.value.title}${DERIVE_FOLDER_SUFFIX}`;
  const existing = state.manifest.tree.some((item) => item.type === 'folder' && item.parentId === node.value.parentId && item.title === folderTitle);
  if (existing) {
    return refusal('invalid-params', `"${node.value.title}" already has its shots folder "${folderTitle}", so nothing was written`, {
      correctiveHint: 'open the existing shots folder, or move or delete it before deriving again',
      target: 'params.doc',
    });
  }
  return shotsDerivePreflight(params, state, parsed.value);
}

/** The storyboard's refusals of a derive that are about the scene, not the shots: a prose scene, one with no folder, an empty one. */
const SCENE_REFUSALS: ReadonlySet<string> = new Set(['not-screenplay', 'doc-orphan', 'doc-empty']);

/**
 * The checks of a `shots.derive` step that need no proposal: the scene it names, planned against with nothing proposed, so the
 * storyboard module's own words refuse a prose scene or an empty one. The loop runs it before the derive's model call (loop.ts
 * `draftStep`), so no call is spent on shots the card's preflight would refuse. A scene that does not resolve is named here, at
 * preflight, so a plan card cannot promise a derive the apply would refuse on its way out (bus-05-agent).
 */
export function shotsDeriveScenePreflight(params: CallParams, state: ProjectState): CommandError | undefined {
  const node = docOf(state, params);
  if (!node.ok) return node.error;
  const planned = deriveShotsTool({ ...params, doc: node.value.id }, { state, presentAssets: new Set(), proposal: undefined });
  if (planned.ok) return undefined;
  const code = planned.error.details?.['storyboardCode'];
  return typeof code === 'string' && SCENE_REFUSALS.has(code) ? planned.error : undefined;
}

/**
 * The state checks of the port tools, by name. runtime.ts runs each one in a call, after the gate, and in a plan's preflight, so a
 * plan's preflight refuses a step that its apply would refuse, and the card is not approvable (agent-harness §2).
 */
export const portPreflights: Partial<Record<PortToolName, (params: CallParams, state: ProjectState, proposal?: unknown) => CommandError | undefined>> = {
  'scene.draft': sceneDraftPreflight,
  'shots.derive': shotsDerivePreflight,
  'scene.apply': sceneApplyPreflight,
  'shots.apply': shotsApplyPreflight,
  'dialogue.apply': dialogueApplyPreflight,
};

/** The range a draft occupies, and the text that goes there, for each mode. Pure over the body it is given. */
export function placement(
  mode: string,
  body: string,
  text: string,
  revision: number,
  selection: TextAnchor | undefined,
): Result<{ range: { from: number; to: number }; text: string }, CommandError> {
  if (mode === 'draft') {
    const refused = draftModeRefusal(mode, body);
    if (refused !== undefined) return err(refused);
    return ok({ range: { from: 0, to: 0 }, text });
  }
  if (mode === 'continue') {
    // A separator only when the body does not already end in one, so the join reads as a paragraph break.
    const separator = body === '' ? '' : body.endsWith('\n\n') ? '' : body.endsWith('\n') ? '\n' : '\n\n';
    return ok({ range: { from: body.length, to: body.length }, text: `${separator}${text}` });
  }
  if (selection === undefined) {
    return err(refusal('invalid-params', 'mode rewrite_selection needs a selection anchor, and none was given', { correctiveHint: 'select text in the editor first, or pass a selection anchor', target: 'params.selection' }));
  }
  const resolution = resolveAnchor(selection, body, revision);
  if (resolution.status === 'unresolvable') {
    return err(
      refusal('invalid-params', `the selected text could not be found where it was captured: ${resolution.reason}`, {
        correctiveHint: 'select the text again in the editor, or read the document with doc.read and plan the step again',
        target: 'params.selection',
        details: {
          askBackCode: 'anchor_unresolvable',
          candidates: resolution.candidates,
          revisionDrift: resolution.revisionDrift,
        },
      }),
    );
  }
  return ok({ range: { from: resolution.range.from, to: resolution.range.to }, text });
}

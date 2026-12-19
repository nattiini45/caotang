/**
 * The agent ports that write: scene.draft, synopsis.fill, shots.derive, prompt.draft and dialogue.draft. Each applies
 * the text the loop staged for it (never generating its own), dispatches its writes under its grant, and reads the
 * document back where it wrote one (agent-harness §7).
 */

import { ok } from '@caotang/bus';
import { commitPromptDraftTool, type PromptDraftProposal } from '@caotang/video-prompt-pack';
import { dialogueDraftTool } from '@caotang/dialogue';
import type { TextAnchor } from '@caotang/editor';
import { getBody, getRevision, nodeById } from '@caotang/store';
import { deriveShotsTool, shotFieldOf } from '@caotang/storyboard';

import { failure, refusal } from '../../errors.js';
import type { CallParams, PortContext, ToolPort } from '../../types.js';
import { batchRefusal } from '../../tools/common.js';
import { codePointLength, isRecord } from '../../util.js';
import { asSceneProposal, asSynopsisProposal, wordsOf } from '../drafting.js';
import { storyboardOf } from '../storyboard-model.js';
import { cutRefusal, dispatchEach, docOf, modeOf, notHeld, nothingStaged, resolveDocuments, writtenBy } from './common.js';
import { placement } from './preflights.js';

/** Synopsis limit, project-format §2 (the bus enforces it too; checked here so a batch refuses before its first write). */
const SYNOPSIS_MAX = 2000;

/** The past-tense verb a scene draft's summary uses for each mode; any other mode reads as a plain draft. */
const DRAFT_VERBS: Readonly<Record<string, string>> = { rewrite_selection: 'rewrote a passage of', continue: 'continued' };

/** `scene.draft` — the drafted text, applied under the tool's grant after anchor resolution, and read back. */
export const sceneDraftPort: ToolPort = (params, context: PortContext) => {
  const proposal = asSceneProposal(context.proposal);
  if (proposal === undefined) return failure(nothingStaged('scene.draft', 'drafted text'));
  if (proposal.text.trim() === '') {
    return failure(refusal('invalid-params', 'the draft is empty, so nothing was written', { correctiveHint: 'draft again with a brief that asks for prose', target: 'scene.draft' }));
  }
  // A draft the provider cut at its output limit (agent-harness §8) is incomplete: the card shows it
  // and the writer either retries or accepts with `acceptTruncated`. The acceptance flows through the
  // plan-step apply, which strips `cut` from the proposal before it reaches the port (loop.ts), so a
  // port call that still carries `cut: true` is the writer's direct call without that acceptance.
  if (proposal.cut === true) return failure(cutRefusal('scene.draft', 'draft'));
  const { state } = context;
  const node = docOf(state, params);
  if (!node.ok) return failure(node.error);

  const docId = node.value.id;
  const body = getBody(state, docId);
  const revision = getRevision(state, docId);
  const mode = modeOf(params);
  const selection = params['selection'] as TextAnchor | undefined;
  const placed = placement(mode, body, proposal.text, revision, selection);
  if (!placed.ok) return failure(placed.error);

  const { range, text } = placed.value;
  // The write is `editor.replaceRange`, which is never directly agent-callable. This port holds the grant.
  // Apply carries the revision the draft was staged against, not the one it finds now: a document the
  // user changed while the card was open is a conflict, and the draft is kept for a retry (agent-harness §8).
  const result = context.dispatchInherited('editor.replaceRange', { docId, range, text, expectedRevision: proposal.revision });
  if (!result.ok) return failure(result.error);

  // Verify (agent-harness §7): the body now holds the text where it was placed.
  const expected = body.slice(0, range.from) + text + body.slice(range.to);
  if (getBody(state, docId) !== expected) return failure(notHeld('the document does not hold the draft where it was placed.', result.value));

  const title = node.value.title;
  const words = wordsOf(proposal.text);
  // Own keys only: a mode that is not a row (even `constructor` or `toString`) reads as a plain draft.
  const verb = Object.hasOwn(DRAFT_VERBS, mode) ? DRAFT_VERBS[mode] : undefined;
  return ok({
    data: { doc: { id: docId, title }, mode, words, range, revision: getRevision(state, docId) },
    summary: `${verb ?? 'drafted'} "${title}" (${words} words)`,
    ...writtenBy(result.value),
  });
};

/** `synopsis.fill` — every document resolved and every synopsis checked before the first write. */
export const synopsisFillPort: ToolPort = (params, context) => {
  const { state } = context;
  const refs = Array.isArray(params['docs']) ? (params['docs'] as readonly string[]) : [];
  const { nodes, failures } = resolveDocuments(state, refs, 'docs');
  if (failures.length > 0) {
    return failure(batchRefusal(failures, refs.length, 'fix every listed document and resend the call — nothing was written'));
  }

  const proposal = asSynopsisProposal(context.proposal);
  if (proposal === undefined) return failure(nothingStaged('synopsis.fill', 'synopses'));
  // The cut rule of a scene draft holds here too: a batch the provider cut at its output limit is
  // incomplete, and only the plan-card apply the writer accepted strips `cut` before the port runs.
  if (proposal.cut === true) return failure(cutRefusal('synopsis.fill', 'synopsis batch'));
  const byId = new Map(proposal.items.map((item) => [item.docId, item.synopsis]));
  const missing = nodes.filter((node) => !byId.has(node.id));
  if (missing.length > 0) {
    return failure(refusal('invalid-params', `no synopsis was drafted for ${missing.map((node) => `"${node.title}"`).join(', ')}, so nothing was written`, { correctiveHint: 'draft a synopsis for every listed document', target: 'docs' }));
  }
  const tooLong = nodes.filter((node) => codePointLength(byId.get(node.id) ?? '') > SYNOPSIS_MAX);
  if (tooLong.length > 0) {
    return failure(refusal('limit-exceeded', `a synopsis is over ${SYNOPSIS_MAX} characters, so nothing was written`, { correctiveHint: 'ask for shorter synopses', target: 'max_words' }));
  }

  const rows: { doc: { id: string; title: string }; action: 'create' | 'replace'; words: number }[] = [];
  const written = dispatchEach(nodes, (node) => {
    const synopsis = byId.get(node.id) ?? '';
    const previous = state.manifest.tree.find((candidate) => candidate.id === node.id)?.synopsis ?? '';
    rows.push({ doc: node, action: previous.trim() === '' ? 'create' : 'replace', words: wordsOf(synopsis) });
    return context.dispatch('binder.setSynopsis', { nodeId: node.id, synopsis });
  });
  if (!written.ok) return failure(written.error);
  return ok({
    data: { rows, count: rows.length },
    summary: `set ${rows.length} ${rows.length === 1 ? 'synopsis' : 'synopses'}`,
    ...written.value,
  });
};

/**
 * `shots.derive` — the staged shot list, planned by the storyboard module and applied as its commands in order (storyboard.md §4).
 * The scene is named by a resolved id, as the harness resolves a title, and nothing is written until every command has run.
 */
export const shotsDerivePort: ToolPort = (params, context) => {
  const node = docOf(context.state, params);
  if (!node.ok) return failure(node.error);
  if (context.proposal === undefined) return failure(nothingStaged('shots.derive', 'shot list'));
  const planned = deriveShotsTool({ ...params, doc: node.value.id }, { state: context.state, presentAssets: new Set(), proposal: context.proposal });
  if (!planned.ok) return failure(planned.error);

  const written = dispatchEach(planned.value.commands, (command) => context.dispatch(command.name, command.params as unknown as CallParams));
  if (!written.ok) return failure(written.error);
  const { plan } = planned.value;
  return ok({
    data: { folder: plan.folderTitle, scene: plan.sceneTitle, shots: plan.shots.length },
    summary: `derived ${plan.shots.length} ${plan.shots.length === 1 ? 'shot' : 'shots'} for "${plan.sceneTitle}" into "${plan.folderTitle}"`,
    ...written.value,
  });
};

/**
 * `prompt.draft` — the staged prompts, written as each shot's vendor record through `shot.setMeta` (video-prompt-pack.md §6). The
 * commit checks every shot's record against the draft's base, so a shot changed since the draft is refused and nothing is written.
 */
export const promptDraftPort: ToolPort = (_params, context) => {
  const proposal = context.proposal as PromptDraftProposal | undefined;
  if (proposal === undefined) return failure(nothingStaged('prompt.draft', 'prompt drafts'));
  const committed = commitPromptDraftTool(proposal, { storyboard: storyboardOf(context.state) });
  if (!committed.ok) {
    return failure(
      refusal(committed.code === 'conflict' ? 'revision-conflict' : 'invalid-params', committed.message, { correctiveHint: 'draft those shots again', target: 'prompt.draft' }),
    );
  }

  const written = dispatchEach(committed.data.writes, (write) => {
    const node = nodeById(context.state, write.shotId);
    const stored = node === undefined ? undefined : shotFieldOf(node);
    const current = isRecord(stored) ? stored : null;
    // The whole stored value is written, with the vendor record replaced; `expect` is the value it replaces, so a shot that moved is refused.
    return context.dispatch('shot.setMeta', { nodeId: write.shotId, stored: { ...(current ?? {}), vendorRefs: [...write.vendorRefs] }, expect: current });
  });
  if (!written.ok) return failure(written.error);
  return ok({
    data: { vendor: proposal.vendor, writes: committed.data.writes.length },
    summary: committed.summary,
    ...written.value,
  });
};

/**
 * `dialogue.draft` — the staged Ink, checked by the dialogue module and written into the container as one document write under the
 * tool's grant (dialogue-narrative.md §7). The write carries the revision the Ink was drafted against, so a container the writer
 * changed meanwhile is a conflict and the draft is kept for a retry, as a scene draft is.
 */
export const dialogueDraftPort: ToolPort = (params, context) => {
  const proposal = context.proposal as { readonly ink?: unknown; readonly revision?: unknown; readonly cut?: unknown } | undefined;
  if (typeof proposal?.ink !== 'string' || typeof proposal.revision !== 'number') return failure(nothingStaged('dialogue.draft', 'Ink'));
  // The cut rule of a scene draft holds here too: Ink the provider cut at its output limit is
  // incomplete, and only the plan-card apply the writer accepted strips `cut` before the port runs.
  if (proposal.cut === true) return failure(cutRefusal('dialogue.draft', 'Ink draft'));
  const checked = dialogueDraftTool(params, { state: context.state, proposal: { ink: proposal.ink } });
  if (!checked.ok) return failure(checked.error);
  const { containerId: docId, body } = checked.value.data;
  const result = context.dispatchInherited('doc.write', { docId, body, expectedRevision: proposal.revision });
  if (!result.ok) return failure(result.error);
  // Verify (agent-harness §7): the container now holds the Ink it was checked as.
  if (getBody(context.state, docId) !== body) return failure(notHeld('the container does not hold the drafted Ink where it was written.', result.value));
  return ok({
    data: { container: checked.value.data.title, newBeats: checked.value.data.newBeats, warnings: checked.value.data.warnings },
    summary: checked.value.summary,
    ...writtenBy(result.value),
  });
};

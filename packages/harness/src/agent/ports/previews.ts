/**
 * The card's preview of one staged step: a pure view over the project state and the staged proposal, so a card can
 * show exactly what the port will apply, before it runs.
 */

import { dialogueDraftTool } from '@caotang/dialogue';
import type { ReviewPlan } from '@caotang/coherence';
import { getBody, type ProjectState } from '@caotang/store';
import { resolveAnchor, type TextAnchor } from '@caotang/editor';
import { specRowOf } from '@caotang/storyboard';

import { DOCUMENT, resolveNode } from '../../resolve.js';
import type { CallParams } from '../../types.js';
import { transcriptionPreview, type PictureTranscriptionPlan } from '../../tools/transcription.js';
import { asFindingsProposal, asSceneProposal, asSynopsisProposal, wordsOf } from '../drafting.js';
import { docOf, modeOf } from './common.js';
import { shotsPlanOf } from './preflights.js';

/* ------------------------------------------------------------------ *
 * Previews — what a card shows for a step, before it runs.
 * ------------------------------------------------------------------ */

type Preview = (state: ProjectState, params: CallParams, proposal: unknown) => unknown;

/** Each previewed tool's card view of its staged proposal. Pure over the state and the proposal; undefined when there is nothing to show. */
const PREVIEWS: Readonly<Record<string, Preview>> = {
  'scene.draft': (state, params, proposal) => {
    const draft = asSceneProposal(proposal);
    const node = docOf(state, params);
    if (draft === undefined || !node.ok) return undefined;
    const body = getBody(state, node.value.id);
    const selection = params['selection'] as TextAnchor | undefined;
    const mode = modeOf(params);
    // §75's review view diffs the draft against what it changes: nothing for a draft into an empty
    // scene, the join's tail for a continue, and the selection's resolved range — with context — for
    // a rewrite. Resolution here is advisory (the apply resolves again, edit-anchors §3), which the
    // view names rather than hides.
    let before = '';
    let range: { readonly from: number; readonly to: number } | undefined;
    let resolution: unknown;
    if (mode === 'continue') {
      before = body.slice(Math.max(0, body.length - 600));
      range = { from: before.length, to: before.length };
    } else if (mode === 'rewrite_selection' && selection !== undefined) {
      const resolved = resolveAnchor(selection, body, 0);
      if (resolved.status === 'ok') {
        const contextBefore = 200;
        const start = Math.max(0, resolved.range.from - contextBefore);
        const end = Math.min(body.length, resolved.range.to + contextBefore);
        before = body.slice(start, end);
        range = { from: resolved.range.from - start, to: resolved.range.to - start };
        resolution = { rung: resolved.method };
      } else {
        before = body.slice(0, 400);
        resolution = { askBack: { reason: resolved.reason, revisionDrift: resolved.revisionDrift } };
      }
    }
    return {
      doc: node.value.title,
      mode,
      words: draft.words,
      currentWords: wordsOf(body),
      text: draft.text,
      before,
      ...(range === undefined ? {} : { range }),
      ...(resolution === undefined ? {} : { resolution }),
      ...(selection === undefined ? {} : { selection: { exact: selection.exact, prefix: selection.prefix, suffix: selection.suffix } }),
    };
  },
  'synopsis.fill': (state, params, proposal) => {
    const batch = asSynopsisProposal(proposal);
    if (batch === undefined) return undefined;
    // Rows follow the step's `docs` order, so the review view's per-row leave-out edit can
    // align a row with its entry in the params array (issue #75). A drafted row whose document
    // the params no longer list rides at the end rather than vanishing.
    const refs = Array.isArray(params['docs']) ? (params['docs'] as readonly string[]) : [];
    const rowOf = (item: { docId: string; synopsis: string }) => {
      const node = state.manifest.tree.find((candidate) => candidate.id === item.docId);
      const previous = node?.synopsis ?? '';
      return { doc: node?.title ?? item.docId, action: previous.trim() === '' ? 'create' : 'replace', synopsis: item.synopsis, words: wordsOf(item.synopsis), previous };
    };
    const ordered: { docId: string; synopsis: string }[] = [];
    for (const ref of refs) {
      const node = resolveNode(state, ref, DOCUMENT, 'document', 'docs');
      const item = node.ok ? batch.items.find((candidate) => candidate.docId === node.value.id) : undefined;
      if (item !== undefined && !ordered.includes(item)) ordered.push(item);
    }
    const rest = batch.items.filter((item) => !ordered.includes(item));
    return { rows: [...ordered, ...rest].map(rowOf) };
  },
  'continuity.scan': (_state, _params, proposal) => {
    const found = asFindingsProposal(proposal);
    return found === undefined ? undefined : { findings: found.findings };
  },
  // The drafted Ink and what the dialogue module says about it, as the card shows it (dialogue-narrative.md §7).
  'dialogue.draft': (state, params, proposal) => {
    const drafted = proposal as { readonly ink?: unknown } | undefined;
    if (typeof drafted?.ink !== 'string') return undefined;
    const checked = dialogueDraftTool(params, { state, proposal: { ink: drafted.ink } });
    if (!checked.ok) return undefined;
    const { title, newBeats, warnings, containerId } = checked.value.data;
    return { container: title, ink: drafted.ink, newBeats, warnings, before: getBody(state, containerId) };
  },
  // The shot list and the storyboard folder an approved derive creates (storyboard.md §4), planned from the staged proposal. A plan the
  // storyboard module refuses has no list here: its preflight names the refusal on the step.
  'shots.derive': (state, params, proposal) => {
    const planned = shotsPlanOf(params, state, proposal);
    if (planned === undefined || !planned.ok) return undefined;
    const plan = planned.value;
    return {
      folder: plan.folderTitle,
      shots: plan.shots.map((shot) => ({ number: shot.number, title: shot.title, spec: specRowOf(shot.stored) })),
      lines: plan.treeDiff,
      notes: plan.notes,
    };
  },
  'pictures.transcribe': (_state, _params, proposal) => {
    const plan = proposal as (PictureTranscriptionPlan & { readonly routes?: unknown; readonly routeCosts?: unknown }) | undefined;
    if (plan?.kind !== 'pictures.transcribe' || !Array.isArray(plan.pages)) return undefined;
    return {
      ...transcriptionPreview(plan),
      ...(plan.routes === undefined ? {} : { routes: plan.routes }),
      ...(plan.routeCosts === undefined ? {} : { routeCosts: plan.routeCosts }),
    };
  },
  // The review's plan (coherence.md §7 tool 16): the documents it reads, its cost bound and the first prompt, as the card shows them.
  'coherence.review': (_state, _params, proposal) => {
    const plan = proposal as ReviewPlan | undefined;
    if (plan === undefined || !Array.isArray(plan.documents)) return undefined;
    return {
      documents: plan.documents.map((doc) => ({
        title: doc.title,
        tokens: doc.estimatedTokens,
        truncated: doc.truncated,
        codexDropped: [...doc.codexDropped],
        storyDropped: [...doc.storyDropped],
      })),
      categories: [...plan.categories],
      maxFindings: plan.maxFindings,
      estimate: { ...plan.estimate },
      overGuard: plan.overGuard,
      promptPreview: plan.promptPreview,
    };
  },
};

/**
 * The card's preview of one staged step. Pure over the state and the proposal, so the card can show
 * exactly what the port will apply: the drafted text, the synopsis rows, or the findings. Undefined
 * for a step with nothing to preview.
 */
export function previewFor(state: ProjectState, tool: string, params: CallParams, proposal: unknown): unknown {
  return Object.hasOwn(PREVIEWS, tool) ? PREVIEWS[tool]?.(state, params, proposal) : undefined;
}

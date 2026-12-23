/**
 * The review pipeline of a drafted scene — agent-harness.md §8, "the review before the ghost".
 *
 * When the writer turns review on, a `scene.draft` step does not go straight from the drafter to the ghost: the critic
 * reads the draft cold against the brief, and the continuity role runs the deterministic checks on a what-if project
 * that carries the draft. The pipeline here is the orchestration, pure with respect to the store: its model calls and
 * its scan are injected, the what-if is a cloned `ProjectState` that is never persisted, and nothing it returns is
 * applied anywhere. What the loop does with the review — show it, revise once, hand it to the ghost — is the
 * loop's; this module only produces the typed hand-offs of roles.ts.
 *
 * The critic's context is not the drafter's transcript. It reads what the brief is judged against — the project layer,
 * the codex layer, the document's synopsis and notes, and the brief itself — and then the draft, never the prose tail
 * around the scene (no L4/L5), because it judges the scene against the brief, not against the writing around it.
 */

import type { ChatMessage } from '@caotang/gateway';
import type { DraftFinding } from '@caotang/coherence';
import { cloneProjectState, type ProjectState, type TreeNode } from '@caotang/store';

import type { AssembledPart } from '@caotang/context';
import {
  introducedFindings,
  parseCritiqueReply,
  reviewIsSerious,
  criticRole,
  type ContinuityReport,
  type Critique,
  type CritiqueNote,
  type DraftPayload,
  type Handoff,
} from './roles.js';
import { defined } from '../util.js';

/** The layers the critic reads: the project and the codex. The prose tail (L4/L5) and the turn history (L6) are not its business. */
const CRITIC_LAYERS: ReadonlySet<string> = new Set(['LI', 'L1', 'L2', 'L3']);

export interface CriticInput {
  /** The parts of the drafter's assembled prompt, per layer. */
  readonly parts: readonly AssembledPart[];
  /** The brief the draft answers: the task text of the step. */
  readonly brief: string;
  /** The document the draft is for — its synopsis and notes are what the brief is judged against. */
  readonly node: TreeNode;
  /** The draft itself. */
  readonly draftText: string;
}

/**
 * The critic's messages: its own role as the system, then one user message in fixed sections — the kept layers as the
 * drafter was given them, the brief, the document's synopsis and notes, and the draft. A section with nothing to say is
 * left out, so the model never mistakes an empty heading for content.
 */
export function criticMessages(input: CriticInput, languagesLine?: string): ChatMessage[] {
  const role = criticRole() + (languagesLine === undefined || languagesLine === '' ? '' : `\n${languagesLine}`);
  const sections: string[] = [];
  const kept = input.parts.filter((part) => CRITIC_LAYERS.has(String(part.layer)));
  if (kept.length > 0) sections.push(kept.map((part) => part.text).join('\n\n'));
  sections.push(`The brief:\n${input.brief}`);
  const synopsis = input.node.synopsis?.trim() ?? '';
  const notes = input.node.notes?.trim() ?? '';
  if (synopsis !== '' || notes !== '') {
    sections.push(`The document's synopsis and notes:\n${[synopsis, notes].filter((text) => text !== '').join('\n\n')}`);
  }
  sections.push(`The draft:\n${input.draftText}`);
  return [
    { role: 'system', content: role },
    { role: 'user', content: sections.join('\n\n') },
  ];
}

/** What a scan of one document scope produces, injected: the deterministic drafts of one state, never persisted. */
export type ScanOnce = (state: ProjectState, docId: string) => readonly DraftFinding[];

/**
 * The continuity role's what-if: the deterministic drafts of the project as it stands and of a clone carrying the
 * draft as the document's body, diffed by check and fact group. Both scans run on clones, so the store's state is never
 * mutated and no run id is minted — nothing is upserted, nothing joins the held coherence file.
 */
export function continuityWhatIf(state: ProjectState, scan: ScanOnce, docId: string, draftText: string): ContinuityReport {
  const without = scan(cloneProjectState(state), docId);
  const carrying = cloneProjectState(state);
  const record = carrying.documents.get(docId);
  if (record !== undefined) carrying.documents.set(docId, { ...record, body: draftText });
  const withDraft = scan(carrying, docId);
  return { introduced: introducedFindings(withDraft, without) };
}

/** The outcome of one review pass: the critique (or why there is none), the continuity report, and whether either is serious. */
export interface DraftReview {
  readonly critique?: Critique;
  /** The critic's reply was malformed: the keyed error the status card shows, with the draft still shown. */
  readonly critiqueError?: string;
  readonly continuity?: ContinuityReport;
  readonly serious: boolean;
}

export interface ReviewScenePorts {
  /** One critic completion. The model is the background role's — cheap — and the reply is the notes JSON. */
  readonly criticComplete: (messages: readonly ChatMessage[]) => Promise<{ readonly text: string }>;
  readonly scan: ScanOnce;
}

/**
 * One review pass over a fresh draft. The critic and the scan are independent of each other; a malformed critique is a
 * keyed error beside a draft that is still shown, because the review is advisory and never blocks the ghost.
 */
export async function reviewSceneDraft(
  state: ProjectState,
  handoff: Handoff<DraftPayload>,
  input: CriticInput,
  ports: ReviewScenePorts,
): Promise<DraftReview> {
  let continuity: ContinuityReport | undefined;
  try {
    continuity = continuityWhatIf(state, ports.scan, handoff.docId, handoff.payload.text);
  } catch {
    // The scan is advisory like the critique: a project the checks cannot read leaves no report, never a blocked draft.
    continuity = undefined;
  }
  let critique: Critique | undefined;
  let critiqueError: string | undefined;
  try {
    const reply = await ports.criticComplete(criticMessages(input));
    const parsed = parseCritiqueReply(reply.text, handoff.agentPath);
    if (parsed.ok) critique = parsed.value;
    else critiqueError = parsed.error;
  } catch (error) {
    critiqueError = error instanceof Error ? error.message : 'the critique call failed';
  }
  return { critique, ...defined({ critiqueError }), continuity, serious: reviewIsSerious(critique, continuity) };
}

/** The notes the writer ticked, as the reviser's added brief: direction, never replacement prose. */
export function revisionBrief(brief: string, notes: readonly CritiqueNote[], introduced: readonly DraftFinding[] = []): string {
  if (notes.length === 0 && introduced.length === 0) return brief;
  const lines = notes.map((note) => `- (${note.category}, ${note.severity}) ${note.note}${note.suggestion === undefined ? '' : ` — ${note.suggestion}`}`);
  // A continuity finding the draft introduced is a direction too: the drafter hears it in the finding's own words,
  // or a continuity-only revision would be asked for with nothing to act on.
  const findingLines = introduced.map((finding) => `- (continuity, ${finding.severity}) ${finding.message}`);
  return `${brief}\n\nThe first draft was reviewed. Revise it against these notes, and keep everything they do not mention:\n${[...lines, ...findingLines].join('\n')}`;
}

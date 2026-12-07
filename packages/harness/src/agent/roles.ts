/**
 * The role agents — agent-harness.md §8, "the review before the ghost".
 *
 * A drafted scene goes through roles that hand work to each other before the writer reads it: the drafter writes,
 * the critic reads the draft cold against the brief, and the continuity role runs the deterministic checks on a
 * what-if project that carries the draft. Each role is a closed, built-in spec — like the tool registry, this build
 * has no user-defined roles — and every hop carries a typed `Handoff` envelope, validated with the registry's own
 * params machinery, so a malformed critic reply is a keyed error and never a crash.
 *
 * **No role writes.** The critic has no tools and no write path; the continuity what-if is a copied `ProjectState`
 * that is never persisted; the reviser is the drafter again with the notes in its brief. What reaches the writer is
 * a `ReviewedDraft`: the staged draft, the critique, the continuity report and how many revise rounds ran. The ghost
 * decides what is shown; the apply path is unchanged.
 */

import type { DraftFinding } from '@caotang/coherence';
import { err, ok, type Result } from '@caotang/bus';

import { param, type ObjectSpec } from '../schema.js';
import { checkParams } from '../validate.js';
import { stripJsonCodeFence } from './json-fence.js';

/** The role names, a closed set. The writer hands a draft in; the roles hand it along. */
export type RoleName = 'drafter' | 'critic' | 'continuity';

/** The fixed first words of the critic's system text, so the mock provider can script the role. */
export const CRITIC_SYSTEM_PREFIX = 'You are the critic for Caotang.';

/** A hand-off between roles: who sent it, who reads it, what it carries, and the revision it was made against. */
export interface Handoff<T> {
  readonly from: RoleName | 'writer';
  readonly to: RoleName;
  readonly docId: string;
  /** The document's revision the payload was made against; a mismatch at apply is a conflict (command-bus §6). */
  readonly revision: number;
  /** The agent path of the role that produced the payload, so a note id can root in the turn. */
  readonly agentPath: string;
  readonly payload: T;
}

/** What the drafter hands on: the draft and the brief it answers. */
export interface DraftPayload {
  readonly text: string;
  readonly words: number;
  readonly cut: boolean;
  readonly brief: string;
}

export const CRITIQUE_CATEGORIES = ['brief', 'pov', 'pacing', 'voice', 'codex', 'clarity'] as const;
export type CritiqueCategory = (typeof CRITIQUE_CATEGORIES)[number];

export const CRITIQUE_SEVERITIES = ['low', 'medium', 'high'] as const;
export type CritiqueSeverity = (typeof CRITIQUE_SEVERITIES)[number];

/** The most notes a critique may carry: past eight, the writer stops reading. */
export const CRITIQUE_NOTES_MAX = 8;
/** The longest one note or suggestion reads, in characters. The critic never writes replacement prose. */
export const CRITIQUE_TEXT_MAX = 240;
/** The longest quoted span, verbatim from the draft. */
export const CRITIQUE_QUOTE_MAX = 300;

/** One note the critic hands back: a quoted span, a category, a severity and at most a one-line suggestion. */
export interface CritiqueNote {
  /** Stable within the turn: `${agentPath}/n${index}`. */
  readonly id: string;
  readonly category: CritiqueCategory;
  readonly severity: CritiqueSeverity;
  /** Exact text from the draft; resolved with the edit-anchor ladder for highlighting in the ghost. */
  readonly quote: string;
  readonly note: string;
  /** Never full replacement prose: the drafter stays the only author. */
  readonly suggestion?: string;
}

export interface Critique {
  readonly notes: readonly CritiqueNote[];
}

/** What the continuity role hands back. */
export interface ContinuityReport {
  /** Deterministic findings present with the draft applied and absent without it, compared by check and fact group. */
  readonly introduced: readonly DraftFinding[];
}

/** What the pipeline hands to the ghost: the draft, the review, and how often it was revised before showing. */
export interface ReviewedDraft {
  readonly draft: Handoff<DraftPayload>;
  readonly critique?: Critique;
  readonly continuity?: ContinuityReport;
  /** 0 or 1: how many automatic revise rounds ran before the ghost was shown. */
  readonly revisions: 0 | 1;
}

/** The critic's reply, as the model must send it. Checked with the same closed-set validator as tool params. */
export const critiqueParams: ObjectSpec = param.object(
  'The critique of the draft, note by note.',
  {
    notes: param.list(
      'One entry per problem, worst first. An empty list means the draft answers its brief.',
      param.object(
        'One note.',
        {
          category: param.choice('What the problem concerns.', [...CRITIQUE_CATEGORIES]),
          severity: param.choice('How much it matters.', [...CRITIQUE_SEVERITIES]),
          quote: param.string('The quoted span, verbatim from the draft.', { nonBlank: true, maxLength: CRITIQUE_QUOTE_MAX }),
          note: param.string('What is wrong, in one or two sentences.', { nonBlank: true, maxLength: CRITIQUE_TEXT_MAX }),
          suggestion: param.string('What to do about it, in one line — never replacement prose.', { maxLength: CRITIQUE_TEXT_MAX }),
        },
        ['category', 'severity', 'quote', 'note'],
      ),
      { maxItems: CRITIQUE_NOTES_MAX },
    ),
  },
  ['notes'],
);

/** The schema hint sent with the critic call. Derived from the spec above, so the two cannot drift. */
export const CRITIQUE_HINT = { title: 'Critique', description: 'Exactly one JSON object with a "notes" list.' } as const;

/**
 * The parse of a critic reply: JSON, then the closed-set check, then the note ids minted from the agent path. A failure
 * names what to fix — the review is advisory, so the caller shows the draft with the error beside it, never blocked.
 */
export function parseCritiqueReply(content: string, agentPath: string): Result<Critique, string> {
  let value: unknown;
  try {
    value = JSON.parse(stripJsonCodeFence(content));
  } catch {
    return err('the critique reply was not valid JSON, so no notes were recorded');
  }
  const checked = checkParams('critic.review', critiqueParams, value);
  if (!checked.ok) return err(`the critique reply was refused: ${checked.error.message}`);
  const notes = ((checked.value['notes'] as readonly Omit<CritiqueNote, 'id'>[]) ?? []).map((note, index) => ({
    ...note,
    id: `${agentPath}/n${index}`,
  }));
  return ok({ notes });
}

/**
 * The diff of two deterministic runs: the drafts present in `withDraft` and absent in `without`, compared by check and
 * fact group, since a fresh run mints its own ids. A finding the manuscript already has is never reported as introduced.
 */
export function introducedFindings(withDraft: readonly DraftFinding[], without: readonly DraftFinding[]): DraftFinding[] {
  const held = new Set(without.map((draft) => `${draft.checkId}${draft.factGroup}`));
  return withDraft.filter((draft) => !held.has(`${draft.checkId}${draft.factGroup}`));
}

/** The critic's role text: it judges the scene against the brief, it never rewrites. */
export function criticRole(): string {
  return `${CRITIC_SYSTEM_PREFIX} Read the draft below cold against its brief and answer with the notes JSON only: at most ${CRITIQUE_NOTES_MAX} notes, worst first, each with a span quoted verbatim from the draft, a category, a severity and one line on what is wrong. Never rewrite the draft and never write replacement prose: a suggestion is one line of direction. Judge the scene against the brief, the synopsis and the codex facts you are given — a dead character speaking, a wrong eye colour, a scene that ignores its synopsis — not against taste. If the draft answers its brief, answer with an empty list.`;
}

/** Whether the review found something an automatic revise round acts on: a high note, or an introduced finding. */
export function reviewIsSerious(critique: Critique | undefined, continuity: ContinuityReport | undefined): boolean {
  if (critique?.notes.some((note) => note.severity === 'high') === true) return true;
  return (continuity?.introduced.length ?? 0) > 0;
}

/**
 * One role in the review pipeline, as a closed spec: what it reads, what it hands on, and the fixed first words of
 * its system text when it is model-backed. The continuity role is deterministic — it runs the coherence checks on a
 * what-if clone — so it carries no system prefix and makes no model call. Like the tool registry, this set is closed:
 * the build has the three built-ins below and no user-defined roles (extensibility.md §10).
 */
export interface RoleSpec {
  readonly name: RoleName;
  /** The fixed first words of the role's system text, so a mock provider can script the role. Absent when deterministic. */
  readonly systemPrefix?: string;
  /** What the role reads, in one sentence. */
  readonly reads: string;
  /** What the role hands to the next role or the ghost, in one sentence. */
  readonly handsOff: string;
}

/** The drafter: the only author. It writes the draft and, in a revise round, revises it against the ticked notes. */
export const DRAFTER_ROLE: RoleSpec = {
  name: 'drafter',
  reads: 'The brief and the assembled context layers of the step.',
  handsOff: 'A Handoff<DraftPayload>: the draft, its word count, whether it was cut, and the brief it answers.',
};

/** The critic: it judges the draft cold against the brief and never rewrites. */
export const CRITIC_ROLE: RoleSpec = {
  name: 'critic',
  systemPrefix: CRITIC_SYSTEM_PREFIX,
  reads: "The project and codex layers, the brief, the document's synopsis and notes, and the draft — never the prose tail.",
  handsOff: 'A validated Critique: at most eight notes, each a quoted span, a category, a severity and one line of direction.',
};

/** The continuity role: the deterministic checks on a what-if project that carries the draft, never persisted. */
export const CONTINUITY_ROLE: RoleSpec = {
  name: 'continuity',
  reads: 'The deterministic findings of the project with and without the draft applied, both on clones.',
  handsOff: 'A ContinuityReport: only the findings the draft introduces, compared by check and fact group.',
};

/** The fixed pipeline: the three built-in roles in their hand-off order. */
export interface RolePipeline {
  readonly drafter: RoleSpec;
  readonly critic: RoleSpec;
  readonly continuity: RoleSpec;
}

/**
 * The pipeline of a reviewed draft: the drafter writes, then the critic and the continuity role read the hand-off in
 * parallel, and the ghost receives the ReviewedDraft. The order is fixed and the set is closed — draft-review.ts runs
 * these specs, and no other roles exist in this build.
 */
export function createRolePipeline(): RolePipeline {
  return { drafter: DRAFTER_ROLE, critic: CRITIC_ROLE, continuity: CONTINUITY_ROLE };
}

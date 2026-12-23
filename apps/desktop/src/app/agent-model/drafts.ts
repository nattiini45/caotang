/**
 * Scene references and the approval barrier for a pending draft card (agent-harness §8): how a scene reference names a document,
 * what the writer can see of each drafted step, and the first thing that still holds the card back in words. Pure over the
 * plan card and the staged ghosts (turn.ts).
 */
import { t } from '@lingui/core/macro';
import type { PlanCardView } from '@caotang/harness';
import { isolate } from '@caotang/i18n';
import type { TreeNode } from '@caotang/store';
import type { GhostView } from './turn.js';

/* lingui-set comment="Agent status sentences. Interpolated values: progress, total and cached are counts, call is a call number, cause is a reason." */

/**
 * The document a scene reference names, resolved the way the harness resolves a node reference (`resolveNode`, agent-harness
 * §3): an exact id first; otherwise the one document whose title equals the reference, ignoring case and surrounding space,
 * or, when no title is equal, the one whose title starts with it. A reference that names a node of another kind is not a
 * document, and several candidates name none, so both give `null`. The harness's own resolver is not exported from its
 * package, so the rule is held here and tested against it (e2e/unit/agent-model.spec.ts).
 */
export function documentIdFor(tree: readonly TreeNode[], ref: string): string | null {
  const wanted = ref.trim().toLowerCase();
  if (wanted === '') return null;
  const documents = tree.filter((node) => node.type === 'document');
  const byId = documents.find((node) => node.id === ref);
  if (byId !== undefined) return byId.id;
  if (tree.some((node) => node.id === ref)) return null;
  const exact = documents.filter((node) => node.title.trim().toLowerCase() === wanted);
  const matches = exact.length > 0 ? exact : documents.filter((node) => node.title.trim().toLowerCase().startsWith(wanted));
  return matches.length === 1 ? (matches[0]?.id ?? null) : null;
}

/** A scene a reference names: its id, its title as the binder shows it, and its kind (`screenplay` for a Fountain scene). */
export interface SceneRef {
  readonly docId: string;
  readonly title: string;
  readonly kind?: string;
}

/**
 * One scene step of a pending card, and what the writer can see of its draft (agent-harness §8). `onScreen` is the draft's
 * scene on the screen now; `previewed` is the draft having been on screen in its scene while this card was shown.
 */
export interface DraftedStep {
  readonly index: number;
  /** The reference the step names. */
  readonly ref: string;
  /** The scene the reference names, or `null` when it names none. */
  readonly docId: string | null;
  /** The scene's title, or the reference itself when it names none. */
  readonly title: string;
  /** The draft the loop staged for this step, or `null` when there is none. */
  readonly draft: GhostView | null;
  readonly onScreen: boolean;
  /** The draft's diff was opened in the review view while this card revision was shown. */
  readonly reviewedInDialog: boolean;
  readonly previewed: boolean;
}

/**
 * What must hold before a pending card that drafts a scene can be approved. `blocked` names the first thing that does not,
 * in words for the writer, and is `null` when every drafted scene has been on screen.
 */
export interface DraftCheck {
  readonly steps: readonly DraftedStep[];
  readonly blocked: string | null;
}

/**
 * The draft check of a pending card. Approval waits for each drafted scene to have been on screen with its draft: the ghost
 * region belongs to one open document at a time, so a plan that drafts several scenes is approved once each has been shown.
 * A step the preflight refused is not checked here; the card already holds it back.
 */
export function draftCheckOf(args: {
  readonly card: PlanCardView;
  readonly ghosts: readonly GhostView[];
  readonly sceneOf: (ref: string) => SceneRef | null;
  readonly onScreen: (docId: string) => boolean;
  readonly previewed: (draft: GhostView) => boolean;
  /** Whether the step's diff was opened in the review view at this card revision (issue #75). */
  readonly reviewedInDialog?: (stepIndex: number) => boolean;
}): DraftCheck {
  const steps: DraftedStep[] = args.card.steps
    .filter((step) => step.status !== 'done' && step.tool === 'scene.draft')
    .map((step): DraftedStep => {
      const ref = typeof step.params['doc'] === 'string' ? step.params['doc'] : '';
      const scene = args.sceneOf(ref);
      const draft = args.ghosts.find((ghost) => ghost.docTitle === ref) ?? null;
      const docId = scene?.docId ?? null;
      // A screenplay scene has no prose editor, so no ghost region can show its draft. The card shows the draft in full instead
      // (PlanCard, "shown here"), and that is where it has been read, so it counts as previewed there.
      const shownInCard = scene?.kind === 'screenplay';
      return {
        index: step.index,
        ref,
        docId,
        title: scene?.title ?? ref,
        draft,
        onScreen: docId !== null && args.onScreen(docId),
        // A second way to count as previewed (issue #75): the draft's diff was opened in the
        // review view while this card revision was shown. The preview is still read before apply.
        reviewedInDialog: args.reviewedInDialog?.(step.index) === true,
        previewed: draft !== null && (shownInCard || args.previewed(draft) || args.reviewedInDialog?.(step.index) === true),
      };
    });
  return { steps, blocked: blockedBy(steps, args.card) };
}

function blockedBy(steps: readonly DraftedStep[], card: PlanCardView): string | null {
  const scenes = new Map<string, DraftedStep>();
  for (const step of steps) {
    const status = card.steps[step.index]?.status;
    if (status !== 'ready' && status !== 'deferred') continue;
    const number = step.index + 1;
    if (step.draft === null) return t({ message: `Step ${number} has no draft to show yet. Retry the draft, or cancel the card.`, comment: 'Approval barrier; number is the one-based plan step.' });
    if (step.docId === null) {
      const ref = isolate(step.ref);
      return t({ message: `Step ${number} names “${ref}”, which is not a scene in this project. Edit the step to name a scene, or cancel the card.`, comment: 'number is a plan step; ref is an isolated scene reference supplied by the model.' });
    }
    const title = isolate(step.title);
    const earlier = scenes.get(step.docId);
    if (earlier !== undefined) {
      const earlierNumber = earlier.index + 1;
      return t({ message: `Steps ${earlierNumber} and ${number} both draft “${title}”. Drop one of them.`, comment: 'Duplicate-draft barrier; values are two plan step numbers and the isolated scene title.' });
    }
    scenes.set(step.docId, step);
    if (!step.previewed) return t({ message: `Open “${title}” to read the draft for step ${number} before you approve it.`, comment: 'Unread-draft barrier; title is the isolated scene title and number is the plan step.' });
  }
  return null;
}

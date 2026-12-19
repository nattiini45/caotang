/**
 * The pre-filled plan of "Fix with agent" (coherence.md §6.3): one `scene.draft` in `rewrite_selection` mode over the passage
 * the finding's primary passage names, with its anchor captured fresh from the text as it stands now. Pure: nothing is written
 * here; the finding views and the primary-passage rule live in views.ts.
 */
import { t } from '@lingui/core/macro';
import { locateQuote, type CoherenceFile } from '@caotang/coherence';
import { captureTextAnchor } from '@caotang/storyboard';
import { getBody, getRevision, type ProjectState } from '@caotang/store';
import { nodeById } from '../binder-model.js';
import { findingFixInstruction, findingFixIntent } from '../model-prompts.js';
import { binderOrderOf, isDraftableScene, primaryQuoteOf } from './views.js';

/* lingui-set comment="Counts are display values; title and model identify writer content and the selected model. Check labels form a standalone list after a colon." */

/** The turn a "Fix with agent" starts: its intent for the panel, and the plan the harness checks and cards (agent-harness §2). */
export interface FixPlan {
  readonly intent: string;
  readonly plan: { readonly steps: readonly { readonly tool: string; readonly params: Record<string, unknown>; readonly expect: string }[] };
}

/**
 * The pre-filled plan of "Fix with agent" (coherence.md §6.3): one `scene.draft` in `rewrite_selection` mode over the passage the
 * finding's primary passage (`primaryQuoteOf`: binder order), with its anchor captured fresh from the text as it stands now. The quote is located again first, because the
 * stored offsets may be stale, and a passage that is no longer where the finding says is refused rather than guessed at. The
 * card is the normal confirm flow: nothing is written here.
 */
export function fixPlanFor(state: ProjectState, file: CoherenceFile | undefined, findingId: string): FixPlan | string {
  const finding = file?.findings.find((candidate) => candidate.id === findingId);
  if (finding === undefined) return t`That finding is no longer in the findings file, so there is nothing to fix. Open the Findings tab again.`;
  const evidence = primaryQuoteOf(binderOrderOf(state), finding.evidence);
  if (evidence === undefined) return t`This finding quotes no passage, so there is no text to fix. Fix it in the codex or the scene notes.`;
  // The same predicate the Fix button is gated on (`fixable`), so a fix that reaches this function without the button is refused too.
  if (!isDraftableScene(state, evidence.docId)) {
    return nodeById(state, evidence.docId)?.type === 'dialogue'
      ? t`Fix with agent drafts prose and screenplay scenes, not dialogue. Edit this passage in the dialogue’s Ink text.`
      : t`Fix with agent drafts prose and screenplay scenes. Edit this passage by hand.`;
  }
  const body = getBody(state, evidence.docId);
  const located = locateQuote(body, evidence.quote, evidence.from, evidence.to);
  if (located === undefined) {
    return t`The passage this finding quotes has changed, so it is not where the finding says. Run the scan again to find it.`;
  }
  const anchor = captureTextAnchor(body, located.from, located.to, getRevision(state, evidence.docId));
  if (anchor === undefined) return t`The passage is too long to rewrite in one step. Select the part to change in the editor, then ask the agent for it.`;
  const title = nodeById(state, evidence.docId)?.title ?? evidence.docId;
  return {
    intent: findingFixIntent(title),
    plan: {
      steps: [
        {
          tool: 'scene.draft',
          params: {
            doc: evidence.docId,
            mode: 'rewrite_selection',
            selection: { ...anchor },
            instruction: findingFixInstruction(finding.message),
          },
          expect: t`the passage no longer conflicts with the rest of the story`,
        },
      ],
    },
  };
}

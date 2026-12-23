/**
 * The async port for `pictures.transcribe`: it re-validates the call's params against the project as it stands,
 * requires the loop-staged `{plan, draft}` proposal, runs the host's review gate, and on a valid review dispatches
 * exactly one `asset.transcribe` with the approved pages — each page's `expect` taken from the staged plan,
 * never from the draft or the review.
 */

import { err, ok, refusal, type ExecutionOutcome } from '@caotang/bus';

import { invalidParams } from '../../errors.js';
import type { AsyncToolPort, CallParams } from '../../types.js';
import { isRecord } from '../../util.js';
import { affectedOf, undoOf } from '../result.js';
import { stageTranscriptionPlan } from './plan.js';
import { readProposal, sameIds } from './proposal.js';
import type { PictureTranscriptionHost } from './types.js';

export function transcriptionPort(host: PictureTranscriptionHost): AsyncToolPort {
  return async (params, context) => {
    const staged = stageTranscriptionPlan(params, context.state, host);
    if (!staged.ok) return err(staged.error);
    const plan = staged.value;

    const proposal = readProposal(context.proposal);
    if (proposal === undefined) {
      return err(
        invalidParams(
          'pictures.transcribe has no staged proposal: the agent loop stages the plan and the generated draft before the call runs, and none was staged for this call',
          'run the step through the agent, which plans and drafts it before its card is approved',
          'pictures.transcribe',
        ),
      );
    }
    if (proposal.plan.into !== plan.into || !sameIds(proposal.plan.pages.map((page) => page.assetId), plan.pages.map((page) => page.assetId))) {
      return err(
        invalidParams('the staged proposal does not match this call’s params, so it cannot be applied', 'stage the plan again from this call’s assetIds', 'pictures.transcribe'),
      );
    }
    if (!sameIds(proposal.draft.pages.map((page) => page.assetId), plan.pages.map((page) => page.assetId))) {
      return err(
        invalidParams('the staged draft does not cover the plan’s pages in order, so it cannot be reviewed', 'generate one read per page of the plan, in order', 'pictures.transcribe'),
      );
    }

    const reviewed = await host.review({ plan: proposal.plan, draft: proposal.draft }, context.signal);
    if (reviewed === null) {
      return err(
        refusal('permission-denied', 'the writer cancelled the transcription review, so nothing was published', {
          target: 'pictures.transcribe',
          correctiveHint: 'nothing was written; call pictures.transcribe again to review the pages again',
        }),
      );
    }
    if (!isRecord(reviewed) || !Array.isArray(reviewed['pages'])) {
      return err(invalidParams('the review result is malformed: it must answer with a pages list', 'review the pages again in the app', 'pictures.transcribe'));
    }
    const rawTitle = reviewed['title'];
    if (rawTitle !== undefined && (typeof rawTitle !== 'string' || rawTitle.trim() === '')) {
      return err(invalidParams('the review’s title must be a non-blank string', 'name the new document, or leave the title out to take it from the first line', 'title'));
    }
    if (rawTitle !== undefined && plan.into !== 'new-document') {
      return err(invalidParams('a title belongs to a new-document transcription, so it cannot be sent with into "searchable"', 'drop the title, or publish the batch into a new document', 'title'));
    }

    const rawPages = reviewed['pages'] as readonly unknown[];
    if (rawPages.length === 0) {
      return err(invalidParams('the review selected no pages, so there is nothing to publish', 'approve at least one page, or cancel', 'pictures.transcribe'));
    }
    // The approved plan's pages carry the expect guards frozen at stage time; the re-staged plan only pins the
    // order and the target. The draft and the review are never read for expect.
    const approvedById = new Map(proposal.plan.pages.map((page) => [page.assetId, page]));
    const planOrder = new Map(plan.pages.map((page, index) => [page.assetId, index]));
    const seen = new Set<string>();
    let lastIndex = -1;
    const commandPages: Record<string, unknown>[] = [];
    for (const [index, raw] of rawPages.entries()) {
      const at = `review.pages[${index}]`;
      if (!isRecord(raw)) {
        return err(invalidParams(`${at} must be an object with assetId and text`, 'approve the pages as the review shows them', at));
      }
      const assetId = raw['assetId'];
      const text = raw['text'];
      if (typeof assetId !== 'string' || !planOrder.has(assetId)) {
        return err(invalidParams(`${at} names ${JSON.stringify(assetId)}, which is not a page of this plan`, 'approve only the pages the plan lists', at));
      }
      if (seen.has(assetId)) {
        return err(invalidParams(`${at} approves the picture "${assetId}" twice`, 'approve each page once', at));
      }
      if (typeof text !== 'string' || text.trim() === '') {
        return err(invalidParams(`${at}.text is blank, and a reviewed page is never blank`, 'send the page’s reviewed text, or leave the page out of the batch', `${at}.text`));
      }
      const order = planOrder.get(assetId) ?? 0;
      if (order < lastIndex) {
        return err(invalidParams(`${at} approves "${assetId}" out of the plan’s order`, 'approve the pages in the order the plan lists them', at));
      }
      lastIndex = order;
      seen.add(assetId);
      const approved = approvedById.get(assetId);
      commandPages.push({
        assetId,
        text,
        ...(proposal.draft.model === undefined ? {} : { model: proposal.draft.model }),
        expect: approved?.expect ?? null,
      });
    }

    const command: CallParams = {
      into: plan.into,
      pages: commandPages,
      ...(typeof rawTitle === 'string' ? { title: rawTitle } : {}),
    };
    const applied = context.dispatch('asset.transcribe', command);
    if (!applied.ok) return err(applied.error);
    const outcome: ExecutionOutcome = applied.value;
    const result = isRecord(outcome.result) ? outcome.result : {};
    const assetIds = Array.isArray(result['assetIds']) ? result['assetIds'] : commandPages.map((page) => page['assetId']);
    const docId = typeof result['docId'] === 'string' ? result['docId'] : undefined;
    const linkIds = Array.isArray(result['linkIds']) ? result['linkIds'] : undefined;
    const count = commandPages.length;
    return ok({
      data: {
        into: plan.into,
        pages: count,
        assetIds,
        ...(docId === undefined ? {} : { docId }),
        ...(linkIds === undefined ? {} : { linkIds }),
        ...(proposal.draft.model === undefined ? {} : { model: proposal.draft.model }),
        ...(plan.secondRead === undefined ? {} : { secondRead: plan.secondRead }),
      },
      summary:
        plan.into === 'new-document'
          ? `published ${count} reviewed ${count === 1 ? 'page' : 'pages'} as the new document ${docId ?? '(id not reported)'}; one undo restores the document, links and records together`
          : `published ${count} reviewed ${count === 1 ? 'page' : 'pages'} as searchable text on the picture records; no document was created`,
      affected: affectedOf(outcome),
      ...undoOf(outcome),
    });
  };
}

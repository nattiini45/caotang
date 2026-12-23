/**
 * The `coherence.brief` port (coherence.md §5.3): build the review input for the scope, mint the brief that binds
 * its digest, revisions and variant, and answer with the exact extraction prompts for the host's own model.
 */

import { ok } from '@caotang/bus';
import { extractionOutputSchema } from '@caotang/coherence';

import { failure } from '../../errors.js';
import type { ToolPort } from '../../types.js';
import { FRAMING, NO_NAMES, type BriefPortOptions } from '../briefs.js';
import { buildReviewInput } from './scope.js';

export function coherenceBriefPort({ ledger }: BriefPortOptions): ToolPort {
  return (params, context) => {
    const built = buildReviewInput(context.state, params, context.withheld ?? NO_NAMES);
    if (!built.ok) return failure(built.error);
    const input = built.value;
    const record = ledger.mint({
      kind: 'coherence',
      focus: input.plan.scopeDocIds[0] ?? '',
      revision: input.revisions[input.plan.scopeDocIds[0] ?? ''] ?? 0,
      revisions: input.revisions,
      digest: input.digest,
      variant: input.variant,
    });
    const applyWith: Record<string, unknown> = {
      scope: params['scope'],
      ...(params['categories'] === undefined ? {} : { categories: params['categories'] }),
      ...(params['maxFindings'] === undefined ? {} : { maxFindings: params['maxFindings'] }),
      briefId: record.id,
    };
    return ok({
      data: {
        briefId: record.id,
        scope: { mode: (params['scope'] as { mode?: unknown }).mode, docIds: input.plan.scopeDocIds },
        outputSchema: extractionOutputSchema(input.plan.categories),
        categories: input.plan.categories,
        revisions: input.revisions,
        documents: input.prompts.map(({ docId, title, truncated, codexDropped, storyDropped, prompt }) => ({ docId, title, truncated, codexDropped, storyDropped, prompt })),
        expiresAt: new Date(record.expiresAt).toISOString(),
        framing: FRAMING,
        reply: 'Write the extraction JSON reply for each document prompt in the shape outputSchema describes. Then call coherence.apply with applyWith, extraction set to an object from each docId to its exact reply text, and no verification. coherence.apply parses the extraction, forms the review pairs and returns the exact verification prompts and their output schema. Write those replies and call coherence.apply again with the applyWith the verification phase returned, the same extraction and one verification reply per batch. Each reply over 16,384 characters is refused, never cut.',
        applyWith,
        applyTool: 'coherence.apply',
        droppedContext: input.prompts.flatMap((prompt) => [...prompt.codexDropped, ...prompt.storyDropped]),
      },
      summary: `a coherence review brief across ${input.prompts.length} ${input.prompts.length === 1 ? 'document' : 'documents'}: extraction prompts for your model, then coherence.apply. Nothing was written.`,
      affected: [],
    });
  };
}

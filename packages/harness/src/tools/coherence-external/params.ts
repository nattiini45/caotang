/**
 * The schemas of `coherence.brief` and `coherence.apply` and the response cap the apply phases fit their answers
 * into (coherence.md §5.3). The reply strings are model-facing and pinned by the schema tests.
 */

// i18n: model-facing

import { LLM_CATEGORIES } from '@caotang/coherence';

import { briefBaseParts } from '../../results.js';
import { param, type ObjectSpec } from '../../schema.js';
import { briefIdParam } from '../briefs.js';

export const COHERENCE_APPLY_RESPONSE_CAP = 32_000;

const categoriesParam = param.list('The review categories. Omit for all five.', param.choice('One category.', [...LLM_CATEGORIES]), { unique: true });
const maxFindingsParam = param.integer('The most findings to record. Defaults to 50; capped at 200.', { minimum: 1, maximum: 200 });
const scopeParam = param.object(
  'The review scope.',
  {
    mode: param.choice('Which documents to read.', ['doc', 'changed', 'full']),
    docIds: param.list('For mode "doc" only: the one document id to read.', param.string('A document id.', { nonBlank: true }), { maxItems: 1, unique: true }),
  },
  ['mode'],
);

export const coherenceBriefParams: ObjectSpec = param.object(
  'The coherence review scope and options.',
  { scope: scopeParam, categories: categoriesParam, maxFindings: maxFindingsParam },
  ['scope'],
);

export const coherenceApplyParams: ObjectSpec = param.object(
  'The extraction and verification replies, their scope and their brief.',
  {
    scope: scopeParam,
    categories: categoriesParam,
    maxFindings: maxFindingsParam,
    extraction: param.freeObject('Extraction replies by document id: each value is the exact JSON reply text for that document.'),
    verification: param.list('One exact verification JSON reply text per batch, in batch order.', param.string('One verification reply.')),
    briefId: briefIdParam('its source context'),
  },
  ['scope', 'extraction', 'briefId'],
);

const promptShape = param.object(
  'One exact model prompt.',
  {
    system: param.string('The system message.'),
    user: param.string('The user message.'),
    jsonSchemaHint: param.freeObject('The JSON schema hint.'),
  },
  ['system', 'user', 'jsonSchemaHint'],
);

export const coherenceBriefResult = param.object(
  'The extraction prompts a coherence review would send, and how to apply the replies.',
  {
    scope: param.freeObject('The resolved scope.'),
    outputSchema: param.freeObject('The JSON object shape each extraction reply must follow.'),
    categories: param.list('The categories reviewed.', param.string('One category.')),
    revisions: param.freeObject('Document revisions by id.'),
    documents: param.list(
      'One document in the review scope.',
      param.object(
        'One document extraction call.',
        {
          docId: param.string('The document id.'),
          title: param.string('The document title.'),
          truncated: param.boolean('Whether the focus text was truncated to the review budget.'),
          codexDropped: param.list('Codex entries left out by budget.', param.string('One entry.')),
          storyDropped: param.list('Story blocks left out by budget.', param.string('One block.')),
          prompt: promptShape,
        },
        ['docId', 'title', 'truncated', 'codexDropped', 'storyDropped', 'prompt'],
      ),
    ),
    ...briefBaseParts,
    applyTool: param.choice('The tool that applies the replies.', ['coherence.apply']),
  },
  ['scope', 'outputSchema', 'categories', 'revisions', 'documents', 'briefId', 'expiresAt', 'framing', 'reply', 'applyWith', 'applyTool', 'droppedContext'],
);

export const coherenceApplyResult = param.object(
  'Either the verification prompts, when none were sent yet, or the recorded review.',
  {
    phase: param.choice('Which answer this is.', ['verification', 'complete']),
    batches: param.list('Verification batches, when the answer phase is verification.', param.freeObject('One batch.')),
    outputSchema: param.freeObject('The JSON object shape each verification reply must follow, when the answer phase is verification.'),
    applyWith: param.freeObject('The arguments to send back with the verification replies, when the answer phase is verification.'),
    runId: param.string('The recorded run, when the answer phase is complete.'),
    status: param.choice('Whether the review finished.', ['complete', 'partial']),
    findingsUpserted: param.integer('How many findings the run recorded or refreshed.'),
    groups: param.list('The findings by group.', param.freeObject('One group.')),
    notes: param.list('What the review says aloud.', param.string('One note.')),
  },
  ['phase'],
);

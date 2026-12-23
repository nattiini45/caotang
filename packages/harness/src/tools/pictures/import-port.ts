/**
 * `pictures.import` (pictures.md §8.1): the async port that saves a staged picture into the project through
 * `asset.import`, resolving the placements the call names and holding the confirm card's rule itself, since
 * the bus command is write-auto for the writer's own imports.
 */

// i18n: model-facing

import { err, ok, type ExecutionOutcome } from '@caotang/bus';
import { PICTURE_LIMITS, type AssetTarget } from '@caotang/pictures';

import { refusal } from '../../errors.js';
import { param, type ObjectSpec } from '../../schema.js';
import type { AsyncToolPort } from '../../types.js';
import { listIn, record, textIn } from '../params-read.js';
import { writeAnswer } from '../result.js';
import { resolveTarget, targetParams } from './targets.js';

export const picturesImportParams: ObjectSpec = param.object(
  'The staged picture to save, and what to record about it.',
  {
    stagingId: param.string('The staging id the app gave the picture, from a drop, a paste or a tool result. It cannot be made up, and it can be used once.', { nonBlank: true, maxLength: 64 }),
    links: param.list(
      'Where to place the picture once it is saved, at most 50.',
      targetParams('One placement: the project, a binder item, or one paragraph of a document.'),
      { maxItems: 50 },
    ),
    caption: param.string(`The caption, at most ${PICTURE_LIMITS.caption} characters.`, { maxLength: PICTURE_LIMITS.caption }),
    alt: param.string(`The alt text, at most ${PICTURE_LIMITS.alt} characters.`, { maxLength: PICTURE_LIMITS.alt }),
    source: param.object(
      'Where the picture came from.',
      {
        kind: param.choice('How it arrived.', ['import', 'paste', 'mcp', 'scan', 'agent']),
        label: param.string(`A short label, at most ${PICTURE_LIMITS.label} characters.`, { maxLength: PICTURE_LIMITS.label }),
        server: param.string('The tool server that returned it, for kind mcp.', { maxLength: PICTURE_LIMITS.label }),
        tool: param.string('The tool that returned it, for kind mcp.', { maxLength: PICTURE_LIMITS.label }),
      },
      ['kind'],
    ),
  },
  ['stagingId'],
);

interface ImportedItem {
  readonly assetId?: unknown;
  readonly path?: unknown;
  readonly created?: unknown;
  readonly linkIds?: unknown;
}

export const importPort: AsyncToolPort = async (params, context) => {
  // The tool is a confirm card (pictures.md §8.1). Since the merge `asset.import` itself is write-auto (main: the writer's own import
  // asks nothing), so the bus no longer refuses an unconfirmed agent import; the port holds the card's rule itself.
  if (context.permission?.confirmed !== true && context.permission?.approvedPlan !== true) {
    return err(refusal('permission-denied', 'pictures.import saves a picture into the project only after the writer confirms it. Nothing was saved.', {
      target: 'pictures.import',
      correctiveHint: 'propose the import as a step the writer approves',
    }));
  }
  const links: AssetTarget[] = [];
  for (const [index, raw] of listIn(params['links']).entries()) {
    const target = resolveTarget(context.state, raw, `links[${index}]`);
    if (!target.ok) return err(target.error);
    links.push(target.value);
  }
  const command: Record<string, unknown> = {
    stagingId: textIn(params, 'stagingId'),
    ...(links.length === 0 ? {} : { links }),
    ...(typeof params['caption'] === 'string' ? { caption: params['caption'] } : {}),
    ...(typeof params['alt'] === 'string' ? { alt: params['alt'] } : {}),
    ...(params['source'] === undefined ? {} : { source: params['source'] }),
  };

  const applied = await context.dispatchAsync('asset.import', command);
  if (!applied.ok) return err(applied.error);
  const outcome: ExecutionOutcome = applied.value;
  const result = record(outcome.result);
  const first = (Array.isArray(result['items']) ? result['items'][0] : result) as ImportedItem | undefined;
  const created = first?.created === true;
  return ok(
    writeAnswer(
      outcome,
      {
        assetId: first?.assetId,
        path: first?.path,
        created,
        placements: first?.linkIds ?? [],
      },
      created ? `saved the picture as ${String(first?.assetId)}` : `the same picture was already in the project as ${String(first?.assetId)}`,
    ),
  );
};

/**
 * `pictures.attach` (pictures.md §8.1): one validated batch that places pictures (`asset.link`) and removes
 * placements (`asset.unlink`), each op checked against the links as the ops before it leave them, so a batch
 * that would place a picture twice or two cards on one item is refused whole. One undo group reverses it.
 */

// i18n: model-facing

import { err, ok, type CommandError, type ValidationSnapshot } from '@caotang/bus';
import { ASSET_LINK_ROLES, PICTURE_LIMITS, isAssetId, placeLink, removeLink, type ReadAssetLink } from '@caotang/pictures';

import { invalidParams } from '../../errors.js';
import { param, type ObjectSpec } from '../../schema.js';
import type { CallParams, PrepareFn, PreparedCall, PreparedCommand } from '../../types.js';
import { batchRefusal, checkCommand } from '../common.js';
import { listIn, record, textIn } from '../params-read.js';
import { PICTURE_BATCH_MAX } from './metadata.js';
import { linksIn, pictureRecordOf, resolveTarget, targetParams, unknownPicture } from './targets.js';

export const picturesAttachParams: ObjectSpec = param.object(
  'The placements to make and the placements to remove.',
  {
    attach: param.list(
      `Placements to make, at most ${PICTURE_BATCH_MAX}.`,
      param.object(
        'One picture, and where it goes.',
        {
          assetId: param.string('The picture id (a_…).', { nonBlank: true, maxLength: 64 }),
          to: targetParams('Where the picture goes: the project, a binder item, or one paragraph of a document.'),
          role: param.choice('What the placement is. A card is the one picture a binder item shows on its card. Default reference.', ASSET_LINK_ROLES),
          note: param.string(`A note about this placement, at most ${PICTURE_LIMITS.note} characters.`, { maxLength: PICTURE_LIMITS.note }),
        },
        ['assetId', 'to'],
      ),
      { maxItems: PICTURE_BATCH_MAX },
    ),
    detach: param.list(
      `Placement ids (l_…) to remove, at most ${PICTURE_BATCH_MAX}. The picture stays in the library.`,
      param.string('One placement id.', { nonBlank: true, maxLength: 64 }),
      { maxItems: PICTURE_BATCH_MAX },
    ),
  },
  [],
);

export function refineAttach(params: CallParams): CommandError | undefined {
  if (listIn(params['attach']).length + listIn(params['detach']).length > 0) return undefined;
  return invalidParams('pictures.attach has nothing to do: pass attach, detach or both', 'name a placement to make or to remove, then resend', 'params');
}

export const prepareAttach: PrepareFn = (params, context) => {
  const { state } = context;
  const detach = listIn(params['detach']);
  const attach = listIn(params['attach']);
  const failures: { target: string; error: CommandError }[] = [];
  const commands: PreparedCommand[] = [];
  const plan: { op: 'detach' | 'attach'; label: string }[] = [];
  // Each op is checked against the links as the ops before it leave them, so a batch that places a picture twice, or two cards on one item, is refused whole.
  let projected: readonly ReadAssetLink[] = linksIn(state);
  const seen = new Set<string>();

  for (const [index, raw] of detach.entries()) {
    const path = `detach[${index}]`;
    const linkId = typeof raw === 'string' ? raw : '';
    if (seen.has(linkId)) {
      failures.push({ target: path, error: invalidParams(`${path} repeats "${linkId}"`, 'name each placement once', path) });
      continue;
    }
    seen.add(linkId);
    const command = { linkId };
    const checked = checkCommand(context, 'asset.unlink', command, { manifest: { ...state.manifest, assetLinks: projected }, documents: state.documents } as ValidationSnapshot);
    if (!checked.ok) {
      failures.push({ target: path, error: checked.error });
      continue;
    }
    const removed = removeLink(projected, linkId);
    if (removed.ok) projected = removed.value.links as ReadAssetLink[];
    commands.push({ name: 'asset.unlink', params: command });
    plan.push({ op: 'detach', label: linkId });
  }

  for (const [index, raw] of attach.entries()) {
    const path = `attach[${index}]`;
    const item = record(raw);
    const assetId = textIn(item, 'assetId');
    if (!isAssetId(assetId) || pictureRecordOf(state, assetId) === undefined) {
      failures.push({ target: path, error: unknownPicture(assetId, `${path}.assetId`) });
      continue;
    }
    const target = resolveTarget(state, item['to'], `${path}.to`);
    if (!target.ok) {
      failures.push({ target: path, error: target.error });
      continue;
    }
    const command: Record<string, unknown> = {
      assetId,
      target: target.value,
      ...(typeof item['role'] === 'string' ? { role: item['role'] } : {}),
      ...(typeof item['note'] === 'string' && item['note'] !== '' ? { note: item['note'] } : {}),
    };
    const checked = checkCommand(context, 'asset.link', command, { manifest: { ...state.manifest, assetLinks: projected }, documents: state.documents } as ValidationSnapshot);
    if (!checked.ok) {
      failures.push({ target: path, error: checked.error });
      continue;
    }
    const placed = placeLink(projected, {
      assetId,
      target: target.value,
      ...(command['role'] === undefined ? {} : { role: command['role'] as (typeof ASSET_LINK_ROLES)[number] }),
    });
    if (placed.ok) projected = placed.value.links as ReadAssetLink[];
    commands.push({ name: 'asset.link', params: command });
    plan.push({ op: 'attach', label: assetId });
  }

  if (failures.length > 0) {
    return err(batchRefusal(failures, detach.length + attach.length, 'fix every listed entry and resend the whole call — nothing was written'));
  }

  return ok({
    commands,
    finish: (done) => {
      const placed = done
        .filter((entry) => entry.name === 'asset.link')
        .map((entry, index) => ({ assetId: plan.filter((step) => step.op === 'attach')[index]?.label, linkId: record(entry.outcome.result)['linkId'] }));
      const removed = done.filter((entry) => entry.name === 'asset.unlink').length;
      const group = done[0]?.outcome.undoGroupId;
      return ok({
        data: { placed, removed },
        summary: `placed ${placed.length} and removed ${removed} ${removed === 1 ? 'placement' : 'placements'}`,
        affected: done.flatMap((entry) => [...entry.outcome.affected]),
        ...(group === undefined ? {} : { undoGroupId: group }),
      });
    },
  } satisfies PreparedCall);
};

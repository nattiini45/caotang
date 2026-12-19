/**
 * `pictures.annotate` (pictures.md §8.1): one validated batch of `asset.setMeta` (a picture's caption, alt,
 * decorative flag and tags) and `asset.setLinkMeta` (a placement's note). Every item is checked through the
 * bus's validate before anything runs; one undo group reverses the batch.
 */

// i18n: model-facing

import { err, ok, type CommandError } from '@caotang/bus';
import { PICTURE_LIMITS, isAssetId, isLinkId } from '@caotang/pictures';

import { invalidParams } from '../../errors.js';
import { param, type ObjectSpec } from '../../schema.js';
import type { PrepareFn, PreparedCall, PreparedCommand } from '../../types.js';
import { batchRefusal, checkCommand } from '../common.js';
import { listIn, record, textIn } from '../params-read.js';
import { PICTURE_BATCH_MAX } from './metadata.js';
import { linksIn, pictureRecordOf } from './targets.js';

const TAGS_MAX = PICTURE_LIMITS.tags;

export const picturesAnnotateParams: ObjectSpec = param.object(
  'The pictures or placements to describe, and what to set on each.',
  {
    items: param.list(
      `One entry per picture or placement. At most ${PICTURE_BATCH_MAX} per call.`,
      param.object(
        'One picture (a_ id) or one placement (l_ id), and the fields to change. A field left out stays as it is.',
        {
          id: param.string('A picture id (a_…), or a placement id (l_…) for a note.', { nonBlank: true, maxLength: 64 }),
          caption: param.string(`The caption, at most ${PICTURE_LIMITS.caption} characters. An empty string clears it. Pictures only.`, { maxLength: PICTURE_LIMITS.caption }),
          alt: param.string(`The alt text, at most ${PICTURE_LIMITS.alt} characters: what the picture shows, for a reader who cannot see it. An empty string clears it. Pictures only.`, { maxLength: PICTURE_LIMITS.alt }),
          decorative: param.boolean('True marks the picture as decoration with no alt text to read; false clears the mark. Pictures only.'),
          tags: param.list(
            `The picture’s tags, replacing its current ones, at most ${TAGS_MAX}. An empty list clears them. Pictures only.`,
            param.string('One tag.', { nonBlank: true, maxLength: PICTURE_LIMITS.tagLength }),
            { maxItems: TAGS_MAX },
          ),
          note: param.string(`A placement’s note, at most ${PICTURE_LIMITS.note} characters. An empty string clears it. Placements only.`, { maxLength: PICTURE_LIMITS.note }),
        },
        ['id'],
      ),
      { minItems: 1, maxItems: PICTURE_BATCH_MAX },
    ),
  },
  ['items'],
);

const PICTURE_FIELDS = ['caption', 'alt', 'decorative', 'tags'] as const;

export const prepareAnnotate: PrepareFn = (params, context) => {
  const { state } = context;
  const items = listIn(params['items']);
  const failures: { target: string; error: CommandError }[] = [];
  const commands: PreparedCommand[] = [];
  const planned: { id: string; kind: 'picture' | 'placement'; fields: string[]; before: Record<string, unknown>; after: Record<string, unknown> }[] = [];
  const seen = new Set<string>();

  for (const [index, raw] of items.entries()) {
    const path = `items[${index}]`;
    const item = record(raw);
    const id = textIn(item, 'id');
    const refuse = (message: string, hint: string): void => {
      failures.push({ target: path, error: invalidParams(message, hint, `${path}.id`) });
    };
    if (seen.has(id)) {
      refuse(`${path} repeats "${id}", which an earlier item already changes`, 'send one entry for each picture or placement, with every field in it');
      continue;
    }
    seen.add(id);

    if (isAssetId(id)) {
      if (item['note'] !== undefined) {
        refuse(`${path}: a note belongs to a placement, not to the picture "${id}"`, 'use the placement’s l_ id from pictures.list to set its note');
        continue;
      }
      const patch: Record<string, unknown> = {};
      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      const current = pictureRecordOf(state, id);
      for (const field of PICTURE_FIELDS) {
        const value = item[field];
        if (value === undefined) continue;
        const stored = field === 'decorative' ? (value === true ? true : null) : Array.isArray(value) ? (value.length === 0 ? null : value) : value === '' ? null : value;
        patch[field] = stored;
        before[field] = current?.[field] ?? null;
        after[field] = stored;
      }
      if (Object.keys(patch).length === 0) {
        refuse(`${path} changes nothing for "${id}"`, 'name at least one of caption, alt, decorative or tags');
        continue;
      }
      const command = { assetId: id, patch };
      const checked = checkCommand(context, 'asset.setMeta', command);
      if (!checked.ok) {
        failures.push({ target: path, error: checked.error });
        continue;
      }
      commands.push({ name: 'asset.setMeta', params: command });
      planned.push({ id, kind: 'picture', fields: Object.keys(patch), before, after });
    } else if (isLinkId(id)) {
      if (PICTURE_FIELDS.some((field) => item[field] !== undefined) || item['note'] === undefined) {
        refuse(`${path}: a placement "${id}" carries only a note`, 'send note for a placement, or the picture’s a_ id for caption, alt, decorative and tags');
        continue;
      }
      const note = textIn(item, 'note');
      const command = { linkId: id, patch: { note: note === '' ? null : note } };
      const checked = checkCommand(context, 'asset.setLinkMeta', command);
      if (!checked.ok) {
        failures.push({ target: path, error: checked.error });
        continue;
      }
      commands.push({ name: 'asset.setLinkMeta', params: command });
      const held = linksIn(state).find((link) => link.id === id);
      planned.push({ id, kind: 'placement', fields: ['note'], before: { note: held?.note ?? null }, after: { note: command.patch.note } });
    } else {
      refuse(`${path}.id "${id}" is neither a picture id (a_…) nor a placement id (l_…)`, 'read the ids with pictures.list');
    }
  }

  if (failures.length > 0) {
    return err(batchRefusal(failures, items.length, 'fix every listed item and resend the whole call — nothing was written'));
  }

  return ok({
    commands,
    preview: { changes: planned.map(({ id, kind, before, after }) => ({ id, kind, before, after })) },
    finish: (done) => {
      const affected = done.flatMap((entry) => [...entry.outcome.affected]);
      const group = done[0]?.outcome.undoGroupId;
      return ok({
        data: { changed: planned.map(({ id, kind, fields }) => ({ id, kind, fields })) },
        summary: `described ${planned.length} ${planned.length === 1 ? 'item' : 'items'}`,
        affected,
        ...(group === undefined ? {} : { undoGroupId: group }),
      });
    },
  } satisfies PreparedCall);
};

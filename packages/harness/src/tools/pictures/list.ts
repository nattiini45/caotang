/**
 * `pictures.list` (pictures.md §8.1): the registry as text, narrowed by target or tag and cut to the answer
 * cap by whole pictures. Reads through the read rules, so a withheld part's placements and uses are left out.
 */

// i18n: model-facing

import { describePictureUse, err, ok, picturesUsesSnapshot, type ValidationSnapshot } from '@caotang/bus';
import { PICTURE_LIMITS, collectUses, displaySizeOf, linksToAsset, type ReadAssetRecord } from '@caotang/pictures';
import type { ProjectState } from '@caotang/store';

import { resolveNode } from '../../resolve.js';
import { param, type ObjectSpec } from '../../schema.js';
import { charBudget } from '../../tokens.js';
import type { PrepareFn } from '../../types.js';
import { readAnswer } from '../result.js';
import { LIST_CAP } from './metadata.js';
import { NO_HIDDEN, pictureView, withheldPictures } from './read-rules.js';
import { describeTarget, linksIn, recordsOf } from './targets.js';
import { lead } from './text.js';

const LIST_LIMIT_MAX = 100;
const LIST_LIMIT_DEFAULT = 25;

export const picturesListParams: ObjectSpec = param.object(
  'Which pictures to list.',
  {
    target: param.string('Only pictures placed at this document or folder (a title or an id, a paragraph of it counting), or "project" for the project as a whole.', { nonBlank: true }),
    tag: param.string('Only pictures carrying this tag.', { nonBlank: true, maxLength: PICTURE_LIMITS.tagLength }),
    limit: param.integer(`At most this many pictures, default ${LIST_LIMIT_DEFAULT}.`, { minimum: 1, maximum: LIST_LIMIT_MAX }),
  },
  [],
);

function summaryOfPicture(state: ProjectState, picture: ReadAssetRecord, uses: ReturnType<typeof collectUses>, snapshot: ValidationSnapshot): Readonly<Record<string, unknown>> {
  const links = linksToAsset(linksIn(state), picture.id).map((link) => ({
    id: link.id,
    role: link.role,
    target: describeTarget(state, link.target),
    ...(link.note === undefined ? {} : { note: lead(link.note, 200) }),
  }));
  const others = (uses.get(picture.id) ?? []).filter((use) => use.kind !== 'link').map((use) => describePictureUse(snapshot, use));
  return {
    id: picture.id,
    mime: picture.mime,
    bytes: picture.bytes,
    // The size the writer sees: the encoded size turned by the record's orientation (pictures.md §2.1).
    ...(displaySizeOf(picture) ?? {}),
    ...(picture.caption === undefined ? {} : { caption: picture.caption }),
    ...(picture.alt === undefined ? {} : { alt: picture.alt }),
    ...(picture.decorative === true ? { decorative: true } : {}),
    ...(picture.tags === undefined || picture.tags.length === 0 ? {} : { tags: picture.tags }),
    ...(picture.source?.label === undefined ? {} : { source: picture.source.label }),
    ...(picture.transcription?.text === undefined ? {} : { transcribed: true }),
    links,
    ...(others.length === 0 ? {} : { uses: others }),
  };
}

export const prepareList: PrepareFn = (params, context) => {
  // Read through the read rules: a withheld node's placements and uses are not listed, and a picture only they hold is not either.
  const view = pictureView(context.state, context.withheld ?? NO_HIDDEN);
  const heldPictures = withheldPictures(context.state, view);
  const state = view;
  const wantedTag = typeof params['tag'] === 'string' ? params['tag'].trim().toLowerCase() : undefined;
  const limit = typeof params['limit'] === 'number' ? params['limit'] : LIST_LIMIT_DEFAULT;

  let scope: { readonly project: true } | { readonly nodeId: string } | undefined;
  if (typeof params['target'] === 'string') {
    if (params['target'].trim().toLowerCase() === 'project') scope = { project: true };
    else {
      const node = resolveNode(state, params['target'], () => true, 'binder item', 'params.target');
      if (!node.ok) return err(node.error);
      scope = { nodeId: node.value.id };
    }
  }

  const snapshot: ValidationSnapshot = state;
  const uses = collectUses(picturesUsesSnapshot(snapshot));
  const placedAt = (picture: ReadAssetRecord): boolean => {
    if (scope === undefined) return true;
    if ('project' in scope) {
      return linksToAsset(linksIn(state), picture.id).some((link) => link.target.kind === 'project') || (uses.get(picture.id) ?? []).some((use) => use.kind === 'cover');
    }
    const { nodeId } = scope;
    const linked = linksToAsset(linksIn(state), picture.id).some((link) => (link.target as { nodeId?: string }).nodeId === nodeId);
    return linked || (uses.get(picture.id) ?? []).some((use) => (use.kind === 'inline' || use.kind === 'shot' || use.kind === 'comic-panel') && use.nodeId === nodeId);
  };

  const matching = recordsOf(state).filter(
    (picture) => !heldPictures.has(picture.id) && placedAt(picture) && (wantedTag === undefined || (picture.tags ?? []).some((tag) => tag.toLowerCase() === wantedTag)),
  );

  // The cap is on the whole answer, so pictures are added whole until the budget is spent and the rest is counted, never cut mid-picture.
  const budget = charBudget(LIST_CAP) - 600;
  const shown: Readonly<Record<string, unknown>>[] = [];
  let spent = 0;
  for (const picture of matching.slice(0, limit)) {
    const entry = summaryOfPicture(state, picture, uses, snapshot);
    const size = JSON.stringify(entry).length;
    if (spent + size > budget && shown.length > 0) break;
    shown.push(entry);
    spent += size;
  }
  const omitted = matching.length - shown.length;
  const notes = omitted > 0 ? [`${omitted} of ${matching.length} matching pictures are not shown; narrow the list with target or tag, or ask again with a smaller limit`] : [];
  if (heldPictures.size > 0) notes.push(`${heldPictures.size} ${heldPictures.size === 1 ? 'picture is' : 'pictures are'} withheld from the agent by a rule and left out of this answer.`);

  return ok({
    commands: [],
    finish: () =>
      ok(
        readAnswer(
          { pictures: shown, total: matching.length, shown: shown.length, omitted, library: recordsOf(state).length - heldPictures.size, ...(heldPictures.size === 0 ? {} : { withheld: heldPictures.size }) },
          matching.length === 0 ? 'no pictures match' : `${shown.length} of ${matching.length} ${matching.length === 1 ? 'picture' : 'pictures'}`,
          notes,
        ),
      ),
  });
};

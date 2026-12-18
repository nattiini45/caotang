/**
 * `pictures.place` (pictures.md §8.1): insert a picture into a document's body as an inline Markdown image
 * before or after the paragraph a quote names, through the never-exposed `editor.insert` primitive under the
 * confirmation's grant. The card shows a ghost of the result; a document that moved on is refused.
 */

// i18n: model-facing

import { err, ok } from '@caotang/bus';
import { ASSETS_DIR, PLACEMENT_SIZES, assetFileName, encodePlacementTitle, isAssetId, paragraphBlocks, type PictureMime } from '@caotang/pictures';

import { invalidParams, refusal } from '../../errors.js';
import { resolveNode, DOCUMENT } from '../../resolve.js';
import { param, type ObjectSpec } from '../../schema.js';
import type { PrepareFn, PreparedCall } from '../../types.js';
import { checkCommand } from '../common.js';
import { textIn } from '../params-read.js';
import { writeAnswer } from '../result.js';
import { QUOTE_MAX } from './metadata.js';
import { findParagraph, pictureRecordOf, unknownPicture } from './targets.js';
import { altOf, lead } from './text.js';

export const picturesPlaceParams: ObjectSpec = param.object(
  'The picture, the document and the paragraph it goes beside.',
  {
    assetId: param.string('The picture id (a_…).', { nonBlank: true, maxLength: 64 }),
    doc: param.string('The prose document: a title, or an id.', { nonBlank: true }),
    anchor: param.string(`A short quote from the paragraph the picture goes beside, at most ${QUOTE_MAX} characters, exactly as the document reads. It must fit one paragraph only.`, {
      nonBlank: true,
      maxLength: QUOTE_MAX,
    }),
    position: param.choice('Before or after that paragraph. Default after.', ['before', 'after'], { default: 'after' }),
    size: param.choice('How large it prints. Default full.', PLACEMENT_SIZES),
    revision: param.integer('The revision of the document you read the quote from, when you have one. The call is refused if the document has moved on.', { minimum: 0 }),
  },
  ['assetId', 'doc', 'anchor'],
);

const PROSE_REFUSED_KINDS: ReadonlySet<string> = new Set(['screenplay', 'branching']);

export const preparePlace: PrepareFn = (params, context) => {
  const { state } = context;
  const assetId = textIn(params, 'assetId');
  const picture = isAssetId(assetId) ? pictureRecordOf(state, assetId) : undefined;
  if (picture === undefined) return err(unknownPicture(assetId, 'params.assetId'));

  const node = resolveNode(state, textIn(params, 'doc'), DOCUMENT, 'document', 'params.doc');
  if (!node.ok) return err(node.error);
  if (node.value.kind !== undefined && PROSE_REFUSED_KINDS.has(node.value.kind)) {
    return err(invalidParams(`"${node.value.title}" is a ${node.value.kind}, which has no inline pictures`, 'place the picture on a prose document, or attach it to this one with pictures.attach', 'params.doc'));
  }

  const found = findParagraph(state, node.value, textIn(params, 'anchor'), 'params.anchor');
  if (!found.ok) return err(found.error);
  const { block, body, revision } = found.value;

  // The revision the call was written against: a document that has moved on is refused here, before any card, and the same number
  // rides on the insert so the bus refuses it again if the body changes between this check and the write.
  if (typeof params['revision'] === 'number' && params['revision'] !== revision) {
    return err(
      refusal('revision-conflict', `"${node.value.title}" is at revision ${revision}, not ${params['revision']}, so the quote may no longer sit where you read it`, {
        target: 'params.revision',
        correctiveHint: 'read the document again with doc.read, quote the paragraph from what it holds now, and resend',
      }),
    );
  }

  const decorative = picture.decorative === true;
  const alt = decorative ? '' : altOf(picture.alt ?? picture.caption ?? '');
  const size = typeof params['size'] === 'string' ? (params['size'] as (typeof PLACEMENT_SIZES)[number]) : undefined;
  const title = encodePlacementTitle({ caption: altOf(picture.caption ?? ''), ...(size === undefined ? {} : { size }), decorative });
  const file = assetFileName(picture.id, picture.mime as PictureMime);
  const markdown = `![${alt}](../${ASSETS_DIR}/${file}${title === null ? '' : ` "${title}"`})`;

  const before = params['position'] === 'before';
  const offset = before ? block.start : block.end;
  const inserted = before ? `${markdown}\n\n` : `\n\n${markdown}`;
  const command = { docId: node.value.id, offset, text: inserted, expectedRevision: revision };

  // The bus's own validate, so a refusal is the one the write would have made.
  const checked = checkCommand(context, 'editor.insert', command);
  if (!checked.ok) return err(checked.error);

  const neighbour = before ? paragraphBlocks(body)[block.ordinal - 1] : paragraphBlocks(body)[block.ordinal + 1];
  const ghost = {
    kind: 'inline-image',
    position: before ? 'before' : 'after',
    markdown,
    paragraph: lead(block.text, 160),
    ...(neighbour === undefined ? {} : { neighbour: lead(neighbour.text, 80) }),
  };

  return ok({
    commands: [{ name: 'editor.insert', params: command, inherit: 'write-confirm' }],
    preview: {
      doc: { id: node.value.id, title: node.value.title },
      picture: { id: picture.id, ...(picture.caption === undefined ? {} : { caption: picture.caption }), ...(alt === '' ? {} : { alt }) },
      revision,
      ghost,
    },
    finish: (done) => {
      const outcome = done[0]?.outcome;
      return ok(
        writeAnswer(
          outcome,
          { doc: { id: node.value.id, title: node.value.title }, picture: picture.id, position: ghost.position, inserted: markdown },
          `placed ${picture.id} ${ghost.position} a paragraph of "${node.value.title}"`,
        ),
      );
    },
  } satisfies PreparedCall);
};

/**
 * Where a picture placement goes: the target params list, attach and import share (`targetParams`), the
 * resolution of a target to the store's `AssetTarget` (`resolveTarget`) and the paragraph search a quote
 * anchors (`findParagraph`), plus the record readers and the words a stored target reads as
 * (`describeTarget`). Pure over the project state; the bus validates the target the params became.
 */

// i18n: model-facing

import { err, ok, type CommandError, type Result } from '@caotang/bus';
import {
  captureParagraphAnchor,
  normalizeBlockText,
  paragraphBlocks,
  type AssetTarget,
  type ParagraphBlock,
  type ReadAssetLink,
  type ReadAssetRecord,
} from '@caotang/pictures';
import { getBody, getRevision, type ProjectState, type TreeNode } from '@caotang/store';

import { invalidParams, notFound, refusal } from '../../errors.js';
import { resolveNode, DOCUMENT, TARGET } from '../../resolve.js';
import { param, type TaggedSpec } from '../../schema.js';
import { titleOf } from '../common.js';
import { record, textIn } from '../params-read.js';
import { docOrFolderParam } from '../schema-parts.js';
import { QUOTE_MAX } from './metadata.js';
import { lead } from './text.js';

/** The project's picture records, as the registry holds them. */
export const recordsOf = (state: ProjectState): readonly ReadAssetRecord[] => (state.manifest.assets ?? []) as readonly ReadAssetRecord[];
/** The project's picture placements, as the registry holds them. */
export const linksIn = (state: ProjectState): readonly ReadAssetLink[] => (state.manifest.assetLinks ?? []) as readonly ReadAssetLink[];

export function targetParams(what: string): TaggedSpec {
  return param.tagged(what, 'kind', {
    project: param.object('The project as a whole.', {}),
    node: param.object('One binder item.', {
      doc: docOrFolderParam,
    }, ['doc']),
    paragraph: param.object('One paragraph of a document, named by a quote from it.', {
      doc: param.string('The document: a title, or an id.', { nonBlank: true }),
      anchor: param.string(`A short quote from the paragraph, at most ${QUOTE_MAX} characters, exactly as the document reads. It must fit one paragraph only.`, {
        nonBlank: true,
        maxLength: QUOTE_MAX,
      }),
    }, ['doc', 'anchor']),
  });
}

export interface FoundParagraph {
  readonly block: ParagraphBlock;
  readonly body: string;
  readonly revision: number;
  readonly node: TreeNode;
}

/**
 * The one paragraph a quote names. A quote the whole of one paragraph wins over longer paragraphs that merely contain it; otherwise it
 * must be inside exactly one. More than one is refused with every paragraph it fits, because picking one is a guess the writer would
 * find out about only when the picture sat in the wrong place.
 */
export function findParagraph(state: ProjectState, node: TreeNode, quote: string, path: string): Result<FoundParagraph, CommandError> {
  const body = getBody(state, node.id);
  const wanted = normalizeBlockText(quote);
  if (wanted === '') return err(invalidParams(`${path} must not be blank`, 'quote a few words from the paragraph', path));
  const blocks = paragraphBlocks(body);
  const whole = blocks.filter((block) => normalizeBlockText(block.text) === wanted);
  const inside = whole.length > 0 ? whole : blocks.filter((block) => normalizeBlockText(block.text).includes(wanted));
  const first = inside[0];
  if (first === undefined) {
    return err(
      notFound(
        `no paragraph of "${node.title}" contains "${lead(quote, 60)}"`,
        'read the document with doc.read and quote words from one paragraph exactly as they appear; a quote cannot span two paragraphs',
        path,
      ),
    );
  }
  if (inside.length > 1) {
    return err(
      refusal('invalid-params', `"${lead(quote, 60)}" fits ${inside.length} paragraphs of "${node.title}": ${inside.map((block) => `paragraph ${block.ordinal + 1} (“${lead(block.text, 50)}”)`).join(', ')}. It was not guessed.`, {
        target: path,
        correctiveHint: 'quote more of the paragraph you mean, enough to tell it from the others',
        details: { candidates: inside.map((block) => ({ paragraph: block.ordinal + 1, lead: lead(block.text, 80) })) },
      }),
    );
  }
  return ok({ block: first, body, revision: getRevision(state, node.id), node });
}

export function resolveTarget(state: ProjectState, raw: unknown, path: string): Result<AssetTarget, CommandError> {
  const spec = record(raw);
  switch (spec['kind']) {
    case 'project':
      return ok({ kind: 'project' });
    case 'node': {
      const node = resolveNode(state, textIn(spec, 'doc'), TARGET, 'document or folder', `${path}.doc`);
      return node.ok ? ok({ kind: 'node', nodeId: node.value.id }) : err(node.error);
    }
    case 'paragraph': {
      const node = resolveNode(state, textIn(spec, 'doc'), DOCUMENT, 'document', `${path}.doc`);
      if (!node.ok) return err(node.error);
      const found = findParagraph(state, node.value, textIn(spec, 'anchor'), `${path}.anchor`);
      if (!found.ok) return found;
      const anchor = captureParagraphAnchor(found.value.body, found.value.block.start, found.value.revision);
      if (anchor === undefined) return err(notFound(`"${node.value.title}" has no text to anchor a picture to`, 'place the picture on the document itself with kind "node"', path));
      return ok({ kind: 'paragraph', nodeId: node.value.id, anchor });
    }
    default:
      return err(invalidParams(`${path}.kind must be project, node or paragraph`, 'name where the picture goes', `${path}.kind`));
  }
}

/** A stored target in the words the model reads: the node by title, a paragraph by its quote. */
export function describeTarget(state: ProjectState, target: ReadAssetLink['target']): Readonly<Record<string, unknown>> {
  const shape = target as { kind: string; nodeId?: string; anchor?: { exact?: string }; orphaned?: true; moved?: true };
  if (shape.kind === 'project') return { kind: 'project' };
  if (shape.nodeId === undefined) return { kind: shape.kind };
  const doc = { id: shape.nodeId, title: titleOf(state, shape.nodeId) };
  if (shape.kind === 'node') return { kind: 'node', doc };
  return {
    kind: shape.kind,
    doc,
    ...(typeof shape.anchor?.exact === 'string' ? { quote: lead(shape.anchor.exact, 80) } : {}),
    ...(shape.orphaned === true ? { orphaned: true } : {}),
    ...(shape.moved === true ? { moved: true } : {}),
  };
}

export const pictureRecordOf = (state: ProjectState, assetId: string): ReadAssetRecord | undefined => recordsOf(state).find((candidate) => candidate.id === assetId);

export function unknownPicture(assetId: string, path: string): CommandError {
  return notFound(`there is no picture "${assetId}"`, 'read the ids with pictures.list', path);
}

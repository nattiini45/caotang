/**
 * The picture tools' names, spec limits and registry metadata rows (pictures.md §8.1). `metadata.ts` joins the
 * names into `ToolName` and the rows into the registry table; the params, ports and descriptions read the limits
 * from here, so the number a sentence states and the number the schema enforces are one.
 */

// i18n: model-facing

import type { ToolMetadata } from '../../metadata.js';
import { AUTO_SENTENCE, CONFIRM_SENTENCE } from '../row-text.js';

export const PICTURE_TOOL_NAMES = [
  'pictures.list',
  'pictures.view',
  'pictures.annotate',
  'pictures.attach',
  'pictures.import',
  'pictures.place',
  'pictures.transcribe',
] as const;

export type PictureToolName = (typeof PICTURE_TOOL_NAMES)[number];

/** A metadata row in `ToolMetadata`'s shape, named by a picture tool until `metadata.ts` adds the names to `ToolName`. */
export type PictureToolMetadata = Omit<ToolMetadata, 'name' | 'targets'> & { readonly name: PictureToolName };

/** pictures.md §8.1: a view is at most four pictures, at most 1,568 px on the long side. */
export const VIEW_MAX_PICTURES = 4;
export const VIEW_MAX_EDGE = 1568;
/** pictures.md §8.1: an annotate or attach batch is at most 50. */
export const PICTURE_BATCH_MAX = 50;

/** The response cap pictures.list fits its entries into. */
export const LIST_CAP = 6000;
/** The longest quote a paragraph anchor may be pinned by. */
export const QUOTE_MAX = 200;

export const PICTURE_TOOL_METADATA: readonly PictureToolMetadata[] = [
  {
    name: 'pictures.list',
    risk: 'read',
    undoable: false,
    response_token_cap: LIST_CAP,
    descriptionVersion: 1,
    description:
      'List the project’s pictures from its registry: id, caption, alt text, tags, size, where each is placed (placements with their ids, notes and, for a paragraph, the quote it is pinned to) and its other uses. Narrow it by target (a document or folder title or id, or "project") or by tag. Text only: it never shows the picture itself, use pictures.view for that. Read-only. At most 100 per call; a long answer is cut and says how many it left out, so narrow it with target or tag.',
    surface: 'extension',
    load: 'deferred',
    keywords: ['picture', 'image', 'asset', 'registry', 'placement', 'caption', 'alt'],
  },
  {
    name: 'pictures.view',
    risk: 'read',
    undoable: false,
    response_token_cap: 1500,
    descriptionVersion: 1,
    description:
      'Look at one to four pictures by id. When the active model accepts images, they are attached to the next message as the pictures themselves, at most 1568 px on the long side. Otherwise you get each picture’s caption, alt text and transcription as text, with a note that you are not seeing the picture. A host that cannot resize sends a picture only when its stored bytes are already within the limits, and refuses a larger one with its size and what to do; it never says it shrank a picture it did not. Read-only. Read the ids with pictures.list.',
    surface: 'extension',
    load: 'deferred',
    keywords: ['picture', 'image', 'look', 'see', 'caption', 'transcription'],
  },
  {
    name: 'pictures.annotate',
    risk: 'write-auto',
    undoable: true,
    response_token_cap: 1000,
    descriptionVersion: 1,
    description: `Set or clear the caption, alt text, decorative flag and tags of pictures, or the note of a placement, in one batch of at most ${PICTURE_BATCH_MAX} items. Pass a picture id (a_…) for caption, alt, decorative and tags, or a placement id (l_…) for its note; an empty string, an empty list or false clears a field. The whole batch is checked first, so one bad item writes nothing, and one Undo reverses it. ${AUTO_SENTENCE}`,
    surface: 'extension',
    load: 'deferred',
    keywords: ['picture', 'image', 'caption', 'alt', 'tags', 'note', 'decorative', 'describe'],
  },
  {
    name: 'pictures.attach',
    risk: 'write-auto',
    undoable: true,
    response_token_cap: 1000,
    descriptionVersion: 1,
    description: `Place pictures on the project, on a binder item or on one paragraph of a document, and remove placements by id: at most ${PICTURE_BATCH_MAX} of each per call. A paragraph is named by a short quote from it, and a quote that fits more than one paragraph is refused with the paragraphs it fits, so quote more of the one you mean. The whole batch is checked first, and one Undo reverses it. ${AUTO_SENTENCE}`,
    surface: 'extension',
    load: 'deferred',
    keywords: ['picture', 'image', 'attach', 'link', 'unlink', 'place', 'card', 'reference', 'paragraph'],
  },
  {
    name: 'pictures.import',
    risk: 'write-confirm',
    undoable: true,
    response_token_cap: 600,
    descriptionVersion: 1,
    description: `Save a picture the app has already staged (a drop, a paste or an image a tool returned) into the project by its staging id, with an optional caption, alt text, source and placements. It cannot make or fetch bytes, and an unknown or already-used staging id is refused. ${CONFIRM_SENTENCE}`,
    surface: 'extension',
    load: 'deferred',
    keywords: ['picture', 'image', 'import', 'staged', 'save', 'upload'],
  },
  {
    name: 'pictures.place',
    risk: 'write-confirm',
    undoable: true,
    response_token_cap: 800,
    descriptionVersion: 1,
    description: `Insert a picture into a document’s body as an inline image, before or after the paragraph a quote names. The card shows a ghost of the result, nothing is written until the writer confirms, and a document that changed since the call was prepared is refused. One Undo restores the body. ${CONFIRM_SENTENCE}`,
    surface: 'extension',
    load: 'deferred',
    keywords: ['picture', 'image', 'inline', 'insert', 'place', 'figure', 'illustration'],
  },
  {
    name: 'pictures.transcribe',
    risk: 'write-confirm',
    undoable: true,
    response_token_cap: 1200,
    descriptionVersion: 1,
    description: `Transcribe one to 100 handwritten page pictures by id. The card shows the pages, output target, language, request batches and cost before anything is sent. into is new-document by default, or searchable to keep the text only on the picture records. language is an optional hint. secondRead names another vision route explicitly as {profileId, model?}; never use it to repeat the primary route silently. Generated pages stay unreviewed until the writer selects and edits them in the review gate, then one command publishes the batch and one Undo reverses it. ${CONFIRM_SENTENCE}`,
    surface: 'extension',
    load: 'deferred',
    keywords: ['picture', 'image', 'transcribe', 'handwriting', 'handwritten', 'ocr', 'text', 'page'],
  },
];

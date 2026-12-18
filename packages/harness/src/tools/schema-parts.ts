/**
 * Fragments of model-facing params that more than one tool declares — a document reference, a
 * vocabulary id, a picture id, the keyword list item. Declared once here, so the schema text and
 * the limits a second tool would copy cannot drift from the first. The words are model-facing and
 * pinned by the schema tests, so they are the tools' own descriptions unchanged.
 */

import { param } from '../schema.js';

/** The longest id a tool accepts inline in a param (a picture id, a staging id, an asset id). */
export const ID_CHARS_MAX = 64;

/** project-format §2: at most 32 keywords per node, each at most 64 characters. */
export const KEYWORDS_MAX = 32;
export const KEYWORD_CHARS_MAX = 64;

/** One keyword of a keyword list. */
export const keywordParam = param.string('One keyword.', { nonBlank: true, maxLength: KEYWORD_CHARS_MAX });

/** A document, by title or id: reads and notes writes name it this way. */
export const docParam = param.string('The document: a title, or an id. An ambiguous title lists its candidates.', { nonBlank: true });

/** A document or folder, by title or id: the metadata writes and picture targets name it this way. */
export const docOrFolderParam = param.string('The document or folder: a title, or an id. An ambiguous title lists its candidates.', { nonBlank: true });

/** A status id from the project vocabulary. */
export const statusParam = param.string('A status id from the project vocabulary.', { nonBlank: true });

/** A label id from the project vocabulary. */
export const labelParam = param.string('A label id from the project vocabulary.', { nonBlank: true });

/** A picture id (a_…), named as a field of a params object. */
export const pictureIdParam = param.string('The picture id (a_…).', { nonBlank: true, maxLength: ID_CHARS_MAX });

/** One picture id (a_…) of a list of pictures or pages. */
export const pictureIdItem = param.string('One picture id.', { nonBlank: true, maxLength: ID_CHARS_MAX });

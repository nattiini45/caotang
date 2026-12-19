/**
 * `pictures.transcribe`'s params and the limits its estimate and second read are bounded by (pictures.md §8.4).
 */

// i18n: model-facing

import { ASSET_TRANSCRIBE_INTO, ASSET_TRANSCRIBE_PAGES_MAX } from '@caotang/bus';

import { param, type ObjectSpec } from '../../schema.js';
import { pictureIdItem } from '../schema-parts.js';

/** pictures.md §8.4 step 1: more than 20 selected pages is a warning on the plan card. */
export const TRANSCRIPTION_LARGE_BATCH_PAGES = 20;

/** The output estimate per page per read (§8.4's "one vision call per page, ×2 with a second read"). */
export const TRANSCRIPTION_OUTPUT_TOKENS_PER_PAGE = 1200;

/** The second read's route: a provider profile id of at most this many characters. */
export const TRANSCRIPTION_SECOND_READ_PROFILE_MAX = 128;

/** The second read's optional model name: at most this many characters. */
export const TRANSCRIPTION_SECOND_READ_MODEL_MAX = 200;

/** `pictures.transcribe`'s params (pictures.md §8.4: `{assetIds[], into?, language?, secondRead?}`). */
export const transcriptionParams: ObjectSpec = param.object(
  'The handwritten pages to transcribe, and where the reviewed text goes.',
  {
    assetIds: param.list(
      `One to ${ASSET_TRANSCRIBE_PAGES_MAX} picture ids (a_…), each page named once.`,
      pictureIdItem,
      { minItems: 1, maxItems: ASSET_TRANSCRIBE_PAGES_MAX, unique: true },
    ),
    into: param.choice('Where the reviewed pages go once approved: a new Research document, or searchable text on the picture records.', [...ASSET_TRANSCRIBE_INTO], { default: 'new-document' }),
    language: param.string('The language of the handwriting, overriding the project language. A hint only: the transcription never corrects the text to match it.', { nonBlank: true, maxLength: 64 }),
    secondRead: param.object(
      'A second read on another vision route, to highlight the word-level disagreements for review. Omit it for one read. The agent loop checks this route’s vision capability and runs it as its own pinned, budgeted model call; nothing is merged automatically.',
      {
        profileId: param.string('The provider profile the second read runs on.', { nonBlank: true, maxLength: TRANSCRIPTION_SECOND_READ_PROFILE_MAX }),
        model: param.string('A model on that profile. Omit for the profile’s default.', { nonBlank: true, maxLength: TRANSCRIPTION_SECOND_READ_MODEL_MAX }),
      },
      ['profileId'],
    ),
  },
  ['assetIds'],
);

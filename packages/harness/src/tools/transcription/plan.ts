/**
 * The staged plan for a `pictures.transcribe` call: param validation, the pages and their `expect` guards, the
 * batching, the cost estimate and the card's warnings. Pure: no model call, no file read, nothing written.
 */

import { ASSET_TRANSCRIBE_INTO, ASSET_TRANSCRIBE_PAGES_MAX, err, ok, type CommandError, type Result } from '@caotang/bus';
import { tokensForChars } from '@caotang/codex';
import { assetFileName, isAssetId, type AssetTranscription, type PictureMime, type ReadAssetRecord } from '@caotang/pictures';
import type { ProjectState } from '@caotang/store';

import { invalidParams, limitExceeded, notFound } from '../../errors.js';
import type { CallParams } from '../../types.js';
import { isRecord } from '../../util.js';
import { buildTranscriptionPrompt, planTranscriptionBatches, type TranscriptionRequestBatch } from '../transcription-model.js';
import {
  TRANSCRIPTION_LARGE_BATCH_PAGES,
  TRANSCRIPTION_OUTPUT_TOKENS_PER_PAGE,
  TRANSCRIPTION_SECOND_READ_MODEL_MAX,
  TRANSCRIPTION_SECOND_READ_PROFILE_MAX,
} from './params.js';
import type {
  PictureTranscriptionHost,
  PictureTranscriptionPagePlan,
  PictureTranscriptionPlan,
  TranscriptionEstimate,
  TranscriptionInto,
  TranscriptionSecondRead,
  TranscriptionWarning,
} from './types.js';

/** A deep copy of the `expect` guard, so a later mutation of the record cannot alter the staged plan. */
const copyOfExpect = (transcription: AssetTranscription | undefined): AssetTranscription | null =>
  transcription === undefined ? null : (JSON.parse(JSON.stringify(transcription)) as AssetTranscription);

/**
 * The conservative per-image token rule, matching the gateway's `imageTokens` on an unknown route
 * (gateway parts.ts): with known display dimensions, the larger of the per-pixel rule `ceil(w·h/750)` and the tile
 * rule `85 + 170·ceil(w/512)·ceil(h/512)`; without dimensions, `ceil(bytes/64)`.
 */
function imageTokensEstimate(page: PictureTranscriptionPagePlan): number {
  if (page.width !== undefined && page.height !== undefined) {
    return Math.max(
      Math.ceil((page.width * page.height) / 750),
      85 + 170 * Math.ceil(page.width / 512) * Math.ceil(page.height / 512),
    );
  }
  return Math.ceil(page.bytes / 64);
}

function estimateOf(
  pages: readonly PictureTranscriptionPagePlan[],
  batches: readonly TranscriptionRequestBatch[],
  language: string,
  vocabulary: readonly string[],
  reads: number,
): TranscriptionEstimate {
  const byId = new Map(pages.map((page) => [page.assetId, page]));
  let promptTokens = 0;
  for (const batch of batches) {
    // The exact prompt text the request carries, plus each page's image estimate.
    promptTokens += tokensForChars(buildTranscriptionPrompt({ pages: batch.pages, language, vocabulary }).length);
    for (const assetId of batch.pages) {
      promptTokens += imageTokensEstimate(byId.get(assetId) ?? { assetId, file: '', bytes: 0, expect: null });
    }
  }
  promptTokens *= reads;
  return {
    requests: batches.length * reads,
    maxRequests: pages.length * reads,
    promptTokens,
    outputTokens: pages.length * TRANSCRIPTION_OUTPUT_TOKENS_PER_PAGE * reads,
  };
}

const DECLARED_KEYS: readonly string[] = ['assetIds', 'into', 'language', 'secondRead'];

/**
 * A conservative English check for the `non-english` warning: only `en` or `en-…` counts (BCP-47, with `_` read
 * as `-`); every other tag warns. No age or script is inferred from the tag.
 */
const isEnglishHint = (language: string): boolean => {
  const tag = language.trim().toLowerCase().replace(/_/g, '-');
  return tag === 'en' || tag.startsWith('en-');
};

/**
 * Stage the plan for a `pictures.transcribe` call. Pure and synchronous: it validates the params robustly (even
 * before any registry preflight), reads the records and the codex, and freezes the `expect` guards — no model call,
 * no file read, nothing written. A non-vision route is refused up front, naming the setting (pictures.md §8.4 step 1).
 */
export function stageTranscriptionPlan(
  params: CallParams,
  state: ProjectState,
  host: PictureTranscriptionHost,
): Result<PictureTranscriptionPlan, CommandError> {
  for (const key of Object.keys(params)) {
    if (!DECLARED_KEYS.includes(key)) {
      return err(
        invalidParams(
          `pictures.transcribe takes no param "${key}" — it accepts only: ${DECLARED_KEYS.join(', ')}`,
          `drop "${key}" and resend`,
          key,
        ),
      );
    }
  }

  const rawIds = params['assetIds'];
  if (!Array.isArray(rawIds) || rawIds.length === 0) {
    return err(invalidParams('assetIds must name at least one page to transcribe', 'pass one picture id per page, from pictures.list', 'assetIds'));
  }
  if (rawIds.length > ASSET_TRANSCRIBE_PAGES_MAX) {
    return err(
      limitExceeded(`assetIds has ${rawIds.length} entries, limit ${ASSET_TRANSCRIBE_PAGES_MAX}`, `send at most ${ASSET_TRANSCRIBE_PAGES_MAX} pages at once`, 'assetIds'),
    );
  }
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const [index, raw] of rawIds.entries()) {
    const at = `assetIds[${index}]`;
    if (typeof raw !== 'string' || raw.trim() === '' || raw.length > 64) {
      return err(invalidParams(`${at} must be a picture id string, at most 64 characters`, 'read the ids with pictures.list', at));
    }
    if (!isAssetId(raw)) {
      return err(invalidParams(`${at} must be a picture id (a_…), got "${raw}"`, 'choose pictures from the library', at));
    }
    if (seen.has(raw)) {
      return err(invalidParams(`${at} names the picture "${raw}" more than once`, 'give each picture one page', at));
    }
    seen.add(raw);
    ids.push(raw);
  }

  const rawInto = params['into'];
  if (rawInto !== undefined && !(ASSET_TRANSCRIBE_INTO as readonly string[]).includes(rawInto as string)) {
    return err(
      invalidParams(`params.into must be one of ${ASSET_TRANSCRIBE_INTO.join(', ')}, got ${JSON.stringify(rawInto)}`, 'choose where the reviewed pages go: a new document, or searchable text on the pictures', 'into'),
    );
  }
  const into = (rawInto as TranscriptionInto | undefined) ?? 'new-document';

  const rawLanguage = params['language'];
  if (rawLanguage !== undefined && (typeof rawLanguage !== 'string' || rawLanguage.trim() === '' || rawLanguage.length > 64)) {
    return err(invalidParams('params.language must be a non-blank string, at most 64 characters', 'name the language of the handwriting, or leave it out for the project language', 'language'));
  }
  const rawSecondRead = params['secondRead'];
  let secondRead: TranscriptionSecondRead | undefined;
  if (rawSecondRead !== undefined) {
    if (!isRecord(rawSecondRead)) {
      return err(
        invalidParams('params.secondRead must be an object naming the second read’s route: { profileId, model? }', 'name the provider profile the second read runs on, or omit secondRead for one read', 'secondRead'),
      );
    }
    for (const key of Object.keys(rawSecondRead)) {
      if (key !== 'profileId' && key !== 'model') {
        return err(
          invalidParams(`params.secondRead takes no key "${key}" — it accepts only profileId and model`, `drop "${key}" and resend`, `secondRead.${key}`),
        );
      }
    }
    const profileId = rawSecondRead['profileId'];
    if (typeof profileId !== 'string' || profileId.trim() === '') {
      return err(
        invalidParams('params.secondRead.profileId must be a non-blank string naming a provider profile', 'name the profile the second read runs on, or omit secondRead for one read', 'secondRead.profileId'),
      );
    }
    if (profileId.length > TRANSCRIPTION_SECOND_READ_PROFILE_MAX) {
      return err(
        limitExceeded(`params.secondRead.profileId is ${profileId.length} characters, limit ${TRANSCRIPTION_SECOND_READ_PROFILE_MAX}`, `name the profile in at most ${TRANSCRIPTION_SECOND_READ_PROFILE_MAX} characters`, 'secondRead.profileId'),
      );
    }
    const rawModel = rawSecondRead['model'];
    if (rawModel !== undefined && (typeof rawModel !== 'string' || rawModel.trim() === '')) {
      return err(
        invalidParams('params.secondRead.model must be a non-blank string when present', 'name a model on that profile, or omit model for the profile’s default', 'secondRead.model'),
      );
    }
    if (typeof rawModel === 'string' && rawModel.length > TRANSCRIPTION_SECOND_READ_MODEL_MAX) {
      return err(
        limitExceeded(`params.secondRead.model is ${rawModel.length} characters, limit ${TRANSCRIPTION_SECOND_READ_MODEL_MAX}`, `name the model in at most ${TRANSCRIPTION_SECOND_READ_MODEL_MAX} characters`, 'secondRead.model'),
      );
    }
    secondRead = { profileId, ...(typeof rawModel === 'string' ? { model: rawModel } : {}) };
  }

  if (!host.vision()) {
    return err(
      invalidParams('the active model does not accept images, so it cannot read handwriting', 'choose a model with vision for the Drafting role in Settings › Providers, then call pictures.transcribe again', 'assetIds'),
    );
  }

  const records = (state.manifest.assets ?? []) as readonly ReadAssetRecord[];
  const pages: PictureTranscriptionPagePlan[] = [];
  for (const [index, id] of ids.entries()) {
    const found = records.find((candidate) => candidate.id === id);
    if (found === undefined) {
      return err(notFound(`there is no picture "${id}" in the project`, 'read the ids with pictures.list', `assetIds[${index}]`));
    }
    pages.push({
      assetId: id,
      file: assetFileName(id, found.mime as PictureMime),
      ...(found.caption === undefined ? {} : { caption: found.caption }),
      ...(found.width === undefined ? {} : { width: found.width }),
      ...(found.height === undefined ? {} : { height: found.height }),
      bytes: found.bytes,
      expect: copyOfExpect(found.transcription),
    });
  }

  const projectLanguage =
    typeof state.manifest.project.language === 'string' && state.manifest.project.language.trim() !== ''
      ? state.manifest.project.language.trim()
      : 'en';
  const language = typeof rawLanguage === 'string' ? rawLanguage.trim() : projectLanguage;

  const vocabulary: string[] = [];
  const seenTerms = new Set<string>();
  for (const entry of state.manifest.codex ?? []) {
    for (const term of [entry.name, ...(entry.aliases ?? [])]) {
      const trimmed = term.trim();
      if (trimmed !== '' && !seenTerms.has(trimmed)) {
        seenTerms.add(trimmed);
        vocabulary.push(trimmed);
      }
    }
  }

  const batches = planTranscriptionBatches(ids);
  const reads = secondRead === undefined ? 1 : 2;

  const warnings: TranscriptionWarning[] = [];
  if (pages.length > TRANSCRIPTION_LARGE_BATCH_PAGES) warnings.push('large-batch');
  if (into === 'new-document' && pages.some((page) => page.expect?.docId !== undefined)) warnings.push('new-document');
  if (into === 'searchable' && pages.some((page) => page.expect?.text !== undefined)) warnings.push('searchable');
  if (!isEnglishHint(language)) warnings.push('non-english');

  return ok({
    kind: 'pictures.transcribe',
    into,
    language,
    ...(secondRead === undefined ? {} : { secondRead }),
    vocabulary,
    pages,
    batches,
    estimate: estimateOf(pages, batches, language, vocabulary, reads),
    warnings,
  });
}

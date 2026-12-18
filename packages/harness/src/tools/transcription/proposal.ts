/**
 * Reading the loop-staged `{plan, draft}` proposal back: the runtime fills `proposal` only from what the loop
 * staged, and the port still checks every field's shape before it reviews or dispatches anything.
 */

import { ASSET_TRANSCRIBE_INTO } from '@caotang/bus';
import { isAssetId, type AssetTranscription } from '@caotang/pictures';

import { isRecord } from '../../util.js';
import type { TranscriptionRequestBatch } from '../transcription-model.js';
import type {
  PictureTranscriptionGeneration,
  PictureTranscriptionGenerationPage,
  PictureTranscriptionPagePlan,
  PictureTranscriptionPlan,
  PictureTranscriptionProposal,
  TranscriptionInto,
  TranscriptionSecondRead,
  TranscriptionWarning,
} from './types.js';

/* ------------------------------------------------------------------ *
 * Reading the staged proposal back (the runtime fills `proposal` from
 * what the loop staged; the port still checks the shape before using it)
 * ------------------------------------------------------------------ */

const WARNING_KINDS: readonly string[] = ['large-batch', 'new-document', 'searchable', 'non-english'];

function readPlan(value: unknown): PictureTranscriptionPlan | undefined {
  if (!isRecord(value) || value['kind'] !== 'pictures.transcribe') return undefined;
  const into = value['into'];
  if (typeof into !== 'string' || !(ASSET_TRANSCRIBE_INTO as readonly string[]).includes(into)) return undefined;
  const language = value['language'];
  if (typeof language !== 'string' || language === '') return undefined;
  const rawSecondRead = value['secondRead'];
  let secondRead: TranscriptionSecondRead | undefined;
  if (rawSecondRead !== undefined) {
    if (!isRecord(rawSecondRead) || typeof rawSecondRead['profileId'] !== 'string' || rawSecondRead['profileId'] === '') return undefined;
    const secondModel = rawSecondRead['model'];
    if (secondModel !== undefined && typeof secondModel !== 'string') return undefined;
    secondRead = { profileId: rawSecondRead['profileId'], ...(typeof secondModel === 'string' ? { model: secondModel } : {}) };
  }
  if (!Array.isArray(value['vocabulary']) || value['vocabulary'].some((term) => typeof term !== 'string')) return undefined;
  if (!Array.isArray(value['pages'])) return undefined;
  const pages: PictureTranscriptionPagePlan[] = [];
  for (const raw of value['pages']) {
    if (!isRecord(raw)) return undefined;
    const assetId = raw['assetId'];
    if (typeof assetId !== 'string' || !isAssetId(assetId)) return undefined;
    if (typeof raw['file'] !== 'string' || typeof raw['bytes'] !== 'number') return undefined;
    const expect = raw['expect'];
    if (expect !== null && !isRecord(expect)) return undefined;
    pages.push({
      assetId,
      file: raw['file'],
      bytes: raw['bytes'],
      ...(typeof raw['caption'] === 'string' ? { caption: raw['caption'] } : {}),
      ...(typeof raw['width'] === 'number' ? { width: raw['width'] } : {}),
      ...(typeof raw['height'] === 'number' ? { height: raw['height'] } : {}),
      expect: expect as AssetTranscription | null,
    });
  }
  if (!Array.isArray(value['batches']) || value['batches'].some((batch) => !isRecord(batch) || !Array.isArray(batch['pages']) || batch['pages'].some((page) => typeof page !== 'string'))) {
    return undefined;
  }
  const estimate = value['estimate'];
  if (!isRecord(estimate) || !['requests', 'maxRequests', 'promptTokens', 'outputTokens'].every((key) => typeof estimate[key] === 'number')) return undefined;
  if (!Array.isArray(value['warnings']) || value['warnings'].some((warning) => !WARNING_KINDS.includes(warning as string))) return undefined;
  return {
    kind: 'pictures.transcribe',
    into: into as TranscriptionInto,
    language,
    ...(secondRead === undefined ? {} : { secondRead }),
    vocabulary: value['vocabulary'] as readonly string[],
    pages,
    batches: value['batches'] as readonly TranscriptionRequestBatch[],
    estimate: {
      requests: estimate['requests'] as number,
      maxRequests: estimate['maxRequests'] as number,
      promptTokens: estimate['promptTokens'] as number,
      outputTokens: estimate['outputTokens'] as number,
    },
    warnings: value['warnings'] as readonly TranscriptionWarning[],
  };
}

function readGeneration(value: unknown): PictureTranscriptionGeneration | undefined {
  if (!isRecord(value) || !Array.isArray(value['pages'])) return undefined;
  const pages: PictureTranscriptionGenerationPage[] = [];
  for (const raw of value['pages']) {
    if (!isRecord(raw)) return undefined;
    const assetId = raw['assetId'];
    const text = raw['text'];
    if (typeof assetId !== 'string' || typeof text !== 'string' || text.trim() === '') return undefined;
    const secondText = raw['secondText'];
    if (secondText !== undefined && (typeof secondText !== 'string' || secondText.trim() === '')) return undefined;
    pages.push({ assetId, text, ...(typeof secondText === 'string' ? { secondText } : {}) });
  }
  const model = value['model'];
  if (model !== undefined && typeof model !== 'string') return undefined;
  return { pages, ...(typeof model === 'string' ? { model } : {}) };
}

export function readProposal(value: unknown): PictureTranscriptionProposal | undefined {
  if (!isRecord(value)) return undefined;
  const plan = readPlan(value['plan']);
  const draft = readGeneration(value['draft']);
  if (plan === undefined || draft === undefined) return undefined;
  return { plan, draft };
}

export const sameIds = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((id, index) => id === b[index]);

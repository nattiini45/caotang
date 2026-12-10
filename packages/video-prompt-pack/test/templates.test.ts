/**
 * The six vendor templates: the closed set, the exact mapping for one fixed shot per vendor, and the
 * duration sets the D3 evidence gives. A template that maps the wrong key, or accepts a duration the
 * vendor refuses, fails here.
 */
import { describe, expect, it } from 'vitest';

import {
  VIDEO_TEMPLATES,
  VIDEO_TEMPLATE_IDS,
  templateById,
  type ResolvedReference,
  type VideoShotRef,
} from '../src/index.js';

import { refFor } from './fixtures.js';

/** The default shot's visual prose, camera first, as every vendor but Runway and Veo sends it. */
const PROSE = 'Slow dolly-in. Elena walks down the quay. Harbour at dusk. Film grain.';

function resolved(overrides: Partial<ResolvedReference>): ResolvedReference {
  return { type: 'image', source: 'shot', ...overrides };
}

function mapOf(id: string, ref: VideoShotRef, references: readonly ResolvedReference[] = []): Record<string, unknown> {
  const template = templateById(id);
  if (template === undefined) throw new Error(`no template ${id}`);
  return template.map(ref, { references });
}

describe('the closed set of templates (video-prompt-pack.md §5)', () => {
  it('ships the six vendors the spec names, in the spec order', () => {
    expect(VIDEO_TEMPLATE_IDS).toEqual(['runway-gen4', 'veo-3.1', 'kling-2.6', 'sora-2', 'wan-2.6', 'seedance-2.5']);
  });

  it('looks up a template by id and returns undefined for anything else', () => {
    expect(templateById('kling-2.6')?.displayName).toBe('Kling 2.6');
    expect(templateById('pika-1')).toBeUndefined();
  });

  it.each(VIDEO_TEMPLATES)('gives $id a grammar note and a file-reference policy', (template) => {
    expect(template.grammarHints.trim()).not.toBe('');
    expect(['name', 'attach']).toContain(template.fileRefPolicy);
  });

  it.each(VIDEO_TEMPLATES)('marks $id provisional until its payload and best-take fields are checked against the vendor documentation (§9, A3)', (template) => {
    expect(template.provisional ?? '', template.id).toMatch(/payload field names.*best-take fields are unverified until they are checked against/);
  });
});

describe('the duration sets match the D3 evidence', () => {
  it.each([
    ['runway-gen4', [5, 10]],
    ['veo-3.1', [4, 6, 8]],
    ['kling-2.6', [5, 10]],
    ['sora-2', [4, 8, 12, 16, 20]],
    ['wan-2.6', [5, 10, 15]],
  ])('gives %s the durations its row documents', (id, durations) => {
    expect(templateById(id)?.limits.durations).toEqual(durations);
  });

  it('gives Seedance every union duration that falls inside its documented 4–30 second range', () => {
    expect(templateById('seedance-2.5')?.limits.durations).toEqual([4, 5, 6, 8, 10, 12, 15, 16, 20]);
  });
});

describe('the exact mapping for one fixed shot per vendor', () => {
  it.each<{ name: string; id: string; fields: Partial<VideoShotRef>; refs?: ResolvedReference[]; payload: Record<string, unknown> }>([
    {
      name: 'Runway composes camera first, in the `[camera]: [scene]. [details].` shape',
      id: 'runway-gen4',
      fields: { durationSec: 5, aspectRatio: '16:9', seed: 42 },
      payload: { promptText: 'Slow dolly-in: Elena walks down the quay. Harbour at dusk. Film grain.', duration: 5, ratio: '16:9', seed: 42 },
    },
    {
      name: 'Veo puts the audio cues first and quotes the dialogue',
      id: 'veo-3.1',
      fields: { audio: { ambient: 'foghorn', dialogue: '"We leave at dawn."' }, durationSec: 6, aspectRatio: '16:9', resolution: '1080p' },
      payload: {
        prompt: 'Ambient sound: foghorn. Slow dolly-in. Elena walks down the quay. Dialogue: "We leave at dawn." Harbour at dusk. Film grain.',
        durationSeconds: 6,
        aspectRatio: '16:9',
        resolution: '1080p',
      },
    },
    {
      name: 'Kling sends the camera-first prose, the negative prompt and the first frame',
      id: 'kling-2.6',
      fields: { durationSec: 10, aspectRatio: '1:1', negativePrompt: 'blurry' },
      refs: [resolved({ type: 'firstFrame', fileName: 'a_first.png' })],
      payload: { prompt: PROSE, negative_prompt: 'blurry', duration: 10, aspect_ratio: '1:1', image: 'a_first.png' },
    },
    {
      name: 'Sora derives the frame size from the aspect ratio and the resolution, and names its characters',
      id: 'sora-2',
      fields: { durationSec: 8, aspectRatio: '9:16', resolution: '1080p' },
      refs: [resolved({ type: 'character', source: 'codex', entryId: 'c_elena', assetId: 'a_elena', fileName: 'a_elena.png', label: 'Elena' })],
      payload: { prompt: PROSE, seconds: 8, size: '1080x1920', characters: [{ name: 'Elena', file: 'a_elena.png' }] },
    },
    {
      name: 'Wan always sends prompt_extend: false unless the writer turned it on',
      id: 'wan-2.6',
      fields: { durationSec: 15, aspectRatio: '4:3', resolution: '720p', seed: 7, negativePrompt: 'text overlay' },
      refs: [resolved({ type: 'firstFrame', fileName: 'a_first.png' })],
      payload: {
        prompt: PROSE,
        negative_prompt: 'text overlay',
        duration: 15,
        aspect_ratio: '4:3',
        resolution: '720p',
        seed: 7,
        prompt_extend: false,
        img_url: 'a_first.png',
      },
    },
    {
      name: 'Seedance names its reference images as a list and sends no first frame',
      id: 'seedance-2.5',
      fields: { durationSec: 4, aspectRatio: '16:9' },
      refs: [resolved({ type: 'image', fileName: 'a_elena.png' }), resolved({ type: 'character', fileName: 'a_ferry.png' })],
      payload: { prompt: PROSE, duration: 4, ratio: '16:9', reference_images: ['a_elena.png', 'a_ferry.png'] },
    },
  ])('$name', ({ id, fields, refs, payload }) => {
    expect(mapOf(id, refFor(id, fields), refs)).toEqual(payload);
  });

  it('Runway names its first frame and its reference images as files, never as uploads', () => {
    const refs = [resolved({ type: 'firstFrame', fileName: 'a_first.png' }), resolved({ type: 'character', fileName: 'a_elena.png' })];
    expect(mapOf('runway-gen4', refFor('runway-gen4', { durationSec: 10 }), refs)).toMatchObject({ promptImage: 'a_first.png', referenceImages: ['a_elena.png'] });
  });

  it('a template never cuts the text it sends, even when the text is over the cap', () => {
    const long = 'x'.repeat(600);
    const ref = refFor('runway-gen4', { prompt: { subject: long }, durationSec: 5 });
    const promptText = mapOf('runway-gen4', ref).promptText;
    expect(typeof promptText).toBe('string');
    expect((promptText as string).length).toBeGreaterThan(512);
    expect(promptText).toContain(long);
  });
});

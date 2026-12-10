/**
 * The pack-time checks. Each rule has a shot that breaks it and a test that names the row it raises,
 * by code, severity and field. The baseline shot at the top raises nothing, so an over-reporting rule
 * fails here too.
 */
import { describe, expect, it } from 'vitest';

import {
  VIDEO_DURATIONS,
  VIDEO_TEMPLATES,
  templateById,
  type ResolvedReference,
  type ValidationIssue,
  type VideoDurationSec,
  type VideoShotRef,
  type VideoVendorTemplate,
} from '../src/index.js';

import { refFor } from './fixtures.js';

function rows(vendor: string, ref: VideoShotRef, references: readonly ResolvedReference[] = []): ValidationIssue[] {
  const template = templateById(vendor);
  if (template === undefined) throw new Error(`no template ${vendor}`);
  return template.accepts(ref, { shotId: 's1', references });
}

function find(issues: readonly ValidationIssue[], code: ValidationIssue['code'], field?: string): ValidationIssue | undefined {
  return issues.find((issue) => issue.code === code && (field === undefined || issue.field === field));
}

function ref(file: string, type: ResolvedReference['type'] = 'character', source: ResolvedReference['source'] = 'codex'): ResolvedReference {
  return { type, source, fileName: file, assetId: file, label: 'Elena' };
}

/** The first value a template declares for a field. The table below reads each vendor's own sets, so the shot fits it. */
function first<T>(values: readonly T[]): T {
  const [value] = values;
  if (value === undefined) throw new Error('the template declares no value for this field');
  return value;
}

/** A shot every template takes: text-to-video, and the first duration, ratio and resolution the vendor declares. */
function shotThatFits(template: VideoVendorTemplate): VideoShotRef {
  const resolution = template.limits.resolutions?.[0];
  return refFor(template.id, {
    durationSec: first(template.limits.durations),
    aspectRatio: first(template.limits.aspectRatios),
    ...(resolution === undefined ? {} : { resolution }),
  });
}

describe('a shot inside every limit raises nothing', () => {
  it('a valid Runway shot has no rows at all', () => {
    expect(rows('runway-gen4', refFor('runway-gen4', { durationSec: 5, aspectRatio: '16:9' }))).toEqual([]);
  });
});

/** One rule broken by one shot, and the row it raises. The shot is `refFor(vendor)` with `fields` over it. */
interface RuleCase {
  readonly name: string;
  readonly vendor: string;
  readonly fields: Partial<VideoShotRef>;
  readonly references?: readonly ResolvedReference[];
  readonly code: ValidationIssue['code'];
  readonly field?: string;
  readonly severity: ValidationIssue['severity'];
  /** Words the row's message must hold. */
  readonly says?: string;
}

const shotRef = (file: string, type: ResolvedReference['type']): ResolvedReference => ref(file, type, 'shot');
const unnamed = (source: ResolvedReference['source']): ResolvedReference => ({ type: 'character', source, label: 'Elena' });
const words = (count: number): string => Array.from({ length: count }, (_, index) => `word${index}`).join(' ');

// Durations, ratios and resolutions are enums, reported and never clamped; caps and ceilings say nothing was cut;
// references are held to the types and counts the vendor takes.
const RULES: readonly RuleCase[] = [
  { name: 'a duration the vendor does not take is an out-of-enum error, and the value is kept', vendor: 'runway-gen4', fields: { durationSec: 8 }, code: 'out-of-enum', field: 'durationSec', severity: 'error' },
  { name: 'a missing duration the vendor needs is a missing-field error', vendor: 'runway-gen4', fields: {}, code: 'missing-field', field: 'durationSec', severity: 'error' },
  { name: 'an aspect ratio outside the vendor set is an out-of-enum error', vendor: 'runway-gen4', fields: { durationSec: 5, aspectRatio: '21:9' }, code: 'out-of-enum', field: 'aspectRatio', severity: 'error' },
  { name: 'Sora needs an aspect ratio, since it derives its frame size from it', vendor: 'sora-2', fields: { durationSec: 8 }, code: 'missing-field', field: 'aspectRatio', severity: 'error' },
  { name: 'Sora needs a resolution, since it derives its frame size from it', vendor: 'sora-2', fields: { durationSec: 8 }, code: 'missing-field', field: 'resolution', severity: 'error' },
  { name: 'a resolution on a vendor that takes none is a warning, because the field is not sent', vendor: 'runway-gen4', fields: { durationSec: 5, resolution: '1080p' }, code: 'unsupported-field', field: 'resolution', severity: 'warning' },
  { name: 'a prompt over the vendor cap is an over-cap error, and the message says nothing was cut', vendor: 'runway-gen4', fields: { prompt: { subject: 'x'.repeat(600) }, durationSec: 5 }, code: 'over-cap', field: 'prompt', severity: 'error', says: 'Nothing is cut silently' },
  { name: 'a negative prompt over 500 characters is an error for every vendor, Veo included', vendor: 'veo-3.1', fields: { durationSec: 6, negativePrompt: 'x'.repeat(501) }, code: 'over-cap', field: 'negativePrompt', severity: 'error' },
  { name: 'a negative prompt on a vendor that takes none is a warning', vendor: 'runway-gen4', fields: { durationSec: 5, negativePrompt: 'blurry' }, code: 'unsupported-field', field: 'negativePrompt', severity: 'warning' },
  { name: 'a seed of 0 is an out-of-range error', vendor: 'runway-gen4', fields: { durationSec: 5, seed: 0 }, code: 'out-of-range', field: 'seed', severity: 'error' },
  { name: 'a seed of 4294967295 is an out-of-range error', vendor: 'runway-gen4', fields: { durationSec: 5, seed: 4294967295 }, code: 'out-of-range', field: 'seed', severity: 'error' },
  { name: 'a seed on a vendor that takes none is a warning that says to record it in the best take', vendor: 'veo-3.1', fields: { durationSec: 6, seed: 9 }, code: 'unsupported-field', field: 'seed', severity: 'warning', says: 'best take' },
  { name: 'audio cues on a vendor that takes none are a warning', vendor: 'runway-gen4', fields: { durationSec: 5, audio: { sfx: 'door creak' } }, code: 'unsupported-field', field: 'audio', severity: 'warning' },
  { name: 'turning on the rewrite toggle warns on Wan', vendor: 'wan-2.6', fields: { durationSec: 5, promptExtend: true }, code: 'prompt-extend-on', severity: 'warning' },
  { name: 'the rewrite toggle is reported as unsupported on a vendor without one', vendor: 'runway-gen4', fields: { durationSec: 5, promptExtend: true }, code: 'unsupported-field', field: 'promptExtend', severity: 'warning' },
  { name: 'Veo dialogue without quotation marks is a warning', vendor: 'veo-3.1', fields: { durationSec: 6, audio: { dialogue: 'We leave at dawn.' } }, code: 'dialogue-unquoted', severity: 'warning' },
  { name: 'two speakers in one Veo shot is a warning, since lip-sync falls under 40%', vendor: 'veo-3.1', fields: { durationSec: 6, audio: { dialogue: 'ELENA: "We leave at dawn."\nFERRYMAN: "Not in this fog."' } }, code: 'multi-speaker', severity: 'warning' },
  { name: 'an i2v shot with nothing to start from is a missing-reference error', vendor: 'runway-gen4', fields: { mode: 'i2v', durationSec: 5 }, code: 'missing-reference', field: 'references', severity: 'error' },
  { name: 'an i2v shot on a vendor that is text-to-video only is a mode-unsupported error', vendor: 'seedance-2.5', fields: { mode: 'i2v', durationSec: 5 }, references: [shotRef('a_first.png', 'firstFrame')], code: 'mode-unsupported', field: 'mode', severity: 'error' },
  { name: 'more references than the vendor takes is a reference-limit error', vendor: 'seedance-2.5', fields: { durationSec: 5 }, references: Array.from({ length: 31 }, (_, index) => shotRef(`a_${index}.png`, 'image')), code: 'reference-limit', field: 'references', severity: 'error' },
  { name: 'a combined cap across the vendor’s shared slots is a reference-limit error', vendor: 'runway-gen4', fields: { durationSec: 5 }, references: [shotRef('a_1.png', 'image'), shotRef('a_2.png', 'image'), shotRef('a_3.png', 'character'), shotRef('a_4.png', 'character')], code: 'reference-limit', severity: 'error' },
  { name: 'Sora takes at most two characters per generation', vendor: 'sora-2', fields: { durationSec: 8, aspectRatio: '16:9', resolution: '720p' }, references: [shotRef('a_1.png', 'character'), shotRef('a_2.png', 'character'), shotRef('a_3.png', 'character')], code: 'reference-limit', severity: 'error' },
  { name: 'a codex visual reference the vendor cannot take is a warning', vendor: 'wan-2.6', fields: { durationSec: 5 }, references: [ref('a_elena.png', 'character', 'codex')], code: 'reference-unsupported', severity: 'warning' },
  { name: 'a shot override the vendor cannot take is an error', vendor: 'wan-2.6', fields: { durationSec: 5 }, references: [shotRef('a_elena.png', 'character')], code: 'reference-unsupported', severity: 'error' },
  { name: 'a reference that names no file is an error from a shot', vendor: 'runway-gen4', fields: { durationSec: 5 }, references: [unnamed('shot')], code: 'missing-reference', severity: 'error' },
  { name: 'a reference that names no file is a warning from the codex', vendor: 'runway-gen4', fields: { durationSec: 5 }, references: [unnamed('codex')], code: 'missing-reference', severity: 'warning' },
  { name: 'a record with no prompt text is an empty-prompt error', vendor: 'runway-gen4', fields: { prompt: {}, durationSec: 5 }, code: 'empty-prompt', severity: 'error' },
  { name: 'a best take’s seed range holds on a vendor that takes no seed, because the take is re-exported in full', vendor: 'veo-3.1', fields: { durationSec: 6, bestTake: { seed: 0, model: 'veo', vendorParams: {} } }, code: 'out-of-range', field: 'bestTake.seed', severity: 'error' },
];

describe('each rule a shot breaks raises its row, by code, severity and field', () => {
  it.each(RULES)('$name', ({ vendor, fields, references, code, field, severity, says }) => {
    const row = find(rows(vendor, refFor(vendor, fields), references), code, field);
    expect(row).toMatchObject({ severity, shotId: 's1', vendor });
    if (says !== undefined) expect(row?.message).toContain(says);
  });

  it("Veo's practical word ceiling is a warning, never an error", () => {
    const issues = rows('veo-3.1', refFor('veo-3.1', { prompt: { subject: words(180) }, durationSec: 6, aspectRatio: '16:9' }));
    expect(find(issues, 'over-cap', 'prompt')).toMatchObject({ severity: 'warning' });
    expect(issues.filter((issue) => issue.severity === 'error')).toEqual([]);
  });
});

describe('a best take’s seed is held to the seed range (video-prompt-pack.md §2, §3)', () => {
  const takeOf = (seed: number): VideoShotRef => refFor('runway-gen4', { durationSec: 5, bestTake: { seed, model: 'gen4', vendorParams: {} } });

  it.each([0, 4294967295])('a seed of %i on a best take is an out-of-range error on bestTake.seed', (seed) => {
    expect(find(rows('runway-gen4', takeOf(seed)), 'out-of-range', 'bestTake.seed')).toMatchObject({ severity: 'error', shotId: 's1', vendor: 'runway-gen4' });
  });

  it.each([1, 4294967294])('the seed %i, at an end of the range, raises nothing', (seed) => {
    expect(rows('runway-gen4', takeOf(seed))).toEqual([]);
  });
});

// Every template runs the same three checks over its own limits: a shot that fits raises nothing, a prompt over its
// cap is refused and named, and a duration outside its set is refused and kept. The table is the spec's §8 fixtures.
for (const template of VIDEO_TEMPLATES) {
  describe(`${template.displayName}: the same rules as every other template (§8)`, () => {
    it('a shot that fits the vendor raises no rows', () => {
      expect(rows(template.id, shotThatFits(template))).toEqual([]);
    });

    it('a duration outside the vendor’s set is an out-of-enum error on durationSec, and the value is kept', () => {
      // Seedance takes every union value, so its out-of-set value is one the union does not hold. Stored data can carry
      // one, and the validator refuses it all the same.
      const outside = VIDEO_DURATIONS.find((duration) => !template.limits.durations.includes(duration)) ?? (25 as VideoDurationSec);
      const row = find(rows(template.id, { ...shotThatFits(template), durationSec: outside }), 'out-of-enum', 'durationSec');
      expect(row).toMatchObject({ severity: 'error', shotId: 's1', vendor: template.id });
      expect(row?.message).toContain(String(outside));
    });

    const cap = template.limits.promptChars;
    const ceiling = template.limits.promptWords;
    if (cap !== undefined) {
      it(`a prompt over ${cap} characters is an over-cap error that names the prompt, and nothing is cut silently`, () => {
        const shot = { ...shotThatFits(template), prompt: { subject: 'x'.repeat(cap) } };
        expect(template.compose(shot).length).toBeGreaterThan(cap);
        const row = find(rows(template.id, shot), 'over-cap', 'prompt');
        expect(row).toMatchObject({ severity: 'error', shotId: 's1', vendor: template.id });
        expect(row?.message).toContain('Nothing is cut silently');
      });
    } else if (ceiling !== undefined) {
      it(`a prompt over the ${ceiling}-word ceiling is an over-cap warning, never an error, and nothing is cut silently`, () => {
        const issues = rows(template.id, { ...shotThatFits(template), prompt: { subject: words(ceiling + 5) } });
        expect(find(issues, 'over-cap', 'prompt')).toMatchObject({ severity: 'warning' });
        expect(find(issues, 'over-cap', 'prompt')?.message).toContain('Nothing is cut silently');
        expect(issues.filter((issue) => issue.severity === 'error')).toEqual([]);
      });
    } else {
      it('no numeric prompt cap is documented for it, so a long prompt raises no over-cap row', () => {
        expect(find(rows(template.id, { ...shotThatFits(template), prompt: { subject: 'x'.repeat(3000) } }), 'over-cap')).toBeUndefined();
      });
    }
  });
}

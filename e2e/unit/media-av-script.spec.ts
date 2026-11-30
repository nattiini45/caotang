import { expect, test } from '@playwright/test';

import { parseEpisode } from '../../packages/script/src/index.js';
import { avScriptSegments } from '../../apps/desktop/src/media/source-decor.js';
import { caretAfterMint, durationIso, episodeHasEstimate, episodeRows, episodeTextOnSave, scriptClock, segmentHasEstimate, segmentStartEstimates, cueOffsetHasEstimate, unwrittenEpisodeFlushOf } from '../../apps/desktop/src/media/script-view-model.js';

test.describe('the AV episode view model', () => {
  const BODY = [
    '# Episode one',
    '',
    '## Cold open',
    'Maya: Hello there.',
    'music: Theme starts [at 0:01] [0:03]',
    'A note with no speaker.',
    '',
    '## Main',
    'Narrator: And now the story continues. [0:15]',
    'sfx: Door',
  ].join('\n');

  test('a segment reads lines and cues in body order, not grouped by kind', () => {
    const parsed = parseEpisode(BODY);
    expect(episodeRows(parsed.segments[0]!).map((row) => [row.kind, row.bodyLine])).toEqual([
      ['line', 4],
      ['cue', 5],
      ['line', 6],
    ]);
  });

  test('an estimate stays distinguishable from a declared duration', () => {
    const parsed = parseEpisode(BODY);
    expect(parsed.segments[0]!.lines[0]!.declared).toBe(false);
    // The cue ends at exactly 4 s, so it covers the estimated speech line and the segment duration is exact.
    expect(segmentHasEstimate(parsed.segments[0]!)).toBe(false);
    expect(segmentHasEstimate(parsed.segments[1]!)).toBe(false);
    expect(episodeHasEstimate(parsed.segments)).toBe(false);

    const estimated = parseEpisode('## Main\nNarrator: And now the story continues.\n');
    expect(segmentHasEstimate(estimated.segments[0]!)).toBe(true);
    expect(episodeHasEstimate(estimated.segments)).toBe(true);

    const declared = parseEpisode('## Main\nNarrator: Hello. [0:04]\n');
    expect(episodeHasEstimate(declared.segments)).toBe(false);

    const carried = parseEpisode('## Estimate\nNarrator: Words without a bracket.\n\n## Declared\nNarrator: Hello. [0:04]\n');
    expect(segmentStartEstimates(carried.segments).has(carried.segments[0]!.id)).toBe(false);
    expect(segmentStartEstimates(carried.segments).has(carried.segments[1]!.id)).toBe(true);
    expect(segmentStartEstimates(parsed.segments).size).toBe(0);

    const declaredCueEnd = parseEpisode('## Intro\nNarrator: Hello.\nmusic: Theme (under) [at 0:00] [10s]\n');
    expect(segmentHasEstimate(declaredCueEnd.segments[0]!)).toBe(false);
    expect(episodeHasEstimate(declaredCueEnd.segments)).toBe(false);

    const exactOffset = parseEpisode('## Main\nNarrator: Hello. [5s]\nmusic: Theme\n');
    expect(cueOffsetHasEstimate(exactOffset.segments[0]!, exactOffset.segments[0]!.cues[0]!)).toBe(false);
    const estimatedOffset = parseEpisode('## Main\nNarrator: Hello.\nmusic: Theme\n');
    expect(cueOffsetHasEstimate(estimatedOffset.segments[0]!, estimatedOffset.segments[0]!.cues[0]!)).toBe(true);
  });

  test('timings read as a script clock and as an ISO duration for the time element', () => {
    expect(scriptClock(0)).toBe('00:00');
    expect(scriptClock(8)).toBe('00:08');
    expect(scriptClock(8.5)).toBe('00:08.5');
    expect(scriptClock(8.55)).toBe('00:08.55');
    expect(scriptClock(75)).toBe('01:15');
    expect(scriptClock(3600 + 2 * 60 + 3)).toBe('1:02:03');
    expect(scriptClock(8.999)).toBe('00:09');
    expect(durationIso(8.5)).toBe('PT8.5S');
  });

  test('a save mints ids on speech, narration and cue lines and leaves them stable on the next save', () => {
    const first = episodeTextOnSave(BODY);
    expect(first.minted).toBe(4);
    expect(first.text).toContain('Maya: Hello there. <!-- lineId: sl_');
    expect(first.text).toContain('music: Theme starts [at 0:01] [0:03] <!-- lineId: sc_');
    const again = episodeTextOnSave(first.text);
    expect(again).toEqual({ text: first.text, minted: 0 });
    expect(first.text).not.toContain('A note with no speaker. <!-- lineId:');
  });

  test('a mint keeps the caret on its own line and column, even when several lines gain ids', () => {
    const before = '## Main\nNarrator: One.\nNarrator: Two.\n';
    const after = episodeTextOnSave(before).text;
    const lineColumn = (text: string, at: number): readonly [number, number] => {
      const prior = text.slice(0, at).split('\n');
      return [prior.length - 1, prior[prior.length - 1]!.length];
    };
    for (const at of [0, before.indexOf('One.'), before.indexOf('Narrator: Two.'), before.length]) {
      expect(lineColumn(after, caretAfterMint(before, after, at))).toEqual(lineColumn(before, at));
    }
    expect(caretAfterMint(before, after, before.length - 1)).toBeLessThan(after.length);
  });

  test('a failed episode flush names the episode, not a scene', () => {
    expect(unwrittenEpisodeFlushOf([{ docId: 'd', outcome: 'conflict' }])).toContain('The episode did not save');
    expect(unwrittenEpisodeFlushOf([{ docId: 'd', outcome: 'failed', error: new Error('no') }])).toContain('The episode did not save');
    expect(unwrittenEpisodeFlushOf([{ docId: 'd', outcome: 'saved', revision: 2 }])).toBeNull();
  });

  test('the source decorations mark headings, labels, timing brackets and id tags without changing the text', () => {
    const source = '# Episode\n## Cold open\nMaya: Hello. [0:04] <!-- lineId: sl_0123456789 -->\n';
    const segments = avScriptSegments(source);
    expect(segments.map((segment) => source.slice(segment.from, segment.to)).join('')).toBe(source);
    const clsAt = (text: string): string | undefined => {
      const row = segments.find((segment) => source.slice(segment.from, segment.to).includes(text));
      return row?.cls ?? undefined;
    };
    expect(clsAt('Episode')).toBe('tok-heading');
    expect(clsAt('Maya:')).toBe('tok-speaker');
    expect(clsAt('[0:04]')).toBe('tok-tag');
    expect(clsAt('lineId:')).toBe('tok-tag');

    const crlf = '# Episode\r\n## Cold open\r\nMaya: Hello. [0:04]\r\n';
    const crlfSegments = avScriptSegments(crlf);
    const clsAtOffset = (at: number): string | null | undefined => crlfSegments.find((segment) => at >= segment.from && at < segment.to)?.cls;
    expect(clsAtOffset(crlf.indexOf('## Cold open'))).toBe('tok-heading');
    expect(clsAtOffset(crlf.indexOf('Maya:'))).toBe('tok-speaker');
    expect(clsAtOffset(crlf.indexOf('[0:04]'))).toBe('tok-tag');
    expect(crlfSegments.map((segment) => crlf.slice(segment.from, segment.to)).join('')).toBe(crlf);
  });
});

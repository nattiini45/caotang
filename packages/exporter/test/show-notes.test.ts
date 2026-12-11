/**
 * The AV script's reading formats (av-script.md §5): `show-notes`, `transcript-md` and `teleprompter` — the show's
 * description and the segments as a timestamped list, the spoken lines under each speaker's display name, and the
 * spoken text wrapped to the recipe's width. The show notes carry the YouTube-shaped chapter lines only when all
 * three gates hold, and the compile log names the gate that failed when they do not.
 */

import { describe, expect, it } from 'vitest';
import { renderMedia } from '../src/media.js';
import { MediaRefusedError } from '../src/errors.js';
import { COMPILED_AT } from './fixture.js';
import { mediaRequest } from './rig.js';
import { EPISODE_BODY, HOST_ALICE, addEpisode, compileShow, emptyProject, firstShowText, makeShowProject, showRig } from './show-fixture.js';

describe('multi-episode export filenames', () => {
  it.each(['show-notes', 'transcript-md', 'teleprompter', 'vtt', 'chapters-json'] as const)(
    'reserves portable, case-insensitively unique %s names after cleaning episode titles',
    async (format) => {
      const state = makeShowProject();
      for (const [i, title] of ['Arrival: Part 1', 'Arrival/Part 1', 'arrival Part 1'].entries()) {
        addEpisode(state, `n_EPISODE00${i + 2}`, title, EPISODE_BODY);
      }
      const { exporter } = showRig(state);
      await exporter.ready();
      const { digest } = exporter.commandPort().compile(state, { selection: { kind: 'manuscript' }, format, at: COMPILED_AT });
      expect(digest.outputs?.every((path) => path.startsWith('exports/'))).toBe(true);
      const names = digest.outputs?.map((path) => path.slice('exports/'.length)) ?? [];
      expect(names).toHaveLength(4);
      expect(names.every((name) => !/[<>:"/\\|?*]/u.test(name))).toBe(true);
      expect(new Set(names.map((name) => name.toLowerCase())).size).toBe(4);
      expect(names.filter((name) => name.toLowerCase().includes('arrival part 1'))).toHaveLength(3);
      expect((await exporter.settled(digest.jobId)).state.kind).toBe('written');
    },
  );
});

describe('show notes', () => {
  it('lists the segments with their timestamps, the show description first, then the YouTube chapter lines', async () => {
    const text = await firstShowText('show-notes', makeShowProject({ showMeta: { description: 'A show about lamps.' } }));
    expect(text).toBe(
      [
        '# Episode 1',
        '',
        'A show about lamps.',
        '',
        '- 00:00 Cold open',
        '- 00:10 The interview',
        '- 00:42 Outro',
        '',
        '## Chapters',
        '',
        '00:00 Cold open',
        '00:10 The interview',
        '00:42 Outro',
        '',
      ].join('\n'),
    );
  });

  it('names the gate that failed in the compile log and leaves the chapter lines out', async () => {
    // Two segments: the "at least three" gate fails.
    const state = makeShowProject({ episode: '## One\nHOST_A: Hi. [0:10] <!-- lineId: sl_1000000001 -->\n## Two\nHOST_A: Bye. [0:10] <!-- lineId: sl_1000000002 -->' });
    const result = await compileShow('show-notes', state);
    const text = await result.files[0]!.blob.text();
    expect(text).not.toContain('## Chapters');
    expect(result.log.notes.some((n) => n.includes('fewer than three chapters'))).toBe(true);
  });

  it('names the spacing gate when two segments are under ten seconds apart', async () => {
    const state = makeShowProject({
      episode: [
        '## One',
        'HOST_A: Hi. [0:05] <!-- lineId: sl_1000000001 -->',
        '## Two',
        'HOST_A: And. [0:10] <!-- lineId: sl_1000000002 -->',
        '## Three',
        'HOST_A: Bye. [0:10] <!-- lineId: sl_1000000003 -->',
      ].join('\n'),
    });
    const result = await compileShow('show-notes', state);
    expect(result.log.notes.some((n) => n.includes('under 10 s apart'))).toBe(true);
  });

  it('marks an untimed segment in the list and names it in the log', async () => {
    const state = makeShowProject({
      episode: [
        '## One',
        'HOST_A: Hi. [0:10] <!-- lineId: sl_1000000001 -->',
        '## Untimed middle',
        'A note for the editor.',
        '## Three',
        'HOST_A: Bye. [0:10] <!-- lineId: sl_1000000003 -->',
      ].join('\n'),
    });
    const result = await compileShow('show-notes', state);
    const text = await result.files[0]!.blob.text();
    expect(text).toContain('- (untimed) Untimed middle');
    expect(result.log.notes.some((n) => n.includes('untimed segments'))).toBe(true);
  });
});

describe('the transcript', () => {
  it('writes each speaker and the text, segment by segment, narration set apart — no cues or timings', async () => {
    const text = await firstShowText('transcript-md', makeShowProject());
    expect(text).toBe(
      [
        '# Episode 1',
        '',
        '## Cold open',
        '',
        '_Previously, on the show._',
        '',
        '## The interview',
        '',
        '**HOST_A:** Welcome back to the show today.',
        '',
        '**GUEST:** We lit the lamp.',
        '',
        '## Outro',
        '',
        '**HOST_A:** See you next week.',
        '',
      ].join('\n'),
    );
  });

  it('writes the codex entry’s display name when the speaker resolved to one', async () => {
    const text = await firstShowText('transcript-md', makeShowProject({ codex: [HOST_ALICE] }));
    expect(text).toContain('**Host Alice:** Welcome back to the show today.');
  });
});

describe('the teleprompter', () => {
  it('writes the spoken lines only — no labels, cues or headings — one script line per paragraph', async () => {
    const text = await firstShowText('teleprompter', makeShowProject());
    expect(text).toBe(
      [
        'Previously, on the show.',
        '',
        'Welcome back to the show today.',
        '',
        'We lit the lamp.',
        '',
        'See you next week.',
        '',
      ].join('\n'),
    );
  });

  it('wraps at the recipe’s teleprompterWidth when one is set', () => {
    const output = renderMedia(
      mediaRequest(makeShowProject(), 'teleprompter', { title: 'The Show', date: '2026-11-15', base: 'Episode 1', teleprompterWidth: 20 }),
    );
    expect(output.files[0]?.text).toContain('Welcome back to the\nshow today.');
  });

  it('refuses a selection with no episode', async () => {
    const state = emptyProject();
    await expect(compileShow('teleprompter', state)).rejects.toBeInstanceOf(MediaRefusedError);
    await expect(compileShow('show-notes', state)).rejects.toThrow(/no episode/);
    await expect(compileShow('transcript-md', state)).rejects.toThrow(/no episode/);
  });
});

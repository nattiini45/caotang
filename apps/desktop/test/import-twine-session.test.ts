import { describe, expect, it } from 'vitest';

import { createReaderSession } from '../src/import-preview/reader-session.js';

const TWEE = [':: StoryData', '{"format":"Harlowe","format-version":"3.3.8"}', '', ':: Start', 'Go [[On->End]].', '', ':: End', 'Done.'].join('\n');

describe('the Twine reader session', () => {
  it('reads Twee off the main thread contract as a story plan', async () => {
    const session = createReaderSession();
    await session({ kind: 'open', reader: 'twine', bytes: new TextEncoder().encode(TWEE), fileName: 'story.twee' });
    const reply = await session({ kind: 'read', reader: 'twine' });
    expect(reply.kind).toBe('twine');
    if (reply.kind !== 'twine') return;
    expect(reply.result.ok).toBe(true);
    if (!reply.result.ok) return;
    expect(reply.result.value.stories[0]?.plan.report.choices).toBe(1);
    expect(reply.result.value.stories[0]?.plan.report.reading).toBe('harlowe');
  });

  it('refuses bytes over the input cap before decoding them', async () => {
    const session = createReaderSession();
    await session({ kind: 'open', reader: 'twine', bytes: new Uint8Array(5_000_001), fileName: 'large.twee' });
    const reply = await session({ kind: 'read', reader: 'twine' });
    expect(reply).toMatchObject({ kind: 'twine', result: { ok: false, error: { code: 'too-large' } } });
  });
});

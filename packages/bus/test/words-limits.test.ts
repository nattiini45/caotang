/** The `words` check's section-limits option (hooks.md §5, goals-progress §11). */
import { describe, expect, it } from 'vitest';

import { readHook } from '../src/index.js';

function draft(check: Record<string, unknown>): Record<string, unknown> {
  return { name: 'Section limits', event: 'tool.after', enabled: true, handler: { kind: 'check', check } };
}

describe('a words check with limits', () => {
  it('reads limits: true alone or beside min and max', () => {
    const alone = readHook(draft({ kind: 'words', limits: true }), false);
    expect(alone.ok).toBe(true);
    if (alone.ok) expect(alone.value.handler.check).toEqual({ kind: 'words', limits: true });
    const both = readHook(draft({ kind: 'words', max: 500, limits: true }), false);
    expect(both.ok).toBe(true);
    if (both.ok) expect(both.value.handler.check).toEqual({ kind: 'words', max: 500, limits: true });
  });

  it('refuses limits: false and a words check with no bound and no limits', () => {
    expect(readHook(draft({ kind: 'words', limits: false }), false).ok).toBe(false);
    expect(readHook(draft({ kind: 'words' }), false).ok).toBe(false);
  });
});

import { describe, expect, it, vi } from 'vitest';
import { emptyLayout } from '@caotang/windows';

import type { AppDb } from '../src/app/app-db.js';
import { layoutSaver, SAVE_DELAY_MS } from '../src/components/shell/windows/layout-store.js';

/** The debounced layout saver tells its owner when the newest layout is written (window-manager.md §8). */
describe('layoutSaver', () => {
  it('settles once, after the newest write, never while a newer layout waits', async () => {
    vi.useFakeTimers();
    const writes: unknown[] = [];
    let finish: () => void = () => undefined;
    const db = { put: (_key: string, value: unknown) => new Promise<void>((done) => { writes.push(value); finish = done; }) } as unknown as AppDb;
    const settled = vi.fn();
    const saver = layoutSaver('p', () => db, settled);
    const stored = { layout: emptyLayout(), desktop: { w: 800, h: 600 } };
    saver.schedule(stored);
    vi.advanceTimersByTime(SAVE_DELAY_MS);
    expect(writes).toHaveLength(1);
    saver.schedule(stored);
    finish();
    await vi.runAllTimersAsync();
    expect(settled).not.toHaveBeenCalled();
    finish();
    await vi.runAllTimersAsync();
    expect(writes).toHaveLength(2);
    expect(settled).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});

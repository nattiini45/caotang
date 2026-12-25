// @vitest-environment jsdom

/**
 * The shared lazy boundary (lazy-view.tsx): a view whose download failed after its boundary was closed is made again when it is opened
 * afresh, so the next visit does not show the old error without trying; Try again makes the load again too.
 */
import { act, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';

import { LazyBoundary, lazyView } from '../src/components/lazy-view.js';
import { findButton, mount } from './support/dom.js';
import { setupEnglish } from './support/i18n.js';

setupEnglish();

function LoadedView(): ReactNode {
  return <p>Loaded view</p>;
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason: unknown) => void = () => undefined;
  const promise = new Promise<T>((settle, fail) => {
    resolve = settle;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe('a lazy view', () => {
  it('is made again on the next visit when its load failed after its boundary unmounted', async () => {
    const first = deferred<{ readonly default: typeof LoadedView }>();
    let calls = 0;
    const View = lazyView<typeof LoadedView>(() => {
      calls += 1;
      return calls === 1 ? first.promise : Promise.resolve({ default: LoadedView });
    });

    const closed = mount();
    await closed.render(
      <LazyBoundary label="A view">
        <View />
      </LazyBoundary>,
    );
    expect(closed.host.textContent).toContain('Loading A view…');
    await closed.unmount();

    // The download fails only after the boundary that started it has gone.
    first.reject(new Error('offline'));
    await Promise.resolve();
    await Promise.resolve();

    const reopened = mount();
    await reopened.render(
      <LazyBoundary label="A view">
        <View />
      </LazyBoundary>,
    );
    await act(async () => { await Promise.resolve(); });
    expect(calls).toBe(2);
    expect(reopened.host.querySelector('[role="alert"]')).toBeNull();
    expect(reopened.host.textContent).toContain('Loaded view');
    await reopened.unmount();
  });

  it('is made again when Try again is pressed after a failed load', async () => {
    let calls = 0;
    const View = lazyView<typeof LoadedView>(() => {
      calls += 1;
      return calls === 1 ? Promise.reject(new Error('offline')) : Promise.resolve({ default: LoadedView });
    });

    const view = mount();
    await view.render(
      <LazyBoundary label="A view">
        <View />
      </LazyBoundary>,
    );
    await act(async () => { await Promise.resolve(); });
    expect(view.host.querySelector('[role="alert"]')?.textContent).toContain('A view could not be loaded');

    await act(async () => { findButton(view.host, 'Try again').click(); });
    await act(async () => { await Promise.resolve(); });
    expect(calls).toBe(2);
    expect(view.host.querySelector('[role="alert"]')).toBeNull();
    expect(view.host.textContent).toContain('Loaded view');
    await view.unmount();
  });
});

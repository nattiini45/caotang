import { test } from '@playwright/test';

/**
 * Stands `document` and `window` in as plain event targets while the calling spec file (or describe) runs, and puts back what was
 * there afterwards: an opened session listens for the page's flush signals (visibilitychange, pagehide), which a run without a
 * browser has no source of. Returns the two targets, for a test that fires a signal. Not a spec file: it is imported.
 */
export function standInPageEvents(): { readonly document: EventTarget; readonly window: EventTarget } {
  const globals = globalThis as unknown as Record<string, unknown>;
  const targets = { document: new EventTarget(), window: new EventTarget() };
  let previous: Record<string, unknown> = {};
  test.beforeAll(() => {
    previous = { document: globals['document'], window: globals['window'] };
    Object.assign(globals, targets);
  });
  test.afterAll(() => {
    Object.assign(globals, previous);
  });
  return targets;
}

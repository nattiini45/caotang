/**
 * What the reader-under-CSP specs share (import-read-worker.spec.ts, import-rtf-worker.spec.ts): the app loaded with a listener for
 * `securitypolicyviolation`, its policy checked, and a `'self'` module Worker run on what the page sends. Not a spec file: it is imported.
 */

import { fileURLToPath } from 'node:url';

import { expect, type Page } from '@playwright/test';

declare global {
  interface Window {
    __cspViolations?: string[];
  }
}

/** A file beside the specs, at the URL the dev server serves it under (`/@fs/…`), same origin as the page. */
export const fsUrl = (relative: string): string =>
  `/@fs/${fileURLToPath(new URL(relative, import.meta.url)).replaceAll('\\', '/').replace(/^\/+/, '')}`;

/** Loads the app with every CSP violation recorded, and checks that its policy admits a `'self'` Worker and no `unsafe-eval`. */
export async function openUnderPolicy(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (event) => {
      window.__cspViolations?.push(`${event.effectiveDirective} refused ${event.blockedURI || '(inline)'}`);
    });
  });
  await page.goto('/');
  const policy = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  expect(policy).toContain("worker-src 'self'");
  expect(policy).not.toContain('unsafe-eval');
}

/** Runs the module Worker at `workerUrl` on `data`, and resolves to the one message it posts back (or the error it failed with). */
export async function inWorker(page: Page, workerUrl: string, data: unknown): Promise<unknown> {
  return page.evaluate(
    async ({ workerUrl, data }) =>
      new Promise<unknown>((resolve) => {
        const worker = new Worker(workerUrl, { type: 'module' });
        worker.onmessage = (event: MessageEvent) => {
          resolve(event.data);
          worker.terminate();
        };
        worker.onerror = (event) => resolve({ error: event.message || 'the worker failed to start' });
        worker.postMessage(data);
      }),
    { workerUrl, data },
  );
}

/** The violations the page reported since it loaded. */
export async function violationsOf(page: Page): Promise<string[]> {
  return page.evaluate(() => window.__cspViolations ?? ['the violation listener was not installed']);
}

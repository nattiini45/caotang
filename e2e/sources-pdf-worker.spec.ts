/**
 * The source shelf's PDF extraction Worker (sources-and-evidence.md §7), under the page CSP. The one-page fixture proves the
 * projection and metadata; the generated three-hundred-page fixture proves the page stays responsive while extraction runs. Both
 * are repository fixtures, not network input.
 */

import { fileURLToPath } from 'node:url';

import { expect, test } from '@playwright/test';

import { sourcePdfFixtureBytes } from '../apps/desktop/test/source-pdf/fixture.js';
import { threeHundredPagePdfBytes } from '../apps/desktop/test/source-pdf/three-hundred-pages.js';

declare global {
  interface Window {
    __cspViolations?: string[];
  }
}

const fsUrl = (relative: string): string =>
  `/@fs/${fileURLToPath(new URL(relative, import.meta.url)).replaceAll('\\', '/').replace(/^\/+/, '')}`;

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (event) => {
      window.__cspViolations?.push(`${event.effectiveDirective} refused ${event.blockedURI || '(inline)'}`);
    });
  });
});

test('a PDF extracts in a self module Worker with no CSP violation', async ({ page }) => {
  await page.goto('/');
  const policy = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  expect(policy).toContain("worker-src 'self'");
  expect(policy).not.toContain('unsafe-eval');

  const result = await page.evaluate(
    async ({ hostUrl, data }) => {
      const hostModule = await import(/* @vite-ignore */ hostUrl);
      const host = new hostModule.SourcePdfHost();
      try {
        const extracted = await host.extract(new Uint8Array(data));
        return {
          scan: extracted.scan,
          metadata: extracted.metadata,
          extractor: extracted.projection.extractor,
          lines: extracted.projection.pages?.[0]?.lines,
        };
      } finally {
        host.dispose();
      }
    },
    { hostUrl: fsUrl('../apps/desktop/src/source-pdf/host.ts'), data: [...sourcePdfFixtureBytes()] },
  );

  expect(result).toEqual({
    scan: false,
    metadata: { title: 'A Study', authors: ['Jane Doe', 'John Roe'], year: 2020 },
    extractor: 'pdfjs-6.4.299',
    lines: ['The first line of the page.', 'The second, with a hy-', 'phenated break.'],
  });
  expect(await page.evaluate(() => window.__cspViolations ?? ['the violation listener was not installed'])).toEqual([]);
});

test('a three-hundred-page PDF extraction leaves the page responsive', async ({ page }) => {
  await page.goto('/');
  const bytes = threeHundredPagePdfBytes();
  const result = await page.evaluate(
    async ({ hostUrl, data }) => {
      const hostModule = await import(/* @vite-ignore */ hostUrl);
      const host = new hostModule.SourcePdfHost();
      try {
        const extractionPromise = host.extract(new Uint8Array(data));
        // The page thread must answer while the workers parse and walk all three hundred pages.
        await new Promise((resolve) => setTimeout(resolve, 25));
        const before = performance.now();
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const frameMilliseconds = performance.now() - before;
        const extracted = await extractionPromise;
        return { frameMilliseconds, pages: extracted.projection.pages?.length, first: extracted.projection.pages?.[299]?.lines?.[0] };
      } finally {
        host.dispose();
      }
    },
    { hostUrl: fsUrl('../apps/desktop/src/source-pdf/host.ts'), data: [...bytes] },
  );

  expect(result.pages).toBe(300);
  expect(result.first).toBe('Page 300 begins with a quotable passage.');
  expect(result.frameMilliseconds).toBeLessThan(100);
  expect(await page.evaluate(() => window.__cspViolations ?? [])).toEqual([]);
});

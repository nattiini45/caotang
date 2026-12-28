/**
 * The built-in wallpapers are painted again on every full repaint, on the CPU where there is no GPU. A Gaussian blur over a
 * large shape costs seconds a frame at 4K, so the wide colour glows are radial gradients and a blur filter stays small
 * (modern-interface.md §5.3).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const FOLDER = fileURLToPath(new URL('../src/components/shell/modern/wallpapers/', import.meta.url));

it('keeps every wallpaper blur small enough to repaint without a GPU', () => {
  const files = readdirSync(FOLDER).filter((name) => name.endsWith('.svg'));
  expect(files.length).toBeGreaterThan(0);
  const wide = files.flatMap((name) => [...readFileSync(`${FOLDER}${name}`, 'utf8').matchAll(/<feGaussianBlur[^>]*stdDeviation="([0-9.]+)"/g)]
    .filter((match) => Number(match[1]) > 18)
    .map((match) => `${name}: stdDeviation ${match[1]}`));
  expect(wide).toEqual([]);
});

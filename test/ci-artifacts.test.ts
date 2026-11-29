import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const dir = '.github/workflows';
const steps = readdirSync(dir)
  .filter((f) => f.endsWith('.yml'))
  .flatMap((file) =>
    readFileSync(`${dir}/${file}`, 'utf8')
      .split(/\n(?= {6}- )/)
      .filter((s) => /uses: actions\/upload-(pages-)?artifact@/.test(s))
      .map((step) => ({ file, step, name: /name: ([^\n]+)/.exec(step.slice(step.indexOf('with:')))?.[1] ?? 'pages' })),
  );

describe('CI artifact retention', () => {
  it('sets a retention on every upload, never above 7 days', () => {
    expect(steps.length).toBeGreaterThan(0);
    for (const { file, name, step } of steps) {
      const days = Number(/retention-days: (\d+)/.exec(step)?.[1]);
      expect(days, `${file} ${name}`).toBeGreaterThan(0);
      expect(days, `${file} ${name}`).toBeLessThanOrEqual(7);
    }
  });

  it('uploads human-read reports only when something failed, for 3 days', () => {
    for (const { file, name, step } of steps.filter((s) => /playwright-report|corpus/.test(s.name))) {
      expect(step, `${file} ${name}`).toMatch(/if: (failure\(\)|.*result != 'success')/);
      expect(step, `${file} ${name}`).toContain('retention-days: 3');
    }
  });

  it('keeps blob reports for the merge job only a day', () => {
    const blobs = steps.filter((s) => s.name.includes('blob-report'));
    expect(blobs).toHaveLength(2);
    for (const { step } of blobs) expect(step).toContain('retention-days: 1');
  });
});

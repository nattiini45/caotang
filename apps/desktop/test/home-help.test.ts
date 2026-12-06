/** The home agent's bundled-guide retrieval: lexical hits, bounded answers, and no project access. */

import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { searchHomeHelp } from '../src/app/home-help.js';

const guide = readFileSync(new URL('../../../docs/USER-GUIDE.md', import.meta.url), 'utf8');
const loadGuide = async (): Promise<string> => guide;

describe('searchHomeHelp', () => {
  it('finds the guide section for a plain-words project question', async () => {
    const answers = await searchHomeHelp('create a project', 3, loadGuide);
    expect(answers.length).toBeGreaterThan(0);
    expect(answers[0]?.heading.toLowerCase()).toContain('project');
    expect(answers[0]?.score).toBeGreaterThan(0);
  });

  it('bounds the number and size of answers', async () => {
    const answers = await searchHomeHelp('agent project export settings', 2, loadGuide);
    expect(answers.length).toBeLessThanOrEqual(2);
    for (const answer of answers) expect(answer.text.length).toBeLessThanOrEqual(1200);
  });

  it('finds the Windows instructions deep in their long guide sections', async () => {
    const answers = await searchHomeHelp('How do I turn on the Windows interface?', 3, loadGuide);
    expect(answers.length).toBeGreaterThan(0);
    expect(answers.some((answer) => answer.text.includes('Turn on **Windows** in Settings › Appearance › Modern interface'))).toBe(true);
  });

  it('answers nothing for punctuation only', async () => {
    expect(await searchHomeHelp('--- !!!', 3, loadGuide)).toEqual([]);
  });
});

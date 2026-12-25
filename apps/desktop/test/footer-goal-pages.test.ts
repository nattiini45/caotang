/** The footer's goal words for the pages metric and exclusions (goals-progress §11, footer-model.ts). */
import { expect, it } from 'vitest';

import { goalSentence, paceCountOf, unitOf } from '../src/app/footer-model.js';
import { setupEnglish } from './support/i18n.js';

setupEnglish();

const plain = (text: string): string => text.replace(/[\u2066-\u2069]/g, '');

it('reads pages as the unit and in the pace and goal sentences', () => {
  expect(unitOf({ metric: 'pages' })).toBe('pages');
  expect(unitOf({ metric: 'chars' })).toBe('characters');
  expect(unitOf({})).toBe('words');
  expect(paceCountOf({ metric: 'pages' }, 3)).toBe('3 pages');
  expect(paceCountOf({ metric: 'pages' }, 1)).toBe('1 page');
  const goal = { comparator: 'at-most' as const, metric: 'pages' as const, target: 12 };
  expect(plain(goalSentence(goal, 'Chapter 2'))).toBe('at most 12 pages on Chapter 2');
  expect(plain(goalSentence({ ...goal, target: 1 }, 'Chapter 2'))).toBe('at most 1 page on Chapter 2');
  const dated = plain(goalSentence({ ...goal, deadline: '2026-10-31' }, 'Chapter 2'));
  expect(dated.startsWith('at most 12 pages on Chapter 2 by ')).toBe(true);
  expect(dated).toContain('2026');
});

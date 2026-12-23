/**
 * The focus layer's mode table. The mode is a typed union, so its row is always there; a name that is not a row
 * (`constructor`, `toString`) is an inherited member of the table's prototype and must read as no row at all — the
 * nothing the switch this table replaced gave for a mode it did not know. The modes themselves are covered through
 * `assemble` in `layers.test.ts` and `assemble.test.ts`.
 */
import { describe, expect, it } from 'vitest';

import { focusText } from '../src/layers/focus.js';

type FocusInput = Parameters<typeof focusText>[0];

const inputFor = (mode: string): FocusInput => ({
  node: { id: 'n_ch3', title: 'A scene', synopsis: '', notes: '' },
  body: 'The sea was calm.',
  mode,
  selection: undefined,
  budgetTokens: 4_000,
  carryTokens: 0,
  flowUp: false,
  continuationChars: 0,
} as unknown as FocusInput);

describe('the focus mode table', () => {
  it('reads a mode named like an inherited property as no mode at all', () => {
    expect(focusText(inputFor('constructor'))).toBeUndefined();
    expect(focusText(inputFor('toString'))).toBeUndefined();
  });
});

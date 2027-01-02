import { describe, expect, it } from 'vitest';

import { REMEMBERED_PREFIX, SESSION_PREFIX, isReservedSecureStoreName, isSecureStoreName } from '../src/secure-store.js';

describe('the Keystore entry names', () => {
  it('accepts a plain lower-case name', () => {
    for (const name of ['a', 'mk:0123456789abcdef', 'session:0123', 'device.id-1']) expect(isSecureStoreName(name), name).toBe(true);
  });

  it('refuses a separator, an upper-case letter, a leading dot, a blank and an over-long name', () => {
    for (const name of ['a/b', 'A', '.hidden', '', 'a b', 'a'.repeat(129), null, 7]) expect(isSecureStoreName(name), String(name)).toBe(false);
  });

  it('keeps the session entry out of the page\'s reach', () => {
    expect(isReservedSecureStoreName(`${SESSION_PREFIX}abc`)).toBe(true);
    expect(isReservedSecureStoreName(`${REMEMBERED_PREFIX}abc`)).toBe(false);
    expect(isReservedSecureStoreName('session')).toBe(false);
  });
});

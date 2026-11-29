import { describe, expect, it } from 'vitest';
import { installDevice } from '../src/desktop-account/device.js';

function memory(): Pick<Storage, 'getItem' | 'setItem'> {
  const values = new Map<string, string>();
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); } };
}

describe('the desktop account device label', () => {
  it('stays the same for one install across window opens', () => {
    const storage = memory();
    const first = installDevice(storage, () => 'device-label-one');
    expect(installDevice(storage, () => 'device-label-two')).toBe(first);
  });

  it('replaces a damaged saved label', () => {
    const storage = memory();
    storage.setItem('caotang-desktop-account.device', 'x');
    expect(installDevice(storage, () => 'device-label-new')).toBe('device-label-new');
    expect(installDevice(storage)).toBe('device-label-new');
  });
});

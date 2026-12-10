import { describe, expect, it } from 'vitest';
import { installDevice } from '../src/desktop-account/device.js';
import { memoryStorage } from './support/env.js';

describe('the desktop account device label', () => {
  it('stays the same for one install across window opens', () => {
    const storage = memoryStorage();
    const first = installDevice(storage, () => 'device-label-one');
    expect(installDevice(storage, () => 'device-label-two')).toBe(first);
  });

  it('replaces a damaged saved label', () => {
    const storage = memoryStorage();
    storage.setItem('caotang-desktop-account.device', 'x');
    expect(installDevice(storage, () => 'device-label-new')).toBe('device-label-new');
    expect(installDevice(storage)).toBe('device-label-new');
  });
});

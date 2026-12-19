/**
 * Modern's two view preferences (modern-interface.md §5.3, §9.4): **Reduce transparency** and **Reduce motion**, switches in
 * Settings › Appearance for systems that do not expose `prefers-reduced-transparency` or `prefers-reduced-motion`. They apply to the
 * Modern interface only (Q7): Classic has no glass and almost no motion.
 *
 * Each is kept in this browser's local storage (`caotang.modern.transparency`, `caotang.modern.motion`, the value `'reduced'` or no key),
 * read before the first paint with the interface (interface.ts calls {@link applyModernPreferences}), and put on `<html>` as
 * `data-transparency='reduced'` and `data-motion='reduced'`. Only Modern's stylesheets read the attributes, under
 * `:root[data-shell='modern']`. Every storage access is guarded: a failed store only loses the memory, not the switch.
 */

import { localStore, readKey, writeKey } from './local-store.js';

export const TRANSPARENCY_KEY = 'caotang.modern.transparency';
export const MOTION_KEY = 'caotang.modern.motion';

export interface ModernPreferences {
  readonly reduceTransparency: boolean;
  readonly reduceMotion: boolean;
}

/** The part of `Storage` the preferences use. */
export type PreferenceStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const reduced = (store: PreferenceStore | null, key: string): boolean => readKey(store, key) === 'reduced';

// Switches set this visit that the store could not keep, by store (`null` is no store at all): they hold until the page goes.
const unkept = new WeakMap<object, Partial<Record<keyof ModernPreferences, boolean>>>();
const NO_STORE = {};

/** The stored preferences, with any this visit could not keep; both off when nothing is stored or the store cannot be read. */
export function readModernPreferences(store: PreferenceStore | null = localStore()): ModernPreferences {
  return { reduceTransparency: reduced(store, TRANSPARENCY_KEY), reduceMotion: reduced(store, MOTION_KEY), ...unkept.get(store ?? NO_STORE) };
}

/** The `<html>` attributes the preferences stand for: present only for a reduction. */
export function preferenceAttributes(preferences: ModernPreferences): { transparency: 'reduced' | null; motion: 'reduced' | null } {
  return { transparency: preferences.reduceTransparency ? 'reduced' : null, motion: preferences.reduceMotion ? 'reduced' : null };
}

/** Puts the preferences on `<html>`: the stored ones, or the ones given. */
export function applyModernPreferences(preferences: ModernPreferences = readModernPreferences()): void {
  const root = document.documentElement;
  for (const [name, value] of Object.entries(preferenceAttributes(preferences))) {
    if (value === null) delete root.dataset[name];
    else root.dataset[name] = value;
  }
}

/** Turns one preference on or off, keeps it, and applies both at once. Returns the preferences now in force. */
export function setModernPreference(
  name: keyof ModernPreferences,
  on: boolean,
  store: PreferenceStore | null = localStore(),
): ModernPreferences {
  const owner = store ?? NO_STORE;
  const memory = { ...unkept.get(owner) };
  // Not kept, the switch applies to this visit only.
  if (writeKey(store, name === 'reduceTransparency' ? TRANSPARENCY_KEY : MOTION_KEY, on ? 'reduced' : null)) delete memory[name];
  else memory[name] = on;
  unkept.set(owner, memory);
  const next = { ...readModernPreferences(store), [name]: on };
  applyModernPreferences(next);
  return next;
}

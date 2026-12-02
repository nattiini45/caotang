/**
 * The lazy-chunk catalogue registry ([i18n.md §3.3](../../../docs/architecture/i18n.md)): a chunk's English joins the
 * fallback at registration, a language switch loads every registered chunk's catalogue before it activates, a failed
 * chunk load leaves the active language alone, and the ready promise holds the chunk back until its language is in place.
 * The cases share the runtime's one registry, so each uses its own chunk name and message ids.
 */
import { i18n, type Messages } from '@lingui/core';
import { describe, expect, it } from 'vitest';

import { activateCatalogue, activateEnglish, registerChunkCatalogue, withEnglishFallback } from '../src/i18n/runtime.js';

function deferred(): { promise: Promise<Messages>; resolve: (messages: Messages) => void } {
  let resolve: (messages: Messages) => void = () => undefined;
  const promise = new Promise<Messages>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function settled(promise: Promise<unknown>): Promise<boolean> {
  let done = false;
  void promise.then(() => {
    done = true;
  });
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
  return done;
}

describe('the chunk catalogue registry', () => {
  it('merges a chunk\'s English into the active catalogue and the English fallback when it registers', async () => {
    activateEnglish();
    await registerChunkCatalogue({ name: 'test-english', en: { 'chunk-english': ['Chunk sentence'] }, load: { de: async () => ({}) } });

    expect(i18n._('chunk-english')).toBe('Chunk sentence');
    expect(withEnglishFallback({})['chunk-english']).toEqual(['Chunk sentence']);
  });

  it('includes a chunk that registers while a German switch is loading', async () => {
    activateEnglish();
    const entryWait = deferred();
    await registerChunkCatalogue({ name: 'test-gate', en: { 'chunk-gate': ['Gate'] }, load: { de: () => entryWait.promise } });
    const switching = activateCatalogue('de');
    await registerChunkCatalogue({ name: 'test-late', en: { 'chunk-late': ['Late'] }, load: { de: async () => ({ 'chunk-late': ['Spät'] }) } });
    entryWait.resolve({ 'chunk-gate': ['Tor'] });
    await switching;
    expect(i18n.locale).toBe('de');
    expect(i18n._('chunk-late')).toBe('Spät');
  });

  it('loads every registered chunk\'s catalogue before a German activation, and only then activates', async () => {
    activateEnglish();
    const german = deferred();
    await registerChunkCatalogue({ name: 'test-switch', en: { 'chunk-switch': ['Switch'] }, load: { de: () => german.promise } });

    const switching = activateCatalogue('de');
    expect(await settled(switching)).toBe(false);
    expect(i18n.locale).toBe('en');

    german.resolve({ 'chunk-switch': ['Wechsel'] });
    await switching;
    expect(i18n.locale).toBe('de');
    expect(i18n._('chunk-switch')).toBe('Wechsel');
    // An id the chunk's German catalogue lacks falls back to the chunk's English, not a raw id.
    expect(i18n._('chunk-english')).toBe('Chunk sentence');
  });

  it('holds the ready promise until the active language\'s chunk catalogue is in place', async () => {
    await activateCatalogue('de');
    const german = deferred();
    const ready = registerChunkCatalogue({ name: 'test-ready', en: { 'chunk-ready': ['Ready'] }, load: { de: () => german.promise } });

    expect(await settled(ready)).toBe(false);
    german.resolve({ 'chunk-ready': ['Bereit'] });
    await ready;
    expect(i18n._('chunk-ready')).toBe('Bereit');
  });

  it('keeps the chunk\'s English when its catalogue fails at registration, and still settles', async () => {
    await activateCatalogue('de');
    await registerChunkCatalogue({ name: 'test-register-failure', en: { 'chunk-fallback': ['Fallback'] }, load: { de: () => Promise.reject(new Error('offline')) } });

    expect(i18n.locale).toBe('de');
    expect(i18n._('chunk-fallback')).toBe('Fallback');
  });

  it('leaves the active language untouched when a chunk catalogue fails to load on a switch', async () => {
    activateEnglish();
    let fail = false;
    await registerChunkCatalogue({
      name: 'test-failure',
      en: { 'chunk-failure': ['Kept'] },
      load: { de: async () => {
        if (fail) throw new Error('offline');
        return { 'chunk-failure': ['Behalten'] };
      } },
    });

    fail = true;
    await expect(activateCatalogue('de')).rejects.toThrow('offline');
    expect(i18n.locale).toBe('en');
    expect(i18n._('chunk-failure')).toBe('Kept');
  });
});

// @vitest-environment jsdom
/**
 * Settings › Extensions says why a picked bundle is refused, in the section where the review card would have opened
 * (extensions.md §3 step 2). The status line sits behind the Settings dialog, so the reason must be in the section
 * itself, in the reader's own words and in the interface language.
 */
import { act } from 'react';
import { loadZipEngine } from '@caotang/store';
import { describe, expect, it } from 'vitest';

import type { AppServices } from '../src/app/services.js';
import { ExtensionsSection } from '../src/components/ExtensionsSection.js';
import { activateCatalogue } from '../src/i18n/runtime.js';
// ExtensionsSection runs inside the lazy Settings chunk, which registers its own catalogue first (i18n.md §3.3).
import '../src/components/settings-catalogue.js';
import { mount } from './support/dom.js';
import { setupEnglish } from './support/i18n.js';

setupEnglish({ after: true });

/** The section needs only the extension host's pair: nothing is installed, and no pick here reaches an install. */
function services(): AppServices {
  return { db: null, mcp: {} } as unknown as AppServices;
}

/** A file the section's zip input accepts: everything the section reads from a picked file is its arrayBuffer. */
function pickedFile(bytes: Uint8Array): { arrayBuffer(): Promise<ArrayBuffer> } {
  return { arrayBuffer: async () => bytes.slice().buffer };
}

async function pickZip(host: HTMLElement, bytes: Uint8Array): Promise<void> {
  const input = host.querySelector<HTMLInputElement>('[data-testid="extension-zip-input"]');
  if (input === null) throw new Error('The extension zip input is not rendered.');
  Object.defineProperty(input, 'files', { configurable: true, value: [pickedFile(bytes)] });
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

/** Waits until the section's refusal says `text`, and returns the whole refusal sentence. */
async function refusalSaying(host: HTMLElement, text: string): Promise<string> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const refusal = host.querySelector('[data-testid="extension-refusal"]');
    if (refusal !== null && (refusal.textContent ?? '').includes(text)) return refusal.textContent ?? '';
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
  const shown = host.querySelector('[data-testid="extension-refusal"]')?.textContent ?? null;
  throw new Error(`No refusal said ${JSON.stringify(text)}; the section said ${JSON.stringify(shown)}.`);
}

async function brokenBundleZip(): Promise<Uint8Array> {
  const { zipSync } = await loadZipEngine();
  return zipSync({ 'manifest.json': new TextEncoder().encode('{ not json') });
}

async function validBundleZip(): Promise<Uint8Array> {
  const { zipSync } = await loadZipEngine();
  const enc = new TextEncoder();
  return zipSync({
    'manifest.json': enc.encode(JSON.stringify({
      manifestVersion: 1,
      name: 'screenplay-coverage',
      version: '1.0.0',
      title: 'Screenplay coverage',
      description: 'Coverage notes for a screenplay.',
      permissions: ['skills'],
    })),
    'skills/coverage/SKILL.md': enc.encode(['---', 'name: coverage', 'description: Write coverage notes.', '---', '', 'Cover the beats.', ''].join('\n')),
  });
}

/** Waits until the section shows the element `selector`. */
async function waitForSelector(host: HTMLElement, selector: string): Promise<Element> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const found = host.querySelector(selector);
    if (found !== null) return found;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
  throw new Error(`The section never showed ${JSON.stringify(selector)}.`);
}

describe('a refused extension pick', () => {
  it('shows the reader’s refusal where the review card would be, and opens no card', async () => {
    const view = mount();
    try {
      await view.render(<ExtensionsSection services={services()} />);
      await pickZip(view.host, await brokenBundleZip());
      const text = await refusalSaying(view.host, 'the manifest is not a bundle manifest');
      expect(text.endsWith('.')).toBe(true);
      expect(view.host.querySelector('[role="alert"]')?.textContent).toBe(text);
      expect(view.host.querySelector('[data-testid="extension-review-card"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('says when the picked file is not a zip that can be opened', async () => {
    const view = mount();
    try {
      await view.render(<ExtensionsSection services={services()} />);
      await pickZip(view.host, new TextEncoder().encode('not a zip at all'));
      const text = await refusalSaying(view.host, 'That file is not a zip that can be opened.');
      expect(text).toBe('That file is not a zip that can be opened.');
    } finally {
      await view.unmount();
    }
  });

  it('clears the refusal when a later pick opens the review card', async () => {
    const view = mount();
    try {
      await view.render(<ExtensionsSection services={services()} />);
      await pickZip(view.host, await brokenBundleZip());
      await refusalSaying(view.host, 'the manifest is not a bundle manifest');
      await pickZip(view.host, await validBundleZip());
      await waitForSelector(view.host, '[data-testid="extension-review-card"]');
      expect(view.host.querySelector('[data-testid="extension-refusal"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('shows the refusal in German when the interface is German', async () => {
    await activateCatalogue('de');
    const view = mount();
    try {
      await view.render(<ExtensionsSection services={services()} />);
      await pickZip(view.host, await brokenBundleZip());
      const text = await refusalSaying(view.host, 'das Manifest ist kein Paketmanifest');
      expect(text).toBe('das Manifest ist kein Paketmanifest: \u2068das Manifest ist kein JSON\u2069.');
      expect(text).not.toContain('the manifest is not');
    } finally {
      await view.unmount();
    }
  });
});

// @vitest-environment jsdom
/**
 * The refusal a link says where it was clicked (docs/architecture/mobile.md §6.4): it belongs to that link, so it goes when
 * the writer moves on to editing the references instead of staying under the list until the next click.
 */
import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { CodexReferences } from '../src/components/CodexReferences.js';
import { findButton, setupView } from './support/dom.js';
import { setupEnglish } from './support/i18n.js';

setupEnglish();

const view = setupView();

afterEach(() => {
  delete (window as unknown as { Capacitor?: unknown }).Capacitor;
});

const REFUSED = 'Caotang could not open that address.';

/** A click the way a writer makes it, with every pending answer settled. */
async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('a link the platform refuses', () => {
  it('says so where the link is, and the words go when the writer starts editing the references', async () => {
    (window as unknown as { Capacitor?: unknown }).Capacitor = {
      nativePromise: async () => ({ opened: false }),
      addListener: () => ({ remove: async () => undefined }),
    };
    await view.render(
      <CodexReferences records={[{ id: 'ref_0000000001', title: 'Tide Tables', url: 'https://example.com/tides' }]} onEdit={() => true} />,
    );
    const link = view.host.querySelector<HTMLAnchorElement>('a.codex-reference-link');
    expect(link).not.toBeNull();
    await click(link as HTMLAnchorElement);
    expect(view.host.textContent).toContain(REFUSED);
    await click(findButton(view.host, 'Edit reference Tide Tables', { label: true }));
    expect(view.host.textContent).not.toContain(REFUSED);
  });

  it('does not show an answer that arrives after the writer moved on to another reference', async () => {
    let answer: (opened: boolean) => void = () => undefined;
    (window as unknown as { Capacitor?: unknown }).Capacitor = {
      nativePromise: () => new Promise<{ opened: boolean }>((resolve) => {
        answer = (opened) => resolve({ opened });
      }),
      addListener: () => ({ remove: async () => undefined }),
    };
    await view.render(
      <CodexReferences records={[{ id: 'ref_0000000001', title: 'Tide Tables', url: 'https://example.com/tides' }]} onEdit={() => true} />,
    );
    const link = view.host.querySelector<HTMLAnchorElement>('a.codex-reference-link');
    expect(link).not.toBeNull();
    await click(link as HTMLAnchorElement);
    // The platform has not answered yet, and the writer starts editing the references.
    await click(findButton(view.host, 'Edit reference Tide Tables', { label: true }));
    await act(async () => {
      answer(false);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(view.host.textContent).not.toContain(REFUSED);
  });
});

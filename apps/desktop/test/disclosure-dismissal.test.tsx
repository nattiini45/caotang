// @vitest-environment jsdom
/**
 * The Modern disclosure dismissal (components/shared/hooks.ts): Escape closes an open `<details>`, and a key another surface has
 * already answered stays with that surface, so one Escape closes one thing (§8.11).
 */

import { act } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';

import { applyInterface, setModernShellLoader } from '../src/app/interface.js';
import { useDisclosureDismissal } from '../src/components/shared/hooks.js';
import { setupView } from './support/dom.js';

// jsdom lays nothing out, and the hook keeps only a disclosure that has a box.
Object.defineProperty(Element.prototype, 'getClientRects', { configurable: true, writable: true, value: () => [{}] });

function Probe(): null {
  useDisclosureDismissal();
  return null;
}

beforeEach(async () => {
  localStorage.clear();
  setModernShellLoader(() => Promise.resolve());
  await applyInterface('modern');
});

const view = setupView({ id: 'root', stubs: ['matchMedia'] });

/** The hook mounted, with an open `k-more` disclosure and a button inside it. */
async function openDisclosure(): Promise<HTMLDetailsElement> {
  await view.render(<Probe />);
  const details = document.createElement('details');
  details.className = 'k-more';
  details.open = true;
  const summary = document.createElement('summary');
  const button = document.createElement('button');
  details.append(summary, button);
  view.host.append(details);
  return details;
}

/** An Escape key press on the page, with `answer` (a surface that has the key first) mounted before it. */
function escape(answer?: (event: KeyboardEvent) => void): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  if (answer !== undefined) {
    window.addEventListener('keydown', answer, true);
    act(() => {
      document.body.dispatchEvent(event);
    });
    window.removeEventListener('keydown', answer, true);
  } else {
    act(() => {
      document.body.dispatchEvent(event);
    });
  }
  return event;
}

describe('the Modern disclosure dismissal', () => {
  it('closes an open disclosure on Escape', async () => {
    const details = await openDisclosure();
    escape();
    expect(details.open).toBe(false);
  });

  it('leaves it open when another surface has already answered the key', async () => {
    const details = await openDisclosure();
    const event = escape((key) => {
      if (key.key === 'Escape') key.preventDefault();
    });
    expect(event.defaultPrevented).toBe(true);
    expect(details.open).toBe(true);
  });
});

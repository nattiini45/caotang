// @vitest-environment jsdom
/** The passage menu answers the Menu key for a selection the editor holds but has not announced yet. */
import { act, createRef, type KeyboardEvent } from 'react';
import { expect, it, vi } from 'vitest';

import { usePassageMenu, type PassageMenu, type PassageMenuOptions } from '../src/components/editor-passage.js';
import type { ProjectSession } from '../src/app/session.js';
import { setupView } from './support/dom.js';

vi.mock('../src/components/lazy-view.js', () => ({ lazyView: () => () => null, LazyBoundary: () => null }));

const view = setupView({ stubs: ['layout'] });

it('opens on Shift+F10 pressed before the selection has been announced', async () => {
  let menu: PassageMenu | undefined;
  const host = createRef<HTMLDivElement>();
  const editor = { getSelection: () => ({ from: 0, to: 4 }), getContent: () => 'word' } as unknown as PassageMenuOptions['editor'];
  function Pane(): null {
    menu = usePassageMenu({ editor, host, docId: 'd_1', onDiscussPassage: () => {}, session: { state: {} } as unknown as ProjectSession, visible: true });
    return null;
  }
  await view.render(<Pane />);
  const preventDefault = vi.fn();
  await act(async () => menu!.hostHandlers.onKeyDown({ key: 'F10', shiftKey: true, preventDefault } as unknown as KeyboardEvent<HTMLDivElement>));
  expect(preventDefault).toHaveBeenCalledOnce();
});

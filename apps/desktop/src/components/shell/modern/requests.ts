/**
 * Requests between Modern's slots (modern-interface.md §8.9). The slots are independent components (slots.ts), each built by its own
 * issue, so one that asks another for something does it through a channel here instead of through `Workspace`: **Search** in the
 * bottom ornament (#306) opens the palette (#310); the palette asks the sidebar (#307) to show itself. Views and Scene info call
 * their existing handlers directly. A slot listens while it is mounted. `send` answers whether a listener took the request, so the asker can fall back to
 * the regions' own handler while the slot that would take it is not built yet.
 *
 * Plain modules on purpose: no React context, so a slot needs no provider above it and a test can send a request directly.
 */

import { createChannel, type Channel } from '../channels.js';

export { createChannel, type Channel } from '../channels.js';

/** Open the palette. `opener` takes focus back when it closes; absent, the element focused at the time does. */
export interface PaletteRequest {
  readonly opener?: HTMLElement | null;
}

export const paletteChannel: Channel<PaletteRequest> = createChannel<PaletteRequest>();

/**
 * Opens the palette, as **Search** and Ctrl+K (Cmd+K) do. #306's Search button calls `openPalette(event.currentTarget)`. Answers
 * false while no palette is mounted (Classic, or a test's own slots).
 */
export function openPalette(opener?: HTMLElement | null): boolean {
  return paletteChannel.send(opener === undefined ? {} : { opener });
}

export { sidebarChannel } from '../channels.js';

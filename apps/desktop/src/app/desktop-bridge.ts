import type { DesktopBridge } from '../../../desktop-shell/src/folder-contract.cjs';

/**
 * The desktop shell's bridge when this page runs in a shell of `version` or later, else `undefined` (the web build, an older shell). A page
 * reads the version before a member, so an older shell and a newer studio each see only what both have (folder-contract.cts).
 */
export function desktopAt(version: number): DesktopBridge | undefined {
  const desktop = typeof window === 'undefined' ? undefined : window.caotangDesktop;
  return desktop !== undefined && desktop.version >= version ? desktop : undefined;
}

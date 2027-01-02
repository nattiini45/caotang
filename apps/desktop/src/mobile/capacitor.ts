/**
 * The Capacitor host's own bridge, as the page sees it (docs/architecture/mobile.md §3.2, §4).
 *
 * Capacitor injects `window.Capacitor` into the WebView before the page's own scripts run, and that object is all this app
 * needs: `nativePromise` for a call that answers once and `addListener` for an event the plugin sends. `registerPlugin`,
 * which the `@capacitor/core` package adds on top, is not used — the web app would then depend on a package it does not
 * otherwise need, and the injected bridge is the whole contract.
 *
 * Every call here names a plugin of the app's own Android project. Nothing in this directory talks to a third-party plugin.
 */

/** The handle `addListener` returns; removing a listener is a call of its own. */
export interface CapacitorListener {
  remove(): Promise<void>;
}

/** The two calls of the injected bridge this app makes. */
export interface CapacitorBridge {
  nativePromise<T>(plugin: string, method: string, options?: Record<string, unknown>): Promise<T>;
  addListener(plugin: string, event: string, listener: (data: unknown) => void): CapacitorListener;
}

type CapacitorWindow = Window & {
  Capacitor?: {
    nativePromise?: (plugin: string, method: string, options?: Record<string, unknown>) => Promise<unknown>;
    addListener?: (plugin: string, event: string, listener: (data: unknown) => void) => CapacitorListener;
  };
};

/**
 * The host's bridge, or `undefined` in a browser tab and in the desktop shell, where nothing is injected. A page that has
 * no host behaves exactly as the web build does, so every caller here answers "no host" rather than throwing.
 */
export function capacitorBridge(): CapacitorBridge | undefined {
  const capacitor = typeof window === 'undefined' ? undefined : (window as CapacitorWindow).Capacitor;
  if (capacitor === undefined || typeof capacitor.nativePromise !== 'function' || typeof capacitor.addListener !== 'function') {
    return undefined;
  }
  const host = capacitor;
  return {
    nativePromise: <T>(plugin: string, method: string, options?: Record<string, unknown>): Promise<T> =>
      host.nativePromise!(plugin, method, options ?? {}) as Promise<T>,
    addListener: (plugin, event, listener) => host.addListener!(plugin, event, listener),
  };
}

/** The refusal code a plugin rejected with, when it rejected with one. A plugin rejects with its code as the message. */
export function refusalCode(error: unknown): string | null {
  return error instanceof Error && typeof error.message === 'string' && error.message !== '' ? error.message : null;
}

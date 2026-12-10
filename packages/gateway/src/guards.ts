/**
 * The small checks the gateway's config files share: shape guards, URL parsing, the header-value rule and random bytes. No imports,
 * because the desktop shell's main process loads the egress and keychain rules that use them.
 */

/** A non-null object that is not an array. */
export function isRecord(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw);
}

/** The parsed URL, or undefined when `raw` is not one. */
export function parseUrl(raw: string): URL | undefined {
  try {
    return new URL(raw);
  } catch {
    return undefined;
  }
}

/** Whether a URL carries a username or a password. */
export function hasCredentials(url: URL): boolean {
  return url.username !== '' || url.password !== '';
}

/** Whether a URL is a bare origin: no credentials, no path, no query, no fragment. */
export function isBareOrigin(url: URL): boolean {
  return !hasCredentials(url) && url.pathname === '/' && url.search === '' && url.hash === '';
}

/** Whether text carries a control character: in a header value a line break would split one header into two. */
export function hasControl(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function defaultRandomBytes(n: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(n);
  globalThis.crypto.getRandomValues(out);
  return out;
}

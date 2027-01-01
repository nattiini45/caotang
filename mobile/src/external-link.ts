/**
 * The links the app hands to Android Custom Tabs (docs/architecture/mobile.md §4, §6.4). The WebView never navigates to
 * a remote page, so a link is either one the platform's browser may open or it is refused.
 */

export type ExternalLinkRefusal = 'invalid-url';

/** The longest address handed to a browser, as ExternalLinkPlugin.java's EXTERNAL_LINK_LIMIT. */
export const EXTERNAL_LINK_LIMIT = 2048;

/** A web address Custom Tabs may open. Anything else — a scheme, a credential, a length — is refused. */
export function checkExternalUrl(input: unknown): { readonly ok: true; readonly url: string } | { readonly ok: false; readonly code: ExternalLinkRefusal } {
  if (typeof input !== 'string' || input.length > EXTERNAL_LINK_LIMIT) return { ok: false, code: 'invalid-url' };
  // Surrounding whitespace is refused rather than trimmed, as the plugin's URL reader refuses it.
  if (input !== input.trim()) return { ok: false, code: 'invalid-url' };
  // A plain http(s) address only: the scheme is followed by "://" and a non-empty authority with no credentials (not
  // even an empty "@") and no backslash, as ExternalLinkPlugin.java requires.
  const scheme = /^https?:\/\//i.exec(input);
  if (scheme === null) return { ok: false, code: 'invalid-url' };
  const rest = input.slice(scheme[0].length);
  const end = rest.search(/[/?#]/);
  const authority = end === -1 ? rest : rest.slice(0, end);
  if (authority === '' || authority.includes('@') || authority.includes('\\')) return { ok: false, code: 'invalid-url' };
  try {
    const url = new URL(input);
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username !== '' || url.password !== '' || url.hostname === '') {
      return { ok: false, code: 'invalid-url' };
    }
    return { ok: true, url: url.href };
  } catch {
    return { ok: false, code: 'invalid-url' };
  }
}

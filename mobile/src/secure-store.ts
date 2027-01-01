/**
 * What the Android Keystore store may hold and who may read it (docs/architecture/mobile.md §4). The account session
 * token is sealed under a reserved name the page can never ask for; the remembered account key is the one entry the page
 * reads back, because unlocking needs it.
 */

/** The entry names the plugin accepts: lower-case, no path separators, no whitespace, at most 128 characters. */
export const SECURE_STORE_NAME = /^[a-z0-9][a-z0-9._:-]{0,127}$/;

/** The prefix the session token is sealed under. A page call for an entry under it is refused. */
export const SESSION_PREFIX = 'session:';
/** The prefix a remembered account key is sealed under. */
export const REMEMBERED_PREFIX = 'mk:';

export function isSecureStoreName(value: unknown): value is string {
  return typeof value === 'string' && SECURE_STORE_NAME.test(value);
}

/** Whether an entry name is the plugin's own, so the page may not put, read or delete it. */
export function isReservedSecureStoreName(name: string): boolean {
  return name.startsWith(SESSION_PREFIX);
}

import { noContent } from './http.js';
import type { SyncServerBindings } from './index.js';

/** Signed, expiring tickets carried in cookies and desktop connection requests: HMAC-SHA-256 under the session secret. */

export type Identity = { id: string; login: string };
export type DesktopRequest = { id: string; challenge: string; codeTag: string };
export type Ticket = {
  purpose: 'oauth' | 'session' | 'desktop'; origin: string; expires: number; state?: string; verifier?: string; identity?: Identity;
  mode?: 'accounts'; account?: { id: string; revision: number }; desktop?: DesktopRequest; client?: 'desktop'; sid?: string;
};

export const SESSION_COOKIE = '__Host-caotang-session';
export const OAUTH_COOKIE = '__Host-caotang-oauth';
export const SESSION_SECONDS = 28_800;
export const encoder = new TextEncoder();

export function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

export function decodeBase64url(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (char) => char.charCodeAt(0));
}

/** The S256 challenge of a PKCE-style verifier. */
export async function s256(verifier: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(verifier))));
}

export function cookie(name: string, value: string, seconds: number): string {
  return `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${seconds}`;
}

/** A cookie sent exactly once; a duplicated name reads as none. */
export function readCookie(request: Request, name: string): string {
  const values = (request.headers.get('Cookie') ?? '').split(';').map((value) => value.trim()).filter((value) => value.startsWith(`${name}=`));
  return values.length === 1 ? values[0]!.slice(name.length + 1) : '';
}

/** A signed-out answer: the session cookie cleared. */
export const clearedSession = (): Response => noContent({ 'Set-Cookie': cookie(SESSION_COOKIE, '', 0) });

export async function signingKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function sign(ticket: Ticket, env: SyncServerBindings): Promise<string> {
  const payload = base64url(encoder.encode(JSON.stringify(ticket)));
  const mac = await crypto.subtle.sign('HMAC', await signingKey(env.SESSION_SECRET), encoder.encode(payload));
  return `${payload}.${base64url(new Uint8Array(mac))}`;
}

export async function verify(value: string, purpose: Ticket['purpose'], env: SyncServerBindings): Promise<Ticket | null> {
  if (value.length > 4096) return null;
  const [payload, mac, extra] = value.split('.');
  if (!payload || !mac || extra !== undefined) return null;
  try {
    if (!await crypto.subtle.verify('HMAC', await signingKey(env.SESSION_SECRET), decodeBase64url(mac), encoder.encode(payload))) return null;
    const ticket: Ticket = JSON.parse(new TextDecoder().decode(decodeBase64url(payload)));
    if (ticket.purpose !== purpose || ticket.origin !== env.PUBLIC_ORIGIN || !Number.isSafeInteger(ticket.expires) || ticket.expires <= Date.now()) return null;
    return ticket;
  } catch {
    return null;
  }
}

export function sessionOf(request: Request, env: SyncServerBindings): Promise<Ticket | null> {
  return verify(readCookie(request, SESSION_COOKIE), 'session', env);
}

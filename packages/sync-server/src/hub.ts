import { DurableObject } from 'cloudflare:workers';
import { accountMode, admit, type Admission, type HubAccount } from './auth.js';
import { forgetDesktopGrant, settleDesktopGrant, type DesktopGrantAction } from './desktop-grant.js';
import { accountsUnavailable, NO_STORE, reply, signInAgain } from './http.js';
import type { SyncServerBindings } from './index.js';

/** One hub per account (or allowlisted login): its live sockets, their presence, and the desktop grants named after it. */

const PROFILE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Attachment = { expires: number; profile?: string; connectedAt?: number; seen?: number; account?: HubAccount };

/** The `presence` query value: none, one browser-profile UUID, or `false` for anything else. */
export function presenceProfile(url: URL): string | null | false {
  const values = url.searchParams.getAll('presence');
  if (values.length === 0) return null;
  return values.length === 1 && PROFILE.test(values[0]!) ? values[0]!.toLowerCase() : false;
}

export class AccountHub extends DurableObject<SyncServerBindings> {
  constructor(ctx: DurableObjectState, env: SyncServerBindings) {
    super(ctx, env);
    if (!accountMode(env)) this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async desktopGrant(action: DesktopGrantAction, expires: number) {
    return settleDesktopGrant(this.ctx.storage, action, expires);
  }

  override async fetch(request: Request): Promise<Response> {
    const expires = Number(request.headers.get('X-Session-Expires'));
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket' || !Number.isSafeInteger(expires) || expires <= Date.now()) return reply(400, 'A verified WebSocket connection is required.');
    const profile = request.headers.get('X-Presence-Profile') ?? undefined;
    if (profile !== undefined && !PROFILE.test(profile)) return reply(400, 'Use a random browser-profile UUID for presence.');
    let account: HubAccount | undefined;
    if (accountMode(this.env)) {
      account = this.account(request.headers.get('X-Account'));
      if (!account) return signInAgain();
      const admission = await admit(this.env, account);
      if (admission === 'unavailable') return accountsUnavailable();
      if (admission === 'revoked') return signInAgain();
    }
    const removed = new Set<string>();
    const before = await this.live(removed) ?? [];
    const joined = profile && !before.some((socket) => this.attachment(socket)?.profile === profile);
    const pair = new WebSocketPair();
    pair[1].serializeAttachment({ expires, connectedAt: Date.now(), ...(profile ? { profile } : {}), ...(account ? { account } : {}) });
    this.ctx.acceptWebSocket(pair[1]);
    const sockets = this.publish([...before, pair[1]], joined ? 'joined' : 'snapshot', new Set(profile ? [profile] : []), removed);
    await this.schedule(sockets);
    return new Response(null, { status: 101, webSocket: pair[0], headers: NO_STORE });
  }

  private attachment(socket: WebSocket): Attachment | null {
    return socket.deserializeAttachment();
  }

  private account(value: string | null): HubAccount | undefined {
    try {
      const parsed = JSON.parse(value ?? 'null') as Partial<HubAccount> | null;
      return parsed && typeof parsed.id === 'string' && typeof parsed.githubId === 'string' && Number.isSafeInteger(parsed.revision) ? { id: parsed.id, githubId: parsed.githubId, revision: parsed.revision!, ...(typeof parsed.sid === 'string' ? { sid: parsed.sid } : {}) } : undefined;
    } catch {
      return undefined;
    }
  }

  private async failClosed(): Promise<void> {
    const removed = new Set<string>();
    for (const socket of this.ctx.getWebSockets()) this.retire(socket, 1011, 'Reconnect to continue.', removed);
    await this.schedule([]);
  }

  private async live(removed: Set<string>, exclude?: WebSocket): Promise<WebSocket[] | null> {
    const sockets = this.active(removed, exclude);
    const verdicts = new Map<string, Admission>();
    const keyOf = (account: HubAccount): string => JSON.stringify([account.id, account.githubId, account.revision, account.sid ?? null]);
    for (const socket of sockets) {
      const account = this.attachment(socket)?.account;
      if (account && !verdicts.has(keyOf(account))) verdicts.set(keyOf(account), await admit(this.env, account));
    }
    if ([...verdicts.values()].includes('unavailable')) {
      await this.failClosed();
      return null;
    }
    return sockets.filter((socket) => {
      const account = this.attachment(socket)?.account;
      if (!account || verdicts.get(keyOf(account)) === 'ok') return true;
      this.retire(socket, 1008, 'Sign in again.', removed);
      return false;
    });
  }

  private retire(socket: WebSocket, code: number, reason: string, removed: Set<string>): void {
    const profile = this.attachment(socket)?.profile;
    if (profile) removed.add(profile);
    socket.serializeAttachment(null);
    try { socket.close(code === 1005 || code === 1006 || code === 1015 ? 1000 : code, reason); }
    catch { return; }
  }

  private active(removed: Set<string>, exclude?: WebSocket): WebSocket[] {
    return this.ctx.getWebSockets().filter((socket) => {
      if (socket === exclude || socket.readyState !== WebSocket.OPEN) return false;
      const attachment = this.attachment(socket);
      if (!attachment || attachment.expires <= Date.now()) {
        this.retire(socket, 1008, 'Sign in again.', removed);
        return false;
      }
      if (attachment.profile) {
        const seen = (attachment.account ? attachment.seen : this.ctx.getWebSocketAutoResponseTimestamp(socket)?.getTime()) ?? attachment.connectedAt ?? 0;
        if (seen + 60_000 <= Date.now()) {
          this.retire(socket, 1008, 'Reconnect to continue.', removed);
          return false;
        }
      }
      return true;
    });
  }

  private publish(sockets: WebSocket[], change: 'snapshot' | 'joined' | 'activity', changed: Set<string>, removed: Set<string>): WebSocket[] {
    while (sockets.length) {
      const profiles = new Set(sockets.map((socket) => this.attachment(socket)?.profile).filter((profile) => profile !== undefined));
      const failed = new Set<WebSocket>();
      const nextRemoved = new Set<string>();
      for (const socket of sockets) {
        const profile = this.attachment(socket)?.profile;
        if (!profile) continue;
        const events: ('snapshot' | 'joined' | 'left' | 'activity')[] = [];
        if ([...removed].some((value) => value !== profile && !profiles.has(value))) events.push('left');
        if (change !== 'snapshot' && [...changed].some((value) => value !== profile)) events.push(change);
        if (events.length === 0) events.push('snapshot');
        try {
          for (const event of events) socket.send(JSON.stringify({ type: 'presence', peers: profiles.size - 1, change: event }));
        } catch {
          this.retire(socket, 1011, 'Reconnect to continue.', nextRemoved);
          failed.add(socket);
        }
      }
      if (failed.size === 0) return sockets;
      sockets = sockets.filter((socket) => !failed.has(socket));
      removed = nextRemoved;
      change = 'snapshot';
    }
    return sockets;
  }

  private async schedule(sockets: WebSocket[]): Promise<void> {
    const present = sockets.map((socket) => this.attachment(socket)).filter((value) => value?.profile || value?.account);
    if (present.length === 0) { await this.ctx.storage.deleteAlarm(); return; }
    const next = Math.min(Date.now() + 30_000, ...present.map((value) => value!.expires));
    const existing = await this.ctx.storage.getAlarm();
    await this.ctx.storage.setAlarm(existing !== null && existing > Date.now() ? Math.min(existing, next) : next);
  }

  override async alarm(): Promise<void> {
    if (await forgetDesktopGrant(this.ctx.storage)) return;
    const removed = new Set<string>();
    const sockets = await this.live(removed) ?? [];
    await this.schedule(this.publish(sockets, 'snapshot', new Set(), removed));
  }

  async ping(profile?: string, account?: HubAccount): Promise<Admission> {
    if (accountMode(this.env)) {
      const admission = account ? await admit(this.env, account) : 'revoked';
      if (admission === 'unavailable') await this.failClosed();
      if (admission !== 'ok') return admission;
    }
    const removed = new Set<string>();
    const sockets = await this.live(removed);
    if (sockets === null) return 'unavailable';
    for (const socket of sockets) {
      try { socket.send(JSON.stringify({ type: 'ping' })); }
      catch { this.retire(socket, 1011, 'Reconnect to continue.', removed); }
    }
    const active = this.active(removed);
    const hasProfile = profile && active.some((socket) => this.attachment(socket)?.profile === profile);
    const published = this.publish(active, hasProfile ? 'activity' : 'snapshot', new Set(hasProfile ? [profile] : []), removed);
    await this.schedule(published);
    return 'ok';
  }

  override async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const attachment = this.attachment(socket);
    if (attachment?.account) {
      const admission = await admit(this.env, attachment.account);
      if (admission !== 'ok') {
        await this.depart(socket, admission === 'revoked' ? 1008 : 1011, admission === 'revoked' ? 'Sign in again.' : 'Reconnect to continue.');
        return;
      }
      if (message === 'ping') {
        socket.serializeAttachment({ ...attachment, seen: Date.now() });
        socket.send('pong');
        return;
      }
    }
    await this.depart(socket, 1008, 'Only heartbeat messages are accepted.');
  }

  private async depart(socket: WebSocket, code: number, reason: string): Promise<void> {
    const attachment = this.attachment(socket);
    const removed = new Set<string>();
    this.retire(socket, code, reason, removed);
    if (!attachment) return;
    const sockets = this.publish(await this.live(removed, socket) ?? [], 'snapshot', new Set(), removed);
    await this.schedule(sockets);
  }

  override async webSocketClose(socket: WebSocket, code: number, reason: string): Promise<void> {
    await this.depart(socket, code, reason);
  }

  override async webSocketError(socket: WebSocket): Promise<void> {
    await this.depart(socket, 1011, 'Reconnect to continue.');
  }
}

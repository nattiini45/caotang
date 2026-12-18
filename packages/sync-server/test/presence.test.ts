import WebSocketClient from 'ws';
import { afterEach, expect, it } from 'vitest';
import { disposeWorkers, ORIGIN, signed, startWorker } from './worker-fixture.js';

const ONE = '00000000-0000-4000-8000-000000000001';
const TWO = '00000000-0000-4000-8000-000000000002';
const THREE = '00000000-0000-4000-8000-000000000003';

function cookie(id = 'github:101', expires = Date.now() + 60_000): string {
  return signed({ purpose: 'session', origin: ORIGIN, expires, identity: { id, login: 'reader-one' } });
}

const testHub = `
export class TestAccountHub extends AccountHub {
  async ageProfile(profile, sweep = true) {
    for (const socket of this.ctx.getWebSockets()) {
      const value = socket.deserializeAttachment();
      if (value?.profile === profile) socket.serializeAttachment({ ...value, connectedAt: Date.now() - 60_001 });
    }
    if (sweep) await this.alarm();
  }
  failProfile(profile) {
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function(message) {
      if (this.deserializeAttachment()?.profile === profile) throw new Error('Synthetic send failure');
      return send.call(this, message);
    };
  }
  async nextAlarm() { return this.ctx.storage.getAlarm(); }
}
`;

type PresenceEvent = { type: string; peers: number; change: string };
const clients: WebSocketClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.terminate();
  await disposeWorkers();
});

async function harness() {
  const h = await startWorker({
    allowlist: 'reader-one', hub: testHub,
    outbound: () => { throw new Error('Presence tests never contact a provider.'); },
  });
  const connect = async (profile?: string, session = cookie()) => {
    const client = await h.connect(session, profile);
    clients.push(client.socket);
    const events = (): PresenceEvent[] => client.messages.filter((text) => text.startsWith('{'))
      .map((text) => JSON.parse(text) as PresenceEvent).filter((event) => event.type === 'presence');
    if (profile) await expect.poll(() => events().length).toBeGreaterThan(0);
    return { socket: client.socket, messages: client.messages, get events() { return events(); }, get closeCode() { return client.closeCode; } };
  };
  const namespace = await h.instance.getDurableObjectNamespace('ACCOUNT_HUBS');
  const hub = namespace.get(namespace.idFromName('github:101')) as unknown as { ageProfile(profile: string, sweep?: boolean): Promise<void>; failProfile(profile: string): Promise<void>; nextAlarm(): Promise<number | null> };
  return {
    dispatch: h.dispatch, connect, hub,
    ping: (profile?: string) => h.call(cookie(), `/v1/live/ping${profile ? `?presence=${profile}` : ''}`, { method: 'POST' }),
  };
}

it('counts other profiles, deduplicates tabs and isolates accounts without disclosing identifiers', async () => {
  const h = await harness();
  const first = await h.connect(ONE);
  expect(first.events).toEqual([{ type: 'presence', peers: 0, change: 'snapshot' }]);
  const duplicate = await h.connect(ONE);
  expect(duplicate.events.at(-1)?.peers).toBe(0);
  expect(first.events.some((event) => event.change === 'joined')).toBe(false);
  const otherAccount = await h.connect(THREE, cookie('github:202'));
  const second = await h.connect(TWO);
  await expect.poll(() => first.events.at(-1)).toEqual({ type: 'presence', peers: 1, change: 'joined' });
  expect(second.events.at(-1)).toEqual({ type: 'presence', peers: 1, change: 'snapshot' });
  first.socket.close();
  await expect.poll(() => first.socket.readyState).toBe(WebSocketClient.CLOSED);
  expect(second.events.some((event) => event.change === 'left')).toBe(false);
  duplicate.socket.close();
  await expect.poll(() => second.events.at(-1)).toEqual({ type: 'presence', peers: 0, change: 'left' });
  expect(otherAccount.events).toEqual([{ type: 'presence', peers: 0, change: 'snapshot' }]);
  for (const text of [...first.messages, ...second.messages]) {
    expect(text).not.toContain(ONE);
    expect(text).not.toContain(TWO);
    expect(text).not.toContain('github:');
  }
});

it('keeps legacy pings exact and announces only another live profile’s explicit activity', async () => {
  const h = await harness();
  const legacy = await h.connect();
  const first = await h.connect(ONE);
  const duplicate = await h.connect(ONE);
  const second = await h.connect(TWO);
  expect(legacy.messages).toEqual([]);
  expect((await h.ping(ONE)).status).toBe(204);
  await expect.poll(() => second.events.at(-1)?.change).toBe('activity');
  expect(first.events.some((event) => event.change === 'activity')).toBe(false);
  expect(duplicate.events.some((event) => event.change === 'activity')).toBe(false);
  expect(legacy.messages).toEqual(['{"type":"ping"}']);
  const activities = second.events.filter((event) => event.change === 'activity').length;
  await h.ping();
  await h.ping(THREE);
  await expect.poll(() => legacy.messages.length).toBe(3);
  expect(second.events.filter((event) => event.change === 'activity')).toHaveLength(activities);
  first.socket.send('ping');
  await expect.poll(() => first.messages).toContain('pong');
});

it('uses persisted attachments and automatic heartbeat timestamps for lease expiry, then stops the alarm', async () => {
  const h = await harness();
  const first = await h.connect(ONE);
  const second = await h.connect(TWO);
  expect(await h.hub.nextAlarm()).not.toBeNull();
  second.socket.send('ping');
  await expect.poll(() => second.messages).toContain('pong');
  await h.hub.ageProfile(TWO);
  expect(second.socket.readyState).toBe(WebSocketClient.OPEN);
  await h.hub.ageProfile(ONE);
  await expect.poll(() => first.socket.readyState).toBe(WebSocketClient.CLOSED);
  expect(first.closeCode).toBe(1008);
  await expect.poll(() => second.events.at(-1)).toEqual({ type: 'presence', peers: 0, change: 'left' });
  second.socket.send('unexpected');
  await expect.poll(() => second.socket.readyState).toBe(WebSocketClient.CLOSED);
  await expect.poll(() => h.hub.nextAlarm()).toBeNull();
});

it('expires presence at the actual session deadline without waiting for another notification', async () => {
  const h = await harness();
  const short = await h.connect(ONE, cookie('github:101', Date.now() + 1500));
  const second = await h.connect(TWO);
  await expect.poll(() => short.socket.readyState, { timeout: 5000 }).toBe(WebSocketClient.CLOSED);
  expect(short.closeCode).toBe(1008);
  await expect.poll(() => second.events.at(-1)).toEqual({ type: 'presence', peers: 0, change: 'left' });
});

it('announces lease cleanup during a ping and a join, rather than losing the departure in a snapshot', async () => {
  const h = await harness();
  await h.connect(ONE);
  const second = await h.connect(TWO);
  await h.hub.ageProfile(ONE, false);
  await h.ping(TWO);
  await expect.poll(() => second.events.at(-1)).toEqual({ type: 'presence', peers: 0, change: 'left' });
  await h.connect(ONE);
  const before = second.events.length;
  await h.hub.ageProfile(ONE, false);
  await h.connect(THREE);
  await expect.poll(() => second.events.slice(before)).toEqual([
    { type: 'presence', peers: 1, change: 'left' },
    { type: 'presence', peers: 1, change: 'joined' },
  ]);
});

it('republishes corrected counts and a departure if a presence send fails mid-broadcast', async () => {
  const h = await harness();
  await h.connect(ONE);
  const second = await h.connect(TWO);
  await h.hub.failProfile(ONE);
  const third = await h.connect(THREE);
  await expect.poll(() => second.events.at(-1)).toEqual({ type: 'presence', peers: 1, change: 'left' });
  await expect.poll(() => third.events.at(-1)).toEqual({ type: 'presence', peers: 1, change: 'left' });
  await h.ping(TWO);
  await expect.poll(() => third.events.at(-1)).toEqual({ type: 'presence', peers: 1, change: 'activity' });
});

it('rejects malformed and repeated presence labels behind the usual authentication and origin guards', async () => {
  const h = await harness();
  for (const query of ['presence=', 'presence=not-a-uuid', `presence=${ONE}&presence=${TWO}`]) {
    for (const [path, method] of [['live', 'GET'], ['live/ping', 'POST']]) {
      const response = await h.dispatch(`/v1/${path}?${query}`, { method, headers: { Cookie: cookie(), Origin: ORIGIN, ...(method === 'GET' ? { Upgrade: 'websocket' } : {}) } });
      expect(response.status).toBe(400);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
    }
  }
  expect((await h.dispatch(`/v1/live?presence=${ONE}`, { headers: { Origin: ORIGIN, Upgrade: 'websocket' } })).status).toBe(401);
  expect((await h.dispatch(`/v1/live?presence=${ONE}`, { headers: { Cookie: cookie(), Origin: 'https://other.example.invalid', Upgrade: 'websocket' } })).status).toBe(403);
});

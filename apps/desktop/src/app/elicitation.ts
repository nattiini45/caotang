/**
 * The bridge between a server's mid-call question and the writer's answer — [extensibility.md](../../../docs/architecture/extensibility.md).
 *
 * The MCP client's `elicit` callback lands here: the store holds the ask as a card the agent panel renders, and the
 * promise the wire is waiting on settles when the writer presses Accept, Decline or Cancel — or when the call's own
 * signal aborts (the writer's Stop, a run limit), which answers `cancel` so the server is told the round ended rather
 * than left waiting. Nothing else may settle it: an elicitation is never auto-answered, whatever the permission mode
 * or the rules say.
 *
 * Asks queue. Two servers may ask at once, but the writer answers one card at a time, in the order they arrived.
 */

import type { ElicitationAnswer, ElicitationAsk } from '@caotang/mcp-client';

interface Entry {
  readonly ask: ElicitationAsk;
  readonly resolve: (answer: ElicitationAnswer) => void;
  settled: boolean;
}

export class ElicitationStore {
  private current: Entry | undefined;
  private readonly waiting: Entry[] = [];
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private serial = 0;

  /** The ask the card shows, if one is open. */
  snapshot(): ElicitationAsk | undefined {
    return this.current?.ask;
  }

  /** The store's version, for `useSyncExternalStore`. */
  getVersion(): number {
    return this.version;
  }

  /**
   * A number that changes every time a new ask opens. The card is keyed on it, so a queued question never inherits the
   * last form's filled-in values — what the writer typed for one server never reaches another.
   */
  getSerial(): number {
    return this.serial;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** The client's callback. The promise settles only on the writer's choice or the signal's abort. */
  ask(ask: ElicitationAsk, signal: AbortSignal): Promise<ElicitationAnswer> {
    return new Promise((resolve) => {
      const entry: Entry = { ask, resolve, settled: false };
      if (signal.aborted) {
        resolve({ action: 'cancel' });
        return;
      }
      signal.addEventListener('abort', () => this.settle(entry, { action: 'cancel' }), { once: true });
      this.waiting.push(entry);
      this.pump();
    });
  }

  /** The card's buttons. A second click is ignored: the round is already settled. */
  answer(answer: ElicitationAnswer): void {
    if (this.current === undefined) return;
    this.settle(this.current, answer);
  }

  private settle(entry: Entry, answer: ElicitationAnswer): void {
    if (entry.settled) return;
    entry.settled = true;
    const index = this.waiting.indexOf(entry);
    if (index >= 0) this.waiting.splice(index, 1);
    if (this.current === entry) this.current = undefined;
    entry.resolve(answer);
    this.pump();
  }

  /** Opens the next queued ask, if the slot is free. */
  private pump(): void {
    while (this.current === undefined && this.waiting.length > 0) {
      const next = this.waiting[0];
      if (next === undefined) break;
      if (next.settled) {
        this.waiting.shift();
        continue;
      }
      this.current = next;
      this.serial += 1;
    }
    this.publish();
  }

  private publish(): void {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }
}

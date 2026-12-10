/**
 * One agent session on the fixture project, the way most loop tests build one: the agent's ports on a real harness, the mock
 * gateway answering the given scripts, the context assembled over the same state, every event kept, and every card the session
 * asks about kept and answered from a queue of decisions (approved once the queue is empty).
 */

import type { Gateway } from '@caotang/gateway';
import type { MockScript } from '@caotang/gateway/mock';
import type { ProjectState } from '@caotang/store';

import {
  createAgentPorts,
  createAgentSession,
  createContextPort,
  createHarness,
  type AgentEvent,
  type AgentSession,
  type AgentSessionOptions,
  type ContextPort,
  type Decision,
  type Harness,
  type PendingCard,
} from '../../src/index.js';
import { clock, makeState } from '../fixtures.js';
import { mockGateway } from './gateway.js';

export interface SessionFixtureOptions {
  /** The mock's scripts, when `gateway` is not given. */
  readonly scripts?: readonly MockScript[];
  readonly gateway?: Gateway;
  /** Default: a fresh `makeState()`. */
  readonly state?: ProjectState;
  /** Default: `createHarness` over `state` with the agent's ports and the fixture clock. */
  readonly harness?: Harness;
  /** Default: `createContextPort({ state })`. `false` leaves the session's own port, which reads the gateway's limits. */
  readonly context?: ContextPort | false;
  /** The answers to the cards the session asks about, in order; a card past the queue is approved. */
  readonly decisions?: readonly Decision[];
  /** Answers every card instead of the queue. */
  readonly decide?: (card: PendingCard) => Decision | Promise<Decision>;
  /** Everything else the session takes. */
  readonly session?: Partial<AgentSessionOptions>;
}

export interface SessionFixture {
  readonly session: AgentSession;
  readonly state: ProjectState;
  readonly harness: Harness;
  readonly gateway: Gateway;
  readonly events: AgentEvent[];
  /** The cards the session asked about, in order. */
  readonly asked: PendingCard[];
}

export async function sessionFixture(options: SessionFixtureOptions = {}): Promise<SessionFixture> {
  const state = options.state ?? options.harness?.state ?? makeState();
  const harness = options.harness ?? createHarness({ state, ports: createAgentPorts(), clock: clock.now });
  const gateway = options.gateway ?? (await mockGateway(options.scripts ?? []));
  const context = options.context ?? createContextPort({ state });
  const events: AgentEvent[] = [];
  const asked: PendingCard[] = [];
  const queue = [...(options.decisions ?? [])];
  const session = createAgentSession({
    harness,
    gateway,
    ...(context === false ? {} : { context }),
    decide: async (card) => {
      asked.push(card);
      return options.decide === undefined ? (queue.shift() ?? { action: 'approve' }) : options.decide(card);
    },
    emit: (event) => events.push(event),
    ...options.session,
  });
  return { session, state, harness, gateway, events, asked };
}

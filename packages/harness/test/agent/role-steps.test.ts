/**
 * A step routes on its own (provider-gateway §2, agent-harness §6): the planner of a turn is the plan step and a scene draft is the
 * draft step, so a writer who names a destination for drafts sends the draft there while the planning stays on the role's own. The
 * draft is also assembled for the model that will write it — its context is the step's window, not the role's — and the wire carries
 * the step's model, so a draft profile with a small window gets a brief that fits it rather than a cut-off one.
 */

import { describe, expect, it } from 'vitest';
import type { Gateway, NewProfile, ProfileView, RoleTarget } from '@caotang/gateway';
import { createManualClock } from '@caotang/gateway';

import { createMockProvider } from '@caotang/gateway/mock';

import {
  createAgentPorts,
  createBudgetMeter,
  createContextPort,
  createHarness,
  createProductHarness,
  type AgentSession,
  type ContextPort,
  type ContextRequest,
  type ModelHook,
} from '../../src/index.js';
import { clock, makeState } from '../fixtures.js';
import { endpointGateway, endpointProfile, NO_RETRY, type SentRequest } from './gateway.js';
import { limited, textReply } from './http.js';
import { prose, steps, transcript } from './scripts.js';
import { sessionFixture } from './session.js';

const DRAFT_TEXT = 'Rain came sideways off the sea.';
const INTENT = 'Open The Friend.';

const reply = (content: string, promptTokens: number, completionTokens: number) => (): Response => textReply(content, { promptTokens, completionTokens });

/** A planner reply that plans one step. */
const planning = (tool: string, params: object, promptTokens = 30) => reply(JSON.stringify({ steps: [{ tool, params, expect: 'drafted' }] }), promptTokens, 6);

/** A planner reply that plans several steps in one turn. */
const planningAll = (steps: readonly object[], promptTokens = 30) => reply(JSON.stringify({ steps }), promptTokens, 6);

/** The prose a draft answers with: the draft call reads raw text, since the draft is the text. */
const drafted = (text: string, promptTokens = 40) => reply(text, promptTokens, 8);

const endpoint = (name: string, host: string, maxOutputTokens: number): NewProfile =>
  endpointProfile(name, host, { defaultModel: `${name.toLowerCase()}-model`, maxOutputTokens, pricePer1k: { prompt: 0.01, completion: 0.01 } });

/** The gateway with the planner on the JSON envelope rather than native calls. */
const jsonPlanner = (base: Gateway): Gateway => ({ ...base, modelCaps: (...args: Parameters<typeof base.modelCaps>) => ({ ...base.modelCaps(...args), tools: false }) });

interface Route {
  readonly gateway: Gateway;
  readonly chat: ProfileView;
  readonly drafts: ProfileView;
  readonly spare: ProfileView;
  /** Every request body that reached a profile, in order, with the host it went to. */
  readonly calls: readonly SentRequest[];
  /** The limits each context assembly named for the destination it was assembled for, in order. */
  readonly built: { tool: string; limits: ContextRequest['limits'] | undefined }[];
  readonly session: AgentSession;
}

/**
 * A gateway whose chat role is `chat`, with a `drafts` destination named for the draft step only, over two endpoint profiles. The
 * resolver follows the app's rule: a step the role names a destination for resolves it, every other step resolves the role's own.
 */
async function routed(replies: (() => Response)[], windows: { readonly chat: number; readonly drafts: number }, options: { readonly follow?: boolean; readonly pinPlan?: boolean } = {}): Promise<Route> {
  // `pinPlan` routes the plan step to the drafts profile — what the app then pins a session to — and leaves every other step on
  // the role's own destination; the default routes the draft step and leaves planning on the role's.
  const toDrafts = (step: string | undefined): boolean => (options.pinPlan === true ? step === 'plan' : options.follow !== true && step === 'draft');
  const { gateway: base, views, calls } = await endpointGateway({
    profiles: [endpoint('Chat', 'a.example', 4_096), endpoint('Drafts', 'b.example', 2_048), endpoint('Spare', 'c.example', 4_096)],
    replies,
    otherwise: drafted('Answered.'),
    retry: NO_RETRY,
    roles: (views) => {
      const [chatView, draftsView, spareView] = views as readonly [ProfileView, ProfileView, ProfileView];
      const stepTarget: RoleTarget = { profileId: draftsView.id, model: draftsView.defaultModel };
      const ownTarget: RoleTarget = { profileId: chatView.id, model: chatView.defaultModel };
      return {
        resolve: (role, step) => {
          if (role !== 'chat') return undefined;
          return { ...(toDrafts(step) ? stepTarget : ownTarget), fallbacks: [{ profileId: spareView.id, model: spareView.defaultModel }] };
        },
        allowed: (role) => (role === 'chat' ? [chatView.id, draftsView.id, spareView.id] : []),
      };
    },
  });
  const [chatView, draftsView, spareView] = views as readonly [ProfileView, ProfileView, ProfileView];
  // The planner answers in the JSON envelope rather than native calls: which wire brought the step does not change its route, and the
  // envelope is what makes the scripted plan below the whole answer.
  const gateway: Gateway = {
    ...jsonPlanner(base),
    modelLimits: (...args: Parameters<typeof base.modelLimits>) => {
      // The window follows the destination the request is for: a pin may name one, and otherwise the step's route decides it.
      const destination = args[0] ?? (toDrafts(args[3]?.step) ? draftsView.id : chatView.id);
      return { ...base.modelLimits(...args), contextWindow: destination === draftsView.id ? windows.drafts : windows.chat };
    },
  };
  const built: { tool: string; limits: ContextRequest['limits'] | undefined }[] = [];
  const inner = createContextPort({ state: makeState() });
  const context: ContextPort = {
    ...inner,
    assemble: (request: ContextRequest) => {
      built.push({ tool: request.task.tool, limits: request.limits });
      return inner.assemble(request);
    },
  };
  const { session } = await sessionFixture({
    harness: createHarness({ state: makeState(), ports: createAgentPorts(), clock: clock.now }),
    gateway,
    context,
    session: {
      meter: createBudgetMeter({}, { clock: createManualClock(1_000_000) }),
      role: 'chat',
      // What the app does: a session pins the destination its planning runs on.
      ...(options.pinPlan === true ? { profileId: draftsView.id, model: draftsView.defaultModel } : {}),
      sessionId: 'role-steps',
    },
  });
  return { gateway, chat: chatView, drafts: draftsView, spare: spareView, calls, built, session };
}

const hostsOf = (route: Route): string[] => route.calls.map((call) => call.host);

const MODELS = (route: Route): unknown[] => route.calls.map((call) => call.body['model']);

describe('a step routes on its own (provider-gateway §2)', () => {
  it('sends the planner to the chat role’s own destination and the draft to the step’s, on the step’s model', async () => {
    // The writer named a drafts destination and left planning on the role. One turn, two calls: the plan is the plan step, and the
    // draft it plans is the draft step, so the second call must leave for the profiles the writer authorised for it — with the model
    // it named, not the role's.
    const route = await routed(
      [planning('scene.draft', { doc: 'The Friend', instruction: 'Open it.', mode: 'draft' }), drafted(DRAFT_TEXT)],
      { chat: 200_000, drafts: 16_000 },
    );

    const report = await route.session.submit('Open The Friend.');
    expect(report.status).toBe('applied');
    expect(hostsOf(route)).toEqual(['a.example', 'b.example']);
    expect(MODELS(route)).toEqual(['chat-model', 'drafts-model']);
  });

  it('assembles the draft for the step’s destination, so the brief carries the window of the model that writes it', async () => {
    // The draft is a request the drafts profile will be sent, so its context is assembled and fitted to that profile's window rather
    // than the chat role's much larger one. The assembly names the destination's limits, and the panel's meter describes the same
    // window, so the writer sees what the draft call was actually held to.
    const route = await routed(
      [planning('scene.draft', { doc: 'The Friend', instruction: 'Open it.', mode: 'draft' }), drafted(DRAFT_TEXT)],
      { chat: 200_000, drafts: 16_000 },
    );

    const report = await route.session.submit('Open The Friend.');
    expect(report.status).toBe('applied');
    // Only the draft assembles with a destination of its own; the plan's assembly stays the port's config.
    expect(route.built.filter((row) => row.tool === 'scene.draft').map((row) => row.limits?.contextWindow)).toEqual([16_000]);
  });

  it('assembles a left-alone step for the destination it is actually sent to, not the session pin’s', async () => {
    // The app pins a session to the plan step's destination, so with Planning routed and Drafts left on Follow the pin names the
    // planning profile while the draft resolves the role's own. The draft is assembled and sent for the same destination — the role's —
    // or it would be fitted to a window it never reaches.
    const route = await routed(
      [planning('scene.draft', { doc: 'The Friend', instruction: 'Open it.', mode: 'draft' }), drafted(DRAFT_TEXT)],
      { chat: 200_000, drafts: 16_000 },
      { pinPlan: true },
    );

    const report = await route.session.submit('Open The Friend.');
    expect(report.status).toBe('applied');
    expect(hostsOf(route)).toEqual(['b.example', 'a.example']);
    // The draft's own assembly names the chat role's window, which is the destination it reached.
    expect(route.built.filter((row) => row.tool === 'scene.draft').map((row) => row.limits?.contextWindow)).toEqual([200_000]);
  });

  it('remembers a step that moved, so the rest of that step’s turn follows it', async () => {
    // A plan with two drafts: the first is rate-limited on the drafts profile and answered by its fallback, so the second draft
    // must start there — that step's route has already moved once in this turn, and the failed destination is not tried again.
    // The memory is the step's, so it never becomes a destination another step's route did not name.
    const route = await routed(
      [
        planningAll([
          { tool: 'scene.draft', params: { doc: 'The Friend', instruction: 'Open it.', mode: 'draft' }, expect: 'opened' },
          { tool: 'scene.draft', params: { doc: 'The Storm', instruction: 'Carry on.', mode: 'continue' }, expect: 'carried on' },
        ]),
        limited,
        drafted(DRAFT_TEXT),
        drafted('The lamp failed again.'),
      ],
      { chat: 200_000, drafts: 16_000 },
    );

    const report = await route.session.submit('Open two scenes.');
    expect(report.status).toBe('applied');
    expect(hostsOf(route)).toEqual(['a.example', 'b.example', 'c.example', 'c.example']);
    expect(MODELS(route)).toEqual(['chat-model', 'drafts-model', 'spare-model', 'spare-model']);
  });

  it('keeps a demo turn on its own provider, whatever the writer routed', async () => {
    // The demo runs on the built-in mock and promises nothing leaves the browser. A session pinned there is not a role derivation, so
    // a step route must not move it: with planning and drafts both routed to real endpoints, the demo's turn still sends nothing out.
    const mock = createMockProvider({
      scripts: [
        transcript(INTENT, [steps({ tool: 'scene.draft', params: { doc: 'The Friend', instruction: 'Open it.', mode: 'draft' }, expect: 'drafted' })]),
        prose('Brief: Open it.', DRAFT_TEXT),
      ],
    });
    const route = (chatView: ProfileView, draftsView: ProfileView) => (role: string, step?: string) =>
      role === 'chat' ? (step === 'plan' ? { profileId: chatView.id, model: chatView.defaultModel } : { profileId: draftsView.id, model: draftsView.defaultModel }) : undefined;
    const { gateway: base, views, fetch } = await endpointGateway({
      profiles: [endpoint('Chat', 'a.example', 4_096), endpoint('Drafts', 'b.example', 2_048), { name: 'Demo', kind: 'mock' }],
      mock,
      retry: NO_RETRY,
      roles: (views) => {
        const [chatView, draftsView] = views as readonly [ProfileView, ProfileView];
        return { resolve: route(chatView, draftsView), allowed: () => [chatView.id, draftsView.id] };
      },
    });
    const [chatView, draftsView, demoView] = views as readonly [ProfileView, ProfileView, ProfileView];
    const gateway: Gateway = { ...jsonPlanner(base), resolveRoleRoute: route(chatView, draftsView) };
    const { session } = await sessionFixture({ gateway, session: { role: 'chat', profileId: demoView.id, model: 'mock/echo-1', sessionId: 'role-steps-demo' } });

    const report = await session.submit(INTENT);
    expect(report.status).toBe('applied');
    expect(fetch).not.toHaveBeenCalled();
    expect(report.steps[0]?.status).toBe('done');
  });

  it('leaves a model hook on the destination its consent named, even when encoding work is routed elsewhere', async () => {
    // A hook's consent names one profile and its request carries that as an approved route. Routing the utility step must not reach
    // it: the request a hook makes names its own destination, so no step is stamped on it and the approval still matches.
    // The planner answers in the JSON envelope, then the hook asks for a verdict.
    const { gateway: base, views, calls } = await endpointGateway({
      profiles: [endpoint('Chat', 'a.example', 4_096), endpoint('Hook', 'b.example', 4_096), endpoint('Encoding', 'c.example', 4_096)],
      replies: [reply(JSON.stringify({ reply: 'Done.' }), 30, 4), reply('{"decision":"allow","reason":""}', 20, 4)],
      retry: NO_RETRY,
      roles: (views) => {
        const [chatView, hookView, utilityView] = views as readonly [ProfileView, ProfileView, ProfileView];
        return {
          resolve: (role, step) => {
            if (role === 'chat') return { profileId: chatView.id, model: chatView.defaultModel };
            if (role !== 'background') return undefined;
            const target = step === 'utility' ? utilityView : hookView;
            return { profileId: target.id, model: target.defaultModel };
          },
          allowed: () => [chatView.id, hookView.id, utilityView.id],
        };
      },
    });
    const hookView = views[1] as ProfileView;
    const hook: ModelHook = { id: 'end', name: 'Follow-up check', enabled: true, event: 'turn.end', tool: '', prompt: 'Check whether to continue.', failClosed: false };
    const { session } = await sessionFixture({
      harness: createProductHarness({ state: makeState(), ports: 'agent', modelHooks: () => [hook] }),
      gateway: jsonPlanner(base),
      session: { modelHookRoute: () => ({ profileId: hookView.id, model: hookView.defaultModel }), role: 'chat', sessionId: 'role-steps-hook' },
    });

    const report = await session.submit('Say hello.');
    // The hook ran and allowed: planning at the chat role's destination, the hook at the one its consent named, never the utility step's.
    expect(report).toMatchObject({ status: 'replied', text: 'Done.' });
    expect(calls.map((call) => call.host)).toEqual(['a.example', 'b.example']);
  });

  it('follows the role for a step the role names nothing for, so a writer who named no steps sees one destination', async () => {
    // The same plan, with the step override withdrawn: the draft step resolves the chat role's own destination, so both calls leave
    // for it, at its model. A step row is a choice, never a second route the writer did not ask for.
    const route = await routed(
      [planning('scene.draft', { doc: 'The Friend', instruction: 'Open it.', mode: 'draft' }), drafted(DRAFT_TEXT)],
      { chat: 200_000, drafts: 16_000 },
      { follow: true },
    );

    const report = await route.session.submit('Open The Friend.');
    expect(report.status).toBe('applied');
    expect(hostsOf(route)).toEqual(['a.example', 'a.example']);
    expect(MODELS(route)).toEqual(['chat-model', 'chat-model']);
  });
});

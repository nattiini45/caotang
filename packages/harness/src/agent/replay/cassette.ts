/**
 * A recording answered as a cassette — agent-harness §8.1: `cassetteScripts` turns a turn's recorded replies into one
 * mock script that answers the turn's requests in the order they were made, comparing each request's messages with the
 * recorded ones and naming the first differing message and character when a prompt moved. Tool definitions are not
 * compared, and an untrusted envelope's id is masked on both sides because it is a digest of the turn id.
 *
 * `cassetteGateway` is the mock gateway the replies answer through, and `recordedNative` says which wire the recording
 * spoke; `replay/engine.ts` runs a cassette replay with them and finds its misses in the replay's own trace.
 * `replay.ts` re-exports `cassetteScripts`.
 */

import {
  createGateway,
  createKeyStore,
  createManualClock,
  createMemoryVaultPort,
  createProfileStore,
  textOf,
  type ChatMessage,
  type ChatRequest,
  type Gateway,
} from '@caotang/gateway';
import { createMockProvider, type MockResponse, type MockScript } from '@caotang/gateway/mock';

import { canonicalJson } from '../../util.js';
import type { PendingCard } from '../events.js';
import type { ModelResponseRecord } from '../trace.js';
import { plain, recordedCalls } from './recording.js';
import type { RecordedCall, ReplaySource } from './types.js';

export function sameTools(recorded: readonly string[], card: PendingCard): boolean {
  const now = card.card.steps.map((step) => step.tool).sort();
  const then = [...recorded].sort();
  return now.length === then.length && now.every((tool, index) => tool === then[index]);
}

/** A recorded reply, as the mock provider answers it. */
function mockResponseOf(response: ModelResponseRecord): MockResponse {
  return {
    content: typeof response.content === 'string' ? response.content : '',
    ...(response.toolCalls === undefined
      ? {}
      : {
          toolCalls: response.toolCalls.map((call) => ({
            id: call.id,
            name: call.name,
            argumentsJson: typeof call.argumentsJson === 'string' ? call.argumentsJson : '{}',
          })),
        }),
    ...(response['gen_ai.response.finish_reasons'][0] === undefined
      ? {}
      : { finishReason: response['gen_ai.response.finish_reasons'][0] }),
    ...(response.error === undefined
      ? {}
      : { error: { kind: response.error.kind as MockResponse['error'] extends { kind: infer K } ? K : never, message: plain(response.error.message, 'A model error') } }),
  };
}

/**
 * The recording's replies as mock scripts: the turn's requests answered in the order they were made (§8.1). A request whose
 * messages differ from the recorded one ends the turn with the first difference named, so a prompt change shows up as a diff and
 * not as a wrong answer. Tool definitions are not compared: a trace names the tools it declared and not their descriptions.
 */
export function cassetteScripts(source: ReplaySource, turnId: string): MockScript[] {
  const calls = recordedCalls(source, turnId);
  let at = 0;
  const script: MockScript = {
    match: () => true,
    respond: (request: ChatRequest): MockResponse => {
      const call = calls[at];
      at += 1;
      if (call?.response === undefined) {
        return {
          content: '',
          error: { kind: 'protocol', message: `The turn made request ${at}, and the recording holds ${calls.length}.` },
        };
      }
      const difference = firstDifference(call.messages, request.messages);
      if (difference !== undefined) {
        return { content: '', error: { kind: 'protocol', message: `Request ${at} differs from the recorded one: ${difference}.` } };
      }
      return mockResponseOf(call.response);
    },
  };
  return [script];
}

/**
 * The mock gateway a cassette answers through: one in-memory profile and the recording's scripts. Built here rather than borrowed from
 * `cassette.ts`, whose request key hashes with `node:crypto`: the app loads this module through the harness's index, and a Node-only
 * import anywhere on that path stops the browser build (the replay engine itself is tree-shaken out, but only a module the bundler can
 * read is).
 */
export async function cassetteGateway(scripts: readonly MockScript[], tools: boolean): Promise<Gateway> {
  const clock = createManualClock(0);
  const keys = createKeyStore(createMemoryVaultPort());
  const profiles = createProfileStore({ keys });
  await profiles.create({ name: 'Cassette', kind: 'mock', isActive: true });
  // The recorded wire is the mock's capability too: a trace from a real provider is a native-tools recording, and the harness picks
  // its wire — and so its planner system text — from the capability row. Answering a native recording on the JSON wire would report a
  // prompt change nobody made.
  return createGateway({ profiles, keys, clock, mock: createMockProvider({ scripts: [...scripts], capsTools: tools }) });
}

/** Whether a recording was made on the native-tools wire, which is the one that declares tools on a request (agent-harness §2). */
export function recordedNative(calls: readonly RecordedCall[]): boolean {
  return calls.some((call) => (call.request.tools?.length ?? 0) > 0);
}

/** Where two texts first differ, as a sentence that quotes both sides, so a prompt change reads as the words that moved. */
function textDiff(recorded: string, sent: string): string {
  let at = 0;
  while (at < recorded.length && at < sent.length && recorded[at] === sent[at]) at += 1;
  const around = (text: string): string => JSON.stringify(text.slice(Math.max(0, at - 24), at + 24));
  return `at character ${at}: recorded ${around(recorded)}, sent now ${around(sent)}`;
}

/**
 * The text with every untrusted envelope's id masked. The id is a digest of the turn id (context `nonceFor`), and a replay is a turn
 * of its own, so two ids always differ without any prompt having changed: the comparison reads every other word, and the mask keeps
 * each side's length so a reported offset still lands where it did.
 */
const ENVELOPE_ID = /(<<\\?\/?untrusted\b[^\n]*?)\sid="([A-Za-z0-9]*)"/g;
function withoutEnvelopeIds(text: string): string {
  return text.replace(ENVELOPE_ID, (_marker, lead: string, id: string) => `${lead} id="${'*'.repeat(id.length)}"`);
}

/** Where two requests' messages first differ, as a sentence naming the message and what changed. */
function firstDifference(recorded: readonly ChatMessage[], sent: readonly ChatMessage[]): string | undefined {
  const count = Math.max(recorded.length, sent.length);
  for (let index = 0; index < count; index += 1) {
    const was = recorded[index];
    const now = sent[index];
    if (was === undefined) return `message ${index + 1} (${now?.role}) is new`;
    if (now === undefined) return `message ${index + 1} (${was.role}) is gone`;
    if (was.role !== now.role) return `message ${index + 1} was a ${was.role} message and is now a ${now.role} message`;
    const before = withoutEnvelopeIds(textOf(was.content));
    const after = withoutEnvelopeIds(textOf(now.content));
    if (before !== after) return `message ${index + 1} (${now.role}) changed ${textDiff(before, after)}`;
    if (canonicalJson(was.toolCalls ?? []) !== canonicalJson(now.toolCalls ?? [])) return `the tool calls of message ${index + 1} changed`;
  }
  return undefined;
}

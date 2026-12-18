/**
 * Matching a run against what a scenario expects — agent-harness §9: `matchCards` and `matchTrace` compare the cards
 * and calls a turn made with the scenario's expectation under `strict` (same items, same order) or `unordered` (same
 * items, any order, each matched once), `matchRequests` finds each expected model request in order, and a call's
 * params are checked as a subset.
 *
 * `eval/expect.ts` calls these from `checkRun`; `eval.ts` re-exports the two public matchers.
 */

import { textOf, type ChatRequest } from '@caotang/gateway';

import type { CardRecord, TraceEntry } from '../events.js';
import type { CallExpect, CardExpect, Matcher, RequestExpect } from './scenario.js';

/** A card item matches when its kind, decision and tools agree. Tools are compared as a multiset when unordered. */
function cardMatches(expected: CardExpect, actual: CardRecord, matcher: Matcher): boolean {
  if (expected.kind !== actual.kind || expected.decision !== actual.decision) return false;
  if (matcher === 'strict') return expected.tools.length === actual.tools.length && expected.tools.every((tool, index) => tool === actual.tools[index]);
  return [...expected.tools].sort().join('\u0000') === [...actual.tools].sort().join('\u0000');
}

/** A call item matches when its tool and outcome agree, and the params it names are a subset of the call's. */
function callMatches(expected: CallExpect, actual: TraceEntry): boolean {
  if (expected.tool !== actual.tool || expected.outcome !== actual.outcome) return false;
  if (expected.agentPath !== undefined && expected.agentPath !== (actual.agentPath ?? null)) return false;
  for (const [key, value] of Object.entries(expected.params ?? {})) {
    if (JSON.stringify(actual.params[key]) !== JSON.stringify(value)) return false;
  }
  return true;
}

/** Strict: the same items in the same order. Unordered: the same items in any order, each matched once. */
function matchList<E, A>(expected: readonly E[], actual: readonly A[], matches: (e: E, a: A) => boolean, matcher: Matcher, describe: (e: E) => string): string[] {
  if (matcher === 'strict') {
    const failures: string[] = [];
    if (expected.length !== actual.length) failures.push(`expected ${expected.length} items, got ${actual.length}`);
    for (const [index, item] of expected.entries()) {
      if (index < actual.length && !matches(item, actual[index] as A)) failures.push(`item ${index + 1}: expected ${describe(item)}`);
    }
    return failures;
  }
  const failures: string[] = [];
  if (expected.length !== actual.length) failures.push(`expected ${expected.length} items, got ${actual.length}`);
  const used = new Set<number>();
  for (const item of expected) {
    const found = actual.findIndex((candidate, index) => !used.has(index) && matches(item, candidate));
    if (found === -1) failures.push(`no item matches ${describe(item)}`);
    else used.add(found);
  }
  return failures;
}

export function matchCards(expected: readonly CardExpect[], actual: readonly CardRecord[], matcher: Matcher): string[] {
  return matchList(expected, actual, (e, a) => cardMatches(e, a, matcher), matcher, (e) => `card ${JSON.stringify(e)}`);
}

export function matchTrace(expected: readonly CallExpect[], actual: readonly TraceEntry[], matcher: Matcher): string[] {
  return matchList(expected, actual, callMatches, matcher, (e) => `call ${JSON.stringify(e)}`);
}

/** Each expected request must be matched by a request the gateway received, and the matches must come in order. */
export function matchRequests(expected: readonly RequestExpect[], actual: readonly ChatRequest[]): string[] {
  const failures: string[] = [];
  let cursor = 0;
  for (const [index, want] of expected.entries()) {
    let found = -1;
    for (let at = cursor; at < actual.length; at += 1) {
      const request = actual[at] as ChatRequest;
      const text = request.messages.map((message) => textOf(message.content)).join('\n');
      const system = textOf(request.messages[0]?.content ?? '');
      if (want.system !== undefined && !system.startsWith(want.system)) continue;
      if (!(want.includes ?? []).every((part) => text.includes(part))) continue;
      if ((want.excludes ?? []).some((part) => text.includes(part))) continue;
      if (!(want.systemIncludes ?? []).every((part) => system.includes(part))) continue;
      if ((want.systemExcludes ?? []).some((part) => system.includes(part))) continue;
      found = at;
      break;
    }
    if (found === -1) {
      const wanted = [...(want.includes ?? []), ...(want.systemIncludes ?? []).map((part) => `system: ${part}`)];
      failures.push(`request ${index + 1}: no model request carries ${JSON.stringify(wanted)}`);
    } else {
      cursor = found + 1;
    }
  }
  return failures;
}

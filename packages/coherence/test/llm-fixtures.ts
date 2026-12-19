/**
 * The fake model port and the reply builders the review tests share. The fake answers from a responder that sees
 * each request; an extraction request is told apart from a verification request by the extractor's system prompt.
 */

import {
  emptyCoherenceFile,
  planReview,
  type CoherenceModel,
  type ExtractedSpan,
  type ModelReply,
  type ModelRequest,
  type ReviewCheckpoint,
  type ReviewPlan,
  type ReviewRequest,
} from '../src/index.js';

import { ELENA, buildState, entry } from './fixtures.js';

export type FakeModel = CoherenceModel & { calls: ModelRequest[] };

/** Text, a usage-bearing reply, or an error to throw. */
export type Responder = (request: ModelRequest, index: number) => string | Error | ModelReply;

/** A deterministic fake port. It records every request, and a text reply carries 100 prompt and 20 completion tokens. */
export function fake(respond: Responder): FakeModel {
  const calls: ModelRequest[] = [];
  return {
    model: 'fake-1',
    calls,
    async complete(request: ModelRequest): Promise<ModelReply> {
      calls.push(request);
      const reply = respond(request, calls.length - 1);
      if (reply instanceof Error) throw reply;
      if (typeof reply === 'string') return { content: reply, usage: { promptTokens: 100, completionTokens: 20 } };
      return reply;
    },
  };
}

export function isExtraction(request: ModelRequest): boolean {
  return request.system.includes('continuity extractor');
}

export function docIdOf(user: string): string {
  return /docId: ([A-Za-z0-9]+)\)/.exec(user)?.[1] ?? '';
}

export function bodyOf(user: string): string {
  const start = user.indexOf('--- BEGIN DOCUMENT ---\n') + '--- BEGIN DOCUMENT ---\n'.length;
  const end = user.indexOf('\n--- END DOCUMENT ---');
  return user.slice(start, end);
}

/** A reply that quotes the given phrases from a document, with correct offsets. */
export function extraction(body: string, docId: string, items: readonly { quote: string; category: string }[]): string {
  const spans = items.map((item) => {
    const from = body.indexOf(item.quote);
    return { docId, from, to: from + item.quote.length, quote: item.quote, category: item.category, note: '' };
  });
  return JSON.stringify({ spans });
}

/** An extraction reply that quotes the whole document as one characterization span. */
export function wholeBody(request: ModelRequest): string {
  const body = bodyOf(request.user);
  return extraction(body, docIdOf(request.user), [{ quote: body, category: 'characterization' }]);
}

/** The pair ids a verification request sends, in order. */
export function pairIdsOf(request: ModelRequest): string[] {
  return [...request.user.matchAll(/\[pair (p\d+)\]/g)].map((match) => match[1]!);
}

/** A verification reply that judges every listed pair the same way, about Elena's age. */
export function verdictsFor(ids: readonly string[], verdict: 'contradictory' | 'consistent' | 'unclear' = 'consistent', reasoning = 'no conflict'): string {
  return JSON.stringify({ verdicts: ids.map((pairId) => ({ pairId, verdict, reasoning, factGroup: { entity: 'Elena', attribute: 'age' } })) });
}

export const AGE_REASONING = 'Elena is thirty-four in one and forty-one in the other.';

/** The extraction answer for {@link twoDocs}: each document's age claim. */
export function ageClaim(request: ModelRequest): string {
  const body = bodyOf(request.user);
  const quote = body.includes('thirty-four') ? 'Elena is thirty-four.' : 'Elena is forty-one.';
  return extraction(body, docIdOf(request.user), [{ quote, category: 'characterization' }]);
}

/** Two scenes that disagree about Elena's age. */
export function twoDocs(): ReturnType<typeof buildState> {
  return buildState({
    scenes: [
      { id: 'sA', title: 'First', body: 'Elena is thirty-four.' },
      { id: 'sB', title: 'Second', body: 'Elena is forty-one.' },
    ],
    entries: [entry(ELENA, 'Elena')],
  });
}

/** Extraction finds each document's age claim; verification judges every pair `verdict`. */
export function reviewing(verdict: 'contradictory' | 'consistent' = 'contradictory', reasoning = AGE_REASONING): FakeModel {
  return fake((request) => (isExtraction(request) ? ageClaim(request) : verdictsFor(pairIdsOf(request), verdict, reasoning)));
}

/** The plan for a full-manuscript review of a project with no findings yet. */
export function planFull(state: ReturnType<typeof buildState>, request: Partial<ReviewRequest> = {}): ReviewPlan {
  return planReview(state, emptyCoherenceFile(), { scope: { mode: 'full' }, ...request });
}

/** Characterization spans over consecutive quotes of one document, as an extraction of `quotes.join(' ')` gives them. */
export function spansOver(docId: string, quotes: readonly string[]): ExtractedSpan[] {
  let at = 0;
  return quotes.map((quote) => {
    const from = at;
    at += quote.length + 1;
    return { docId, from, to: from + quote.length, quote, category: 'characterization' as const, note: '' };
  });
}

export interface FactScene {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly spans: ExtractedSpan[];
}

/** `docs` scenes of `perDoc` facts each (`Fact <d>-<i>.`), with the spans an extraction of each gives. */
export function factScenes(docs: number, perDoc: number): { state: ReturnType<typeof buildState>; scenes: FactScene[] } {
  const scenes = Array.from({ length: docs }, (_, d) => {
    const quotes = Array.from({ length: perDoc }, (_, i) => `Fact ${d}-${i}.`);
    return { id: `s${d}`, title: `Doc ${d}`, body: quotes.join(' '), spans: spansOver(`s${d}`, quotes) };
  });
  return { state: buildState({ scenes: scenes.map(({ id, title, body }) => ({ id, title, body })), entries: [] }), scenes };
}

/** An extraction answer for {@link factScenes}: each scene's own spans. */
export function factsOf(scenes: readonly FactScene[]): (request: ModelRequest) => string {
  return (request) => JSON.stringify({ spans: scenes.find((scene) => scene.id === docIdOf(request.user))!.spans });
}

/** Collects a copy of every checkpoint a run reports. */
export function recorder(): { checkpoints: ReviewCheckpoint[]; onCheckpoint: (checkpoint: ReviewCheckpoint) => void } {
  const checkpoints: ReviewCheckpoint[] = [];
  return { checkpoints, onCheckpoint: (checkpoint) => { checkpoints.push(structuredClone(checkpoint)); } };
}

/** A checkpoint with nothing verified, judged or spent, unless the fields say so. It has no `verifiedPairs`, as a legacy one. */
export function checkpointOf(fields: Pick<ReviewCheckpoint, 'extractedDocIds' | 'spans' | 'evaluated'> & Partial<ReviewCheckpoint>): ReviewCheckpoint {
  return { verifiedBatches: 0, verdicts: [], usageByPair: {}, promptTokens: 0, completionTokens: 0, notes: [], status: 'partial', ...fields };
}

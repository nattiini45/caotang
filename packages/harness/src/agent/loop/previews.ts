/** previews — prompt previews and planner assembly: the layers a turn would send, and the pins previews run under. Linked onto the loop context by `loop.ts`. */

import { buildPreview, meterOf, type AssembledPrompt, type ContextOverrides, type AgentAttachment, type RecentTurn } from '@caotang/context';
import { promptTokensOf, type ChatMessage, type ModelLimits } from '@caotang/gateway';
import { SKILL_CATALOG_TOKENS } from '@caotang/skills';
import type { Harness, ToolListing } from '../../runtime.js';
import { loadedToolsMessage, plannerSystem, plannerSystemNative } from '../protocol.js';
import { dropLinesOf, type AssembledCall, type LanguagePolicy } from '../context.js';
import type { RequestContextPreview, Pins } from './types.js';
import type { LoopContext } from './context.js';
/** The request a preview assembles with: the writer's next message is not known yet. */
export const CONTEXT_PREVIEW_REQUEST = '(your next message)';

export interface PreviewsApi {
  plannerAssembly(native: boolean, intent: string, priorTurns: readonly RecentTurn[], nonce?: string, languages?: LanguagePolicy, overrides?: ContextOverrides, attachments?: readonly AgentAttachment[]): { readonly planner: AssembledCall; readonly skills: ReturnType<Harness['skillCatalog']>; readonly dropped: readonly string[] };
  previewWithPins<T>(pins: Pins, read: () => T): T;
  requestContext(prompt: AssembledPrompt, messages: readonly ChatMessage[], limits: ModelLimits): RequestContextPreview;
  plannerAddenda(skills: ReturnType<Harness['skillCatalog']>, rows: readonly ToolListing[]): ChatMessage[];
}

export function createPreviews(ctx: LoopContext): PreviewsApi {
  const { compaction, context, harness, loadEvery, plannerListings } = ctx;

  /**
   * What the planner's first request is made of. It is a `meta` call (context-assembly §3): the protocol and tool list as L0, the project
   * summary as L1, and the request as L7. The skills list (context-assembly §2) is a second planner addendum beside the loaded-tools line,
   * in a user message after the system prompt and so never part of L0; a project with no skill on offer has none.
   */
  function plannerAssembly(native: boolean, intent: string, priorTurns: readonly RecentTurn[], nonce?: string, languages?: LanguagePolicy, overrides?: ContextOverrides, attachments: readonly AgentAttachment[] = []) {
    const readPolicy = harness.readPolicy();
    const planner = context.assemble({
      ...(nonce === undefined ? {} : { nonce }),
      ...(languages === undefined ? {} : { languages }),
      task: { tool: 'meta', conversation: priorTurns.some((turn) => turn.rewound !== true && turn.hidden !== true), instruction: `Request: ${intent}`, ...(overrides === undefined ? {} : { overrides }), ...(attachments.length === 0 ? {} : { attachments }) },
      // L0 is the core rows and nothing the turn loads, so it is the same bytes before and after a load (context-assembly §2).
      role: native ? plannerSystemNative(plannerListings(), loadEvery()) : plannerSystem(plannerListings(), loadEvery()),
      turns: priorTurns,
      ...(ctx.sessionSummary === undefined ? {} : { sessionSummary: ctx.sessionSummary }),
      sessionKeepTurns: compaction.keepTurns,
      ...(readPolicy === undefined ? {} : { readPolicy }),
      activity: harness.log.entries(),
    });
    const skills = harness.skillCatalog();
    const dropped = [
      ...dropLinesOf(planner.prompt),
      ...(skills?.dropped ?? []).map((name) => `Skills: “${name}” is left out of the skills list (over its ${SKILL_CATALOG_TOKENS}-token budget)`),
    ];
    return { planner, skills, dropped };
  }

  function previewWithPins<T>(pins: Pins, read: () => T): T {
    const previousPins = ctx.latestPins;
    ctx.latestPins = pins;
    try {
      return read();
    } finally {
      ctx.latestPins = previousPins;
    }
  }

  function requestContext(prompt: AssembledPrompt, messages: readonly ChatMessage[], limits: ModelLimits): RequestContextPreview {
    const promptTokens = promptTokensOf(messages);
    const baseTokens = Math.min(promptTokens, prompt.estimate.promptTokens);
    const assembled = { ...prompt, model: limits, messages: structuredClone(messages), overBudget: promptTokens > prompt.totalBudget, estimate: { ...prompt.estimate, promptTokens: baseTokens } };
    return {
      preview: buildPreview({ ...assembled, estimate: { ...assembled.estimate, promptTokens } }),
      meter: meterOf(assembled, { conversationTokens: promptTokens - baseTokens }),
    };
  }

  function plannerAddenda(skills: ReturnType<Harness['skillCatalog']>, rows: readonly ToolListing[]): ChatMessage[] {
    return [
      ...(rows.length === 0 ? [] : [{ role: 'user' as const, content: loadedToolsMessage(rows) }]),
      ...(skills === undefined ? [] : [{ role: 'user' as const, content: skills.text }]),
    ];
  }

  return { plannerAssembly, previewWithPins, requestContext, plannerAddenda };
}

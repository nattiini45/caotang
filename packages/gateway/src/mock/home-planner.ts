/** The home agent's fixed demo planner. */

import { textOf } from '../parts.js';
import type { ChatMessage } from '../types.js';
import { plannerScript, userTextOf } from './agent-scripts.js';

/** The writer's instruction inside the assembled context's task layer, never the project context before it. */
function taskInstructionOf(message: ChatMessage | undefined): string {
  if (message === undefined) return '';
  const content = textOf(message.content);
  const part = message.parts?.find((candidate) => candidate.text.startsWith('# Task\n\n'))?.text;
  const at = part === undefined ? content.lastIndexOf('# Task\n\n') : 0;
  const source = part ?? (at >= 0 ? content.slice(at) : content);
  // The footer is the task part's own end. Greedy matching keeps a writer's line that happens to start "Tool:" inside the request.
  const match = /^# Task\n\n([\s\S]*)\n\nTool:/.exec(source);
  const instruction = (match?.[1] ?? source).trim();
  return /^(?:Request:\s*)([\s\S]*)$/i.exec(instruction)?.[1]?.trim() ?? instruction;
}

/** One home step's outcome in a planner `Tool results:` message. */
function toolOutcomeOf(message: string, tool: string): { readonly ok: boolean; readonly reason?: string } | undefined {
  for (const line of message.split('\n').slice(1)) {
    if (!line.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(line) as { tool?: unknown; ok?: unknown; error?: unknown };
      if (parsed.tool !== tool || typeof parsed.ok !== 'boolean') continue;
      const error = parsed.error;
      const reason = typeof error === 'string'
        ? error
        : typeof error === 'object' && error !== null && typeof (error as { message?: unknown }).message === 'string'
          ? (error as { message: string }).message
          : undefined;
      return { ok: parsed.ok, ...(reason === undefined ? {} : { reason: reason.slice(0, 180) }) };
    } catch {
      // A result line is always one JSON object; anything else is not the row this fixed demo reads.
    }
  }
  return undefined;
}

function failureSentence(action: string, reason: string | undefined): string {
  return reason === undefined ? `The demo tried to ${action}, but the action did not finish. Nothing was written.` : `The demo tried to ${action}, but the action did not finish: ${reason}. Nothing was written.`;
}

/**
 * The home agent's zero-key answer: it cannot reason, but it can run the bundled-guide search the home harness offers.
 * The first planner call makes that one read; the call after its result gives a fixed pointer instead of inventing prose.
 */
export const homePlanner = plannerScript((req) => {
  const system = req.messages.find((message) => message.role === 'system');
  if (!textOf(system?.content ?? '').includes('help.search')) return undefined;
  const users = req.messages.filter((message) => message.role === 'user');
  const resultMessage = [...users].reverse().find((message) => textOf(message.content).startsWith('Tool results:'));
  const results = textOf(resultMessage?.content ?? '');
  const toolRan = resultMessage !== undefined;
  const context = users.find((message) => message.parts?.some((part) => part.text.startsWith('# Task\n\n')) === true)
    ?? users.find((message) => {
      const text = textOf(message.content);
      return !text.startsWith('Tool results:') && !text.startsWith('Note from the writer') && !text.startsWith('Tools loaded for this turn');
    });
  const user = context === undefined ? userTextOf(req) : taskInstructionOf(context);
  const create = /create(?: a)? project(?: called| named)\s+["“]?([^"”.\n,]+?)["”]?(?:\.|,|\n|$)/i.exec(user);
  if (create !== null) {
    const title = (create[1] ?? '').trim();
    if (!toolRan) {
      return JSON.stringify({ steps: [{ tool: 'setup.createProject', params: { title, location: 'browser' }, expect: `create the project “${title}” after confirmation` }] });
    }
    const outcome = toolOutcomeOf(results, 'setup.createProject');
    if (outcome?.ok !== true) return JSON.stringify({ reply: failureSentence(`create “${title}”`, outcome?.reason) });
    return JSON.stringify({ reply: `The demo created “${title}” after your confirmation. Caotang is opening it now.` });
  }
  if (!toolRan) {
    return JSON.stringify({ steps: [{ tool: 'help.search', params: { query: user.slice(0, 300), limit: 3 }, expect: 'answer the question from the bundled guide' }] });
  }
  const outcome = toolOutcomeOf(results, 'help.search');
  if (outcome?.ok !== true) return JSON.stringify({ reply: failureSentence('search the bundled guide', outcome?.reason) });
  return JSON.stringify({ reply: 'The demo searched the bundled guide. The relevant sections are quoted in the step above; the setup actions there can open provider settings, create a project, or import a file, each after your confirmation.' });
});

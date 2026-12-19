/**
 * What a scripted OpenAI-style endpoint answers: the SSE frames a provider streams, one whole streamed reply, and the refusal of a
 * busy provider. A test's fetch stub hands these back to a real gateway, so nothing reaches the network.
 */

/** One `chat.completion.chunk` frame. */
export function chunk(delta: unknown, finish: string | null, usage?: unknown): string {
  return `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }], ...(usage === undefined ? {} : { usage }) })}\n\n`;
}

/** A 200 event stream with the given body. */
export function sse(body: string): Response {
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

export interface StreamedOptions {
  /** The finish reason of the terminal frame. Default `stop`. */
  readonly finish?: string;
  /** The usage the terminal frame reports. Default 10 prompt and 5 completion tokens. */
  readonly promptTokens?: number;
  readonly completionTokens?: number;
}

/** One whole streamed reply: the assistant's delta, the terminal frame with its finish and usage, then `[DONE]`. */
export function streamed(delta: Readonly<Record<string, unknown>>, options: StreamedOptions = {}): Response {
  const usage = { prompt_tokens: options.promptTokens ?? 10, completion_tokens: options.completionTokens ?? 5 };
  return sse(chunk({ role: 'assistant', ...delta }, null) + chunk({}, options.finish ?? 'stop', usage) + 'data: [DONE]\n\n');
}

/** A streamed reply of plain text. */
export function textReply(text: string, options: StreamedOptions = {}): Response {
  return streamed({ content: text }, options);
}

/** A reply factory for a fetch stub's queue: the JSON of a planner reply, as text. */
export function jsonReply(value: unknown, options: StreamedOptions = {}): () => Response {
  return () => textReply(JSON.stringify(value), options);
}

/** The rate-limit refusal a busy provider answers with. */
export function limited(): Response {
  return new Response(JSON.stringify({ error: { message: 'slow down' } }), { status: 429, headers: { 'content-type': 'application/json' } });
}

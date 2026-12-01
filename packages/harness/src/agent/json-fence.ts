/**
 * Strip one Markdown code fence around a model's JSON reply without a backtracking expression.
 * The fence shape is the one the model roles allow: ``` or ```json, then the JSON, then the closing fence.
 */
export function stripJsonCodeFence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith('```') || !trimmed.endsWith('```') || trimmed.length < 6) return trimmed;
  let rest = trimmed.slice(3);
  if (rest.startsWith('json')) rest = rest.slice(4);
  rest = rest.trimStart();
  if (!rest.endsWith('```')) return trimmed;
  return rest.slice(0, -3).trimEnd();
}

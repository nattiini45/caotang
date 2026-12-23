/**
 * The sentences every model-facing tool description repeats (agent-harness.md §3): the closing words
 * for a tool that applies within an approved turn and one that asks the writer to confirm. The
 * picture, comic and primitive rows each kept their own copy; the sentence belongs to the risk
 * class, so the classes and their sentences live together here.
 */

/** The closing sentence of an auto-applied write tool's description. */
export const AUTO_SENTENCE = 'Applies automatically within an approved turn.';

/** The closing sentence of a confirm-card write tool's description. */
export const CONFIRM_SENTENCE = 'Requires user confirmation.';

/** The closing sentence for a tool of the risk class the command descriptor reports: confirm asks, auto applies. */
export function riskSentence(risk: 'read' | 'write-auto' | 'write-confirm' | 'meta'): string {
  return risk === 'write-confirm' ? CONFIRM_SENTENCE : AUTO_SENTENCE;
}

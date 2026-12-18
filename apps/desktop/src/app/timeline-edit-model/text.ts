/**
 * The day text a timeline form reads: a whole number of days from what a person types, accepting the real minus sign and
 * thousands separators. Part of the timeline edit model (timeline-edit-model.ts).
 */

/* ------------------------------------------------------------------ *
 * Text the forms read
 * ------------------------------------------------------------------ */

/** A whole number of days from what a person types: the minus sign may be the real one, and thousands separators are ignored. */
export function parseDayText(text: string): number | null {
  const cleaned = text.trim().replace(/[\u2212\u2012\u2013]/gu, '-').replace(/[\s,\u00a0\u202f]/gu, '');
  if (!/^[+-]?\d+$/u.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isSafeInteger(value) ? value + 0 : null;
}
